import type { SupabaseClient } from "@supabase/supabase-js";
import { mercariItem } from "@/lib/market/mercari";
import { yahooAuctionItem } from "@/lib/market/yahoo-auction";
import { yahooFleaItem } from "@/lib/market/yahoo-flea";
import { daangnItem } from "@/lib/market/daangn";
import { joongnaItem } from "@/lib/market/joongna";
import { LIVE_SOURCES, SOURCE_CURRENCY, detailIdOk, type MarketSource, type MarketItemDetail } from "@/lib/market/types";
import { parseMarketUrl } from "@/lib/market/url";
import { isMarketImageUrl } from "@/lib/url-guard";
import { report } from "@/lib/observe";
import { UNBUYABLE_OPTIONS } from "@/lib/unbuyable";
import { lineVerdict, readVariants } from "@/lib/cart-line";

// 마켓이 「없다」고 답한 실패(삭제·종료·잘못된 번호, 400 = 마켓이 잘못된 번호라고 답함(Shops 번호는 12/04 부터 Shops API 로 읽는다)) — 그 밖(차단·시간 초과·형식 변경)은 일시 오류
export function isGoneError(msg: string): boolean {
  if (/InvisibleItemException/.test(msg)) return true; // 메루카리는 삭제된 상품에 403 + 이 코드를 준다(2026-12-04 실측, sub_error_code 410) — 차단 403 과 다르다
  // 차단 화면이 404 로 오기도 한다(야후 現在表示できません, 2026-12-04) — 그건 「없음」이 아니라 일시 오류(health.ts classify 와 같은 순서)
  if (/\b(429|403)\b|차단|現在表示できません|Access Denied|Too Many Requests/i.test(msg)) return false;
  return / 40[04]\b|찾을 수 없어요|잘못된 상품 번호/.test(msg);
}

// 마켓별 상세 호출 분당 상한(서버 프로세스 하나 기준). 넘으면 마켓을 안 부르고 캐시·「불러오지 못했어요」 —
// 2026-12-04 05:53 UTC IONOS 호스팅 IP 가 브라우저 UA 로 상세를 2분에 70여 건(플리마 25) 훑자 야후가 서버 IP 에 429 를 줬다
export const DETAIL_PER_MIN: Partial<Record<MarketSource, number>> = { yahoo_flea: 12, yahoo_auction: 6, mercari: 60 };
export const detailHits = new Map<MarketSource, number[]>();
export function detailBudget(source: MarketSource, now = Date.now()): boolean {
  const max = DETAIL_PER_MIN[source];
  if (!max) return true;
  const hits = (detailHits.get(source) ?? []).filter((t) => now - t < 60_000);
  const ok = hits.length < max;
  if (ok) hits.push(now);
  detailHits.set(source, hits);
  return ok;
}

// 상세 읽기 + 실패 종류. 일시 오류는 error_events 에 남긴다(2026-12-03 야후 상세가 조용히 404 화면으로 바뀐 사고 — 기록이 없어 원인을 못 봤다)
export async function loadItemResult(source: MarketSource, id: string): Promise<{ item: MarketItemDetail | null; gone: boolean }> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !detailIdOk(source, id)) return { item: null, gone: true }; // 경로 세그먼트 삽입 방지 (../, %23 등)·못 읽는 번호 형식
  if (!detailBudget(source)) { console.warn(`[market] ${source} detail ${id}: 분당 상한`); return { item: null, gone: false }; }
  try {
    if (source === "mercari") return { item: await mercariItem(id), gone: false };
    if (source === "yahoo_auction") return { item: await yahooAuctionItem(id), gone: false };
    if (source === "yahoo_flea") return { item: await yahooFleaItem(id), gone: false };
    if (source === "daangn") return { item: await daangnItem(id), gone: false };
    if (source === "joongna") return { item: await joongnaItem(id), gone: false };
  } catch (e) {
    const cause = e instanceof Error ? (e.cause as { code?: string; message?: string } | undefined) : undefined;
    const msg = (e instanceof Error ? e.message : String(e)) + (cause ? ` (${cause.code ?? cause.message ?? ""})` : "");
    const gone = isGoneError(msg);
    console.error(`[market] ${source} detail ${id}: ${msg}`);
    // 쉬는 동안 들어온 요청은 기록하지 않는다 — 쉬기를 시작한 429 한 번만 남긴다(errors 급증 알림이 스스로 불어나지 않게)
    if (/차단 대기/.test(msg)) return { item: null, gone: false };
    // id 는 경로에만 — 메시지가 같으면 한 행으로 합쳐진다. 「없음」도 단서(길이·title)와 함께 남기되 알림은 안 보낸다(삭제 상품은 흔하다)
    report({ source: "server", message: `market ${gone ? "gone" : "detail"} ${source}: ${msg}`.slice(0, 300), stack: e instanceof Error ? e.stack : null, path: `/global/${source}/${id}`, quiet: gone });
    return { item: null, gone }; // 파서 실패·품절·차단 → 캐시 폴백
  }
  return { item: null, gone: true };
}

export async function loadItem(source: MarketSource, id: string): Promise<MarketItemDetail | null> {
  return (await loadItemResult(source, id)).item;
}

// 카트는 주문 시 자동 결제라 가격은 서버가 직접 파싱한 값만 신뢰 — 클라이언트 스냅샷은 견적 경로(proxy)에서만.
export async function upsertExternalItem(
  admin: SupabaseClient,
  source: MarketSource,
  sourceId: string,
  body: { title?: unknown; url?: unknown; images?: unknown; sellerName?: unknown },
  opts: { allowClientSnapshot: boolean; variantId?: string }
): Promise<{ id: string } | { error: string; status: number; code?: "auction" | "options" | "option_required" | "option_sold" }> {
  const live = LIVE_SOURCES.includes(source) ? await loadItem(source, sourceId) : null;
  const now = new Date().toISOString();
  // 경매(입찰형)는 현재가로 살 수 없다 — 담기·대행 신청 모두 거부(B0). 스냅샷도 적지 않는다:
  // fetched_at 을 새로 쓰면 재확인이 마켓을 못 읽었을 때 15분 캐시를 믿고 진행할 수 있다
  if (live?.auction) return { error: "경매 상품은 지금 지원하지 않아요", status: 409, code: "auction" };
  // 옵션을 골라야 하는 Shops 상품 — 장바구니·대행 신청 모두 거부(옵션 칸이 없어 잘못 사는 사고 방지). 스냅샷도 적지 않는다(경매와 같은 이유)
  if (live?.unbuyable === UNBUYABLE_OPTIONS) return { error: "옵션을 골라야 하는 상품은 지금 지원하지 않아요", status: 409, code: "options" };
  // 옵션 상품(둘 이상): 장바구니는 고른 옵션 번호가 있어야 하고 그 옵션이 팔고 있어야 한다. 대행 신청(견적)은 옵션 칸이 없어 거부
  if (live && (live.variants?.length ?? 0) > 1) {
    const v = lineVerdict(live.price, live.variants, opts.variantId);
    if (!v.ok) return v.reason === "option_required"
      ? { error: "옵션을 골라 주세요", status: 409, code: "option_required" }
      : { error: "고른 옵션은 품절이거나 없어졌어요", status: 409, code: "option_sold" };
  }

  if (live) {
    const { data, error } = await admin.from("external_items").upsert({
      source, source_id: sourceId, url: live.url, title: live.title,
      price: Math.round(live.price), currency: SOURCE_CURRENCY[source],
      images: live.images.slice(0, 8), seller_name: live.sellerName ?? "",
      status: live.soldOut ? "sold" : "active", fetched_at: now,
      variants: (live.variants?.length ?? 0) > 1 ? live.variants : null, // 0062 — DB 주문 금액·재고 판정의 정본
    }, { onConflict: "source,source_id" }).select("id").single();
    if (error) return { error: error.message, status: 400 };
    if (live.soldOut && !opts.allowClientSnapshot) return { error: "품절된 상품이에요", status: 409 }; // 카트는 자동 결제라 품절은 담기 단계에서 거부
    return { id: data.id };
  }

  const { data: cached } = await admin.from("external_items").select("id, variants").eq("source", source).eq("source_id", sourceId).maybeSingle();
  // 옵션 상품 캐시인데 옵션을 안 골랐으면 거부(대행 신청 경로는 옵션 칸이 없다). 고른 옵션은 cart_items 트리거(0062)가 확인한다
  if (cached && readVariants(cached.variants).length > 1 && !opts.variantId) return { error: "옵션을 골라 주세요", status: 409, code: "option_required" };
  if (cached) return { id: cached.id }; // 가격·fetched_at은 건드리지 않음 — RPC의 stale 가드가 이어서 적용

  if (opts.allowClientSnapshot) {
    const { title, url, images, sellerName } = body;
    if (typeof title !== "string" || !title || typeof url !== "string") return { error: "invalid item", status: 400 };
    // 스냅샷 URL은 반드시 그 마켓의 그 상품 URL — 우리 도메인 상세에 임의 피싱 링크·이미지가 실리는 것을 막는다
    const parsed = parseMarketUrl(url);
    if (!parsed || parsed.source !== source || parsed.id !== sourceId) return { error: "invalid url", status: 400 };
    // 이미지는 그 마켓 호스트만(lib/url-guard). 하나라도 다른 호스트면 거부 — 조용히 걸러내면 변조 시도를 못 알아챈다
    const imgs = Array.isArray(images) ? images.filter((s): s is string => typeof s === "string" && s !== "").slice(0, 8) : [];
    if (imgs.some((s) => !isMarketImageUrl(source, s))) return { error: "invalid image", status: 400 };
    const safeImages = imgs;
    const p = Number((body as { price?: unknown }).price);
    if (!Number.isFinite(p) || p < 0) return { error: "invalid price", status: 400 };
    const { data, error } = await admin.from("external_items").upsert({
      source, source_id: sourceId, url, title, price: Math.round(p), currency: SOURCE_CURRENCY[source],
      images: safeImages,
      seller_name: typeof sellerName === "string" ? sellerName.slice(0, 100) : "",
      // 클라이언트 스냅샷은 견적 전용 — fetched_at을 과거로 박아 RPC stale 가드가 카트 주문을 막게 함 (라이브 파싱 성공 시 덮어씀)
      // epoch 는 DB 트리거(0034)가 origin='client' 로 바꾸는 표식이기도 하다 → 요청자·관리자만 보인다. 바꾸지 말 것
      status: "active", fetched_at: new Date(0).toISOString(),
    }, { onConflict: "source,source_id" }).select("id").single();
    if (error) return { error: error.message, status: 400 };
    return { id: data.id };
  }

  return { error: "상품 정보를 확인할 수 없어요. 상세 페이지에서 다시 시도해 주세요.", status: 409 };
}
