import { unstable_cache } from "next/cache";
// 메루카리 비공식 API 클라이언트 (서버 전용) — tokyobuy lib/mercari-server.ts 이식
// DPoP(ES256) 토큰을 WebCrypto로 생성해 api.mercari.jp 호출
// 주의: 비공식 API — 스키마/차단 정책이 언제든 바뀔 수 있음. 실패는 호출부에서 빈 결과로 처리

/* eslint-disable @typescript-eslint/no-explicit-any */
import { fetchWithRetry } from "./http";
import type { SearchFilters, MarketItem, MarketItemDetail, MarketAuctionInfo, MarketVariant } from "./types";
import { unbuyableReason, unbuyableDetail, UNBUYABLE_AUCTION, UNBUYABLE_OPTIONS } from "../unbuyable";

// 메루카리 Shops(기업 판매, itemType ITEM_TYPE_BEYOND) 상품 번호 = m+숫자가 아닌 영문·숫자 22자(예 2JaQeXGUeLxyhX46FGftAS).
// 일반 상세(items/get)는 이 번호에 400 을 준다 → Shops API 로 읽는다(에어쉽 mercari-api.server.ts 이식, 2026-12-04 실측)
export const isShopsId = (id: string) => !/^m\d+$/.test(id) && /^[A-Za-z0-9]{16,32}$/.test(id);
export const mercariUrl = (id: string) => (isShopsId(id) ? `https://jp.mercari.com/shops/product/${id}` : `https://jp.mercari.com/item/${id}`);

const API_BASE = "https://api.mercari.jp";

let keyPromise: Promise<CryptoKeyPair> | null = null;
function getKeyPair(): Promise<CryptoKeyPair> {
  if (!keyPromise) {
    keyPromise = crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]
    ) as Promise<CryptoKeyPair>;
  }
  return keyPromise;
}

function b64url(data: ArrayBuffer | Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data)
    : data instanceof Uint8Array ? data : new Uint8Array(data);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return Buffer.from(bin, "binary").toString("base64url");
}

async function makeDpop(method: string, htu: string): Promise<string> {
  const { privateKey, publicKey } = await getKeyPair();
  const jwk = (await crypto.subtle.exportKey("jwk", publicKey)) as any;
  const header = { typ: "dpop+jwt", alg: "ES256", jwk: { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y } };
  const payload = {
    iat: Math.floor(Date.now() / 1000), jti: crypto.randomUUID(),
    htu, htm: method, uuid: crypto.randomUUID(),
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, privateKey, new TextEncoder().encode(input));
  return `${input}.${b64url(sig)}`;
}

// DPoP 헤더(jti·iat)가 호출마다 달라 Next fetch 캐시 키가 매번 바뀌므로 fetch 캐시 대신 unstable_cache(키 = method+path+body). 실패는 throw → 캐시 안 됨
// searchSessionId 는 호출마다 무작위라 키에서 뺀다(넣으면 캐시가 한 번도 안 맞는다)
export function mercariFetch(method: "GET" | "POST", path: string, body?: unknown): Promise<any> {
  const key = JSON.stringify(body ?? null, (k, v) => (k === "searchSessionId" ? undefined : v));
  return unstable_cache(() => mercariFetchLive(method, path, body), ["mercari", "v1", method, path, key], { revalidate: 60 })();
}

async function mercariFetchLive(method: "GET" | "POST", path: string, body?: unknown): Promise<any> {
  const url = `${API_BASE}${path}`;
  const dpop = await makeDpop(method, url.split("?")[0]);
  const res = await fetchWithRetry(url, {
    method,
    headers: {
      DPoP: dpop, "X-Platform": "web", "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (!res.ok) {
    // 삭제된 상품도 403 이 온다(InvisibleItemException, 2026-12-04 실측) — 차단 403 과 가르려고 오류 코드를 붙인다
    const code = await Promise.resolve().then(() => res.json()).then((j) => j?.errors?.[0]?.code).catch(() => undefined);
    throw new Error(`Mercari API ${res.status}${typeof code === "string" ? ` (${code.slice(0, 40)})` : ""}`);
  }
  return res.json();
}

// 메루카리 상태 id: 1 新品未使用 2 未使用に近い 3 目立った傷なし 4 やや傷あり 5 傷あり 6 状態が悪い
const MERCARI_SORT = { rec: ["SORT_SCORE", "ORDER_DESC"], new: ["SORT_CREATED_TIME", "ORDER_DESC"], price_asc: ["SORT_PRICE", "ORDER_ASC"], price_desc: ["SORT_PRICE", "ORDER_DESC"] } as const;
const CONDITION: Record<string, string> = { "1": "新品、未使用", "2": "未使用に近い", "3": "目立った傷や汚れなし", "4": "やや傷や汚れあり", "5": "傷や汚れあり", "6": "全体的に状態が悪い" };

// 메루카리 경매 출품(B0). 경매는 정액 구매대행을 할 수 없어 「구경만」(UNBUYABLE_AUCTION)으로 막는다. 2026-11-23 실측:
// · 검색(v2)은 body 에 withAuction:true 를 넣어야 auction 칸이 온다(없으면 경매도 null — 20건 중 경매 6건이 전부 null).
//   경매면 {id, bidDeadline, totalBid, highestBid, initialPrice, state}, 입찰 0건도 id·bidDeadline 이 있다. 일반은 null.
// · 상세(items/get)는 include_auction=true 를 붙여야 auction_info 가 온다. 경매면 {id, state: STATE_ONGOING|STATE_NO_BID…, total_bids…}.
export function isMercariSearchAuction(a: any): boolean {
  return !!a && typeof a === "object" && !!(a.id || a.bidDeadline);
}
export function isMercariItemAuction(ai: any): boolean {
  return !!ai && typeof ai === "object" && !!(ai.id || /^STATE_/.test(String(ai.state ?? "")));
}

// 상세 auction_info → 진행 정보(M0). 2026-11-27 실측: {id, start_time, expected_end_time(유닉스 초), total_bids, initial_price, highest_bid,
// state(STATE_NO_BID·STATE_ONGOING), auction_type}. 입찰 0건도 expected_end_time 이 있고 highest_bid = 시작가다.
export function mercariAuctionInfo(ai: any, onSale: boolean): MarketAuctionInfo | undefined {
  if (!isMercariItemAuction(ai)) return undefined;
  const end = Number(ai.expected_end_time);
  const state = String(ai.state ?? "");
  const startPrice = Number(ai.initial_price ?? 0);
  return {
    price: Number(ai.highest_bid ?? startPrice), bids: Number(ai.total_bids ?? 0), startPrice,
    endsAt: end > 0 ? new Date(end * 1000).toISOString() : null,
    state, open: onSale && (state === "STATE_NO_BID" || state === "STATE_ONGOING"),
  };
}

// v2 검색 응답 항목 → 카드. shippingPayerId 2 = 送料込み(出品者負担), 1 = 着払い. Shops 상품은 "0"(목록에 정보 없음) → 칸을 비운다
export function toSearchItem(it: any): MarketItem {
  const name = String(it.name ?? "");
  const auction = isMercariSearchAuction(it.auction);
  const unbuyable = auction ? UNBUYABLE_AUCTION : unbuyableReason(name);
  const payer = String(it.shippingPayerId ?? "");
  return {
    source: "mercari", sourceId: it.id,
    url: mercariUrl(String(it.id)),
    title: name, price: Number(it.price), currency: "JPY",
    thumb: it.thumbnails?.[0] ?? "", soldOut: it.status !== "ITEM_STATUS_ON_SALE",
    ...(payer === "1" || payer === "2" ? { shippingIncluded: payer === "2" } : {}),
    ...(CONDITION[String(it.itemConditionId)] ? { condition: CONDITION[String(it.itemConditionId)] } : {}),
    ...(auction ? { auction: true } : {}),
    ...(unbuyable ? { unbuyable } : {}),
  };
}

export async function mercariSearch(keyword: string, f: SearchFilters = {}): Promise<MarketItem[]> {
  return (await mercariSearchPage(keyword, f)).items;
}

// 한 페이지 36건 + 다음 페이지 토큰(meta.nextPageToken, 없으면 ""). 토큰을 그대로 다시 넘기면 다음 36건
export async function mercariSearchPage(keyword: string, f: SearchFilters = {}, pageToken = ""): Promise<{ items: MarketItem[]; next: string }> {
  const [sort, order] = MERCARI_SORT[f.sort ?? "rec"];
  const data = await mercariFetch("POST", "/v2/entities:search", {
    userId: "", pageSize: 36, pageToken: pageToken.slice(0, 200),
    searchSessionId: crypto.randomUUID().replace(/-/g, ""),
    indexRouting: "INDEX_ROUTING_UNSPECIFIED", thumbnailTypes: [],
    searchCondition: {
      keyword, excludeKeyword: "", sort, order,
      status: f.sold ? ["STATUS_ON_SALE", "STATUS_TRADING", "STATUS_SOLD_OUT"] : ["STATUS_ON_SALE"],
      categoryId: f.catIds ?? [], priceMin: f.min ?? 0, priceMax: f.max ?? 0,
      itemConditionId: f.cond === "new" ? [1] : f.cond === "used" ? [2, 3, 4, 5, 6] : [],
    },
    defaultDatasets: ["DATASET_TYPE_MERCARI"], serviceFrom: "suruga", withAuction: true,
  });
  return { items: (data.items ?? []).map(toSearchItem), next: String(data.meta?.nextPageToken ?? "") };
}

// 판매자의 판매중 상품 — 구 API(get_items)가 seller_id 필터를 지원한다 (v2 검색의 sellerIds는 무시됨)
export async function mercariSellerItems(sellerId: string | number, limit = 12): Promise<MarketItem[]> {
  const r = await mercariFetch("GET", `/items/get_items?seller_id=${encodeURIComponent(String(sellerId))}&status=on_sale&limit=${limit}`);
  return ((r.data ?? []) as any[]).map((it): MarketItem => ({
    source: "mercari", sourceId: it.id,
    url: `https://jp.mercari.com/item/${it.id}`,
    title: it.name, price: Number(it.price), currency: "JPY",
    thumb: it.thumbnails?.[0] ?? it.photos?.[0] ?? "", soldOut: it.status !== "on_sale",
  }));
}

// Shops 옵션 읽기(2026-12-04 실측 18상품 74옵션: {variantId, displayName, size, quantity "2", soldOut, maxQuantityPerOrder, attributes}, 옵션별 가격 칸은 없다 → 상품 가격).
// 둘 이상이면 옵션마다 번호·라벨·재고 숫자가 있어야 하고 번호·라벨이 겹치지 않아야 한다. 하나라도 어긋나면 null = 구조를 못 읽음(→ 구경만).
// 라벨이 겹치면 운영자가 메루카리에서 어느 옵션인지 가를 수 없어 잘못 사는 사고가 난다
export function shopsVariants(raw: unknown, price: number): MarketVariant[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out = raw.map((v: any) => {
    const p = Number(v?.price);
    const q = typeof v?.quantity === "string" || typeof v?.quantity === "number" ? Number(v.quantity) : NaN;
    const variant: MarketVariant = {
      id: typeof v?.variantId === "string" ? v.variantId : "",
      name: [v?.displayName, v?.size].map((x) => (typeof x === "string" ? x.trim() : "")).filter(Boolean).join(" ").slice(0, 120),
      price: Number.isInteger(p) && p > 0 ? p : price,
      stock: Number.isFinite(q) ? Math.max(0, Math.trunc(q)) : 0,
      sold: v?.soldOut === true || !(q > 0),
    };
    return { variant, qtyOk: Number.isFinite(q) };
  });
  if (out.length > 1) {
    const bad = out.some(({ variant: v, qtyOk }) => !/^[A-Za-z0-9]{8,40}$/.test(v.id) || !v.name || !qtyOk);
    if (bad || new Set(out.map((x) => x.variant.id)).size !== out.length || new Set(out.map((x) => x.variant.name)).size !== out.length) return null;
  }
  return out.map((x) => x.variant);
}

// Shops 상세(?view=FULL) → 공통 상세. 옵션이 둘 이상이면 variants(고를 옵션)를 채운다 — 장바구니·주문이 옵션 번호를 받는다(0062).
// 옵션 구조를 못 읽으면(variants 누락·형식 이상) 「구경만」(UNBUYABLE_OPTIONS) — 12/04 안전장치 유지.
// 2026-12-04 실측: shippingPayer.code SELLER = 送料込み(id "1" — 일반 상품과 번호 뜻이 다르다), variants[{displayName,size,quantity,soldOut}],
// shop{displayName, shopStats{score,reviewCount}, shopItems[]}, productStats.likesCount, categories[0] = 가장 아래 분류. 흥정·경매 없음
export function mercariShopsDetail(j: any): MarketItemDetail {
  const price = Number(j?.price);
  if (!j || typeof j.name !== "string" || !Number.isInteger(price) || price <= 0) throw new Error("Mercari Shops 응답 형식 변경");
  const pd = j.productDetail ?? {};
  const shop = pd.shop ?? {};
  const variants: any[] = Array.isArray(pd.variants) ? pd.variants : [];
  const soldOut = (Array.isArray(j.productTags) && j.productTags.includes("sold_out"))
    || (variants.length > 0 && variants.every((v) => v?.soldOut === true || Number(v?.quantity) <= 0));
  const photos: string[] = (Array.isArray(pd.photos) ? pd.photos : []).filter((x: unknown): x is string => typeof x === "string" && x.startsWith("https://"));
  const thumb = typeof j.thumbnail === "string" ? j.thumbnail.replace("/-/small/", "/-/large/").replace(/@webp$/, "@jpg") : "";
  const images = photos.length ? photos : thumb ? [thumb] : [];
  const description = typeof pd.description === "string" ? pd.description.replace(/<br\s*\/?>/gi, "\n").trim() : "";
  const title = String(j.displayName ?? "");
  const payer = pd.shippingPayer;
  const stats = shop.shopStats ?? {};
  const cats: any[] = Array.isArray(pd.categories) ? pd.categories : [];
  const auction = !!pd.auction; // Shops 는 경매가 없다고 알려져 있지만 오면 「구경만」으로 막는다
  const vs = shopsVariants(pd.variants, price);
  const options = vs === null; // 못 읽음 → 구경만
  return {
    source: "mercari", sourceId: j.name, url: mercariUrl(j.name),
    title, price, currency: "JPY", thumb: images[0] ?? "", soldOut,
    description, images, sellerName: String(shop.displayName ?? ""),
    condition: String(pd.condition?.displayName ?? ""),
    extra: {
      배송부담: String(payer?.displayName ?? ""), 발송지: String(pd.shippingFromArea?.displayName ?? ""), 발송까지: String(pd.shippingDuration?.displayName ?? ""),
      ...(variants.length === 1 && Number(variants[0]?.quantity) > 0 ? { 재고: String(Number(variants[0].quantity)) } : {}),
    },
    category: cats.length ? cats.map((c) => String(c?.displayName ?? "")).filter(Boolean).reverse().join(" › ") : undefined,
    postedAt: typeof j.updateTime === "string" ? j.updateTime : undefined,
    counts: { favorites: Number(pd.productStats?.likesCount ?? 0) },
    sellerRating: Number(stats.reviewCount) > 0 ? `★${Number(stats.score ?? 0)} (${Number(stats.reviewCount)})` : undefined,
    sellerUrl: typeof shop.name === "string" ? `https://jp.mercari.com/shops/profile/${shop.name}` : undefined,
    sellerItems: (Array.isArray(shop.shopItems) ? shop.shopItems : []).filter((s: any) => s?.productId && s.productId !== j.name).slice(0, 8).map((s: any): MarketItem => ({
      source: "mercari", sourceId: String(s.productId), url: mercariUrl(String(s.productId)), title: String(s.displayName ?? ""),
      price: Number(s.price), currency: "JPY", thumb: String(s.thumbnail ?? ""), soldOut: Array.isArray(s.productTags) && s.productTags.includes("sold_out"),
    })),
    tradeTags: ["メルカリShops", String(payer?.displayName ?? "")].filter(Boolean),
    ...(payer?.code ? { shippingIncluded: payer.code === "SELLER" } : {}),
    ...(auction ? { auction: true } : {}),
    ...(vs && vs.length > 1 ? { variants: vs } : {}),
    unbuyable: auction ? UNBUYABLE_AUCTION : options ? UNBUYABLE_OPTIONS : unbuyableDetail(title, description),
  };
}

// 없는 번호는 404(2026-12-04 실측) → item.ts 가 「없음」으로 가른다
export async function mercariShopsItem(id: string): Promise<MarketItemDetail> {
  return mercariShopsDetail(await mercariFetch("GET", `/v1/marketplaces/shops/products/${encodeURIComponent(id)}?view=FULL&imageType=JPEG`));
}

// 건강 점검용 — Shops 상품만 검색(itemTypes ITEM_TYPE_BEYOND, 2026-12-04 실측 20건). 일반 검색에는 Shops 가 드물게 섞여 표본을 못 잡는다
export async function mercariShopsSample(keyword: string): Promise<MarketItem[]> {
  const data = await mercariFetch("POST", "/v2/entities:search", {
    userId: "", pageSize: 10, pageToken: "", searchSessionId: crypto.randomUUID().replace(/-/g, ""),
    indexRouting: "INDEX_ROUTING_UNSPECIFIED", thumbnailTypes: [],
    searchCondition: { keyword, excludeKeyword: "", sort: "SORT_SCORE", order: "ORDER_DESC", status: ["STATUS_ON_SALE"], categoryId: [], priceMin: 0, priceMax: 0, itemConditionId: [], itemTypes: ["ITEM_TYPE_BEYOND"] },
    defaultDatasets: ["DATASET_TYPE_MERCARI"], serviceFrom: "suruga",
  });
  return (data.items ?? []).map(toSearchItem);
}

export async function mercariItem(id: string): Promise<MarketItemDetail> {
  if (isShopsId(id)) return mercariShopsItem(id);
  const res = await mercariFetch("GET", `/items/get?id=${encodeURIComponent(id)}&include_auction=true`);
  const d = res.data;
  const auction = isMercariItemAuction(d.auction_info);
  const s = d.seller ?? {};
  const r = s.ratings ?? {};
  const ratingTotal = Number(s.num_ratings ?? 0);
  const sellerItems = s.id
    ? await mercariSellerItems(s.id).then((l) => l.filter((i) => i.sourceId !== d.id).slice(0, 8)).catch(() => undefined)
    : undefined;
  const cat = d.item_category;
  return {
    source: "mercari", sourceId: d.id,
    url: `https://jp.mercari.com/item/${d.id}`,
    title: d.name, price: Number(d.price), currency: "JPY",
    thumb: d.photos?.[0] ?? "", soldOut: d.status !== "on_sale",
    description: d.description ?? "", images: d.photos ?? [],
    sellerName: s.name ?? "",
    condition: d.item_condition?.name ?? "",
    extra: {
      배송부담: d.shipping_payer?.name ?? "",
      발송지: d.shipping_from_area?.name ?? "",
      발송까지: d.shipping_duration?.name ?? "",
    },
    category: cat ? [cat.root_category_name, cat.parent_category_name, cat.name].filter(Boolean).join(" › ") : undefined,
    postedAt: d.updated ? new Date(Number(d.updated) * 1000).toISOString() : undefined,
    counts: { favorites: Number(d.num_likes ?? 0), chats: Number(d.num_comments ?? 0), ...(auction ? { bids: Number(d.auction_info.total_bids ?? 0) } : {}) },
    // 메루카리 평가는 좋아요/보통/나쁨 개수 — 총 건수와 좋아요 비율로 요약
    sellerRating: ratingTotal > 0
      ? `👍 ${Number(r.good ?? 0)} · ${Math.round((Number(r.good ?? 0) / ratingTotal) * 100)}% (${ratingTotal})`
      : undefined,
    sellerUrl: s.id ? `https://jp.mercari.com/user/profile/${s.id}` : undefined,
    sellerItems,
    tradeTags: [d.is_anonymous_shipping ? "匿名配送" : "", d.shipping_payer?.name ?? ""].filter(Boolean),
    ...(d.shipping_payer?.id != null ? { shippingIncluded: Number(d.shipping_payer.id) === 2 } : {}),
    ...(auction ? { auction: true, auctionInfo: mercariAuctionInfo(d.auction_info, d.status === "on_sale") } : {}),
    unbuyable: auction ? UNBUYABLE_AUCTION : unbuyableDetail(String(d.name ?? ""), d.description),
  };
}
