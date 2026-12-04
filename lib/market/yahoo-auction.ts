// 야후옥션(ヤフオク·플리마 포함) 파서 (서버 전용) — tokyobuy lib/auction-server.ts 축약 이식
// 검색·상세 모두 __NEXT_DATA__ JSON. 검색은 2026-12-04 실측에서 <li class="Product"> 마크업이 사라져(0건) Next 화면으로 바뀜 —
// props.pageProps.initialState.search.items.listing.items[] {auctionId,title,price,buyNowPrice,bidCount,imageUrl,isFixedPrice,isFleamarketItem,endTime}
// 운영 노출: LIVE_SOURCES 에서 빠져 검색·장바구니에서는 부르지 않는다(숨김). 부르는 곳은 마켓 건강 점검(lib/market/health.ts)과
// 사람이 야후옥션 주소·번호를 검색창에 붙여넣어 연 「경매 · 구경만」 상세(2026-12-04, 상세 1회 호출 — 판매자 다른 상품은 부르지 않는다)
// 주의: 사이트 구조 변경에 취약 — 실패는 호출부에서 빈 결과 처리

/* eslint-disable @typescript-eslint/no-explicit-any */
import { fetchWithRetry, httpError } from "./http";
import type { SearchFilters, MarketItem, MarketItemDetail } from "./types";
import { unbuyableReason, UNBUYABLE_AUCTION } from "../unbuyable";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

// 429(과다 요청 차단)를 받으면 10분 부르지 않고 재시도도 안 한다 — 플리마 사고(2026-12-03)와 같은 대응. auctions.yahoo.co.jp 는 플리마와 다른 호스트라 따로 잔다
export const aucPause = { until: 0, ms: 10 * 60_000 };

async function fetchHtml(url: string): Promise<string> {
  if (Date.now() < aucPause.until) throw new Error("Yahoo Auction 429 (차단 대기 중)");
  const res = await fetchWithRetry(url, {
    headers: { "User-Agent": UA, "Accept-Language": "ja-JP,ja;q=0.9", Accept: "text/html,application/xhtml+xml" },
    next: { revalidate: 120 }, retries: 0,
  });
  if (res.status === 429 || res.status === 403) aucPause.until = Date.now() + aucPause.ms;
  if (!res.ok) {
    const err = await httpError("Yahoo Auction", res);
    // 차단 화면이 500·404 로 오기도 한다(2026-12-04 운영 점검: 500 + 現在表示できません) — 이것도 10분 쉰다
    if (/現在表示できません|Access Denied|Too Many Requests/i.test(String((err.cause as { message?: string } | undefined)?.message ?? ""))) aucPause.until = Date.now() + aucPause.ms;
    throw err;
  }
  return res.text();
}

function extractNextData(html: string): any {
  const i = html.indexOf("__NEXT_DATA__");
  if (i < 0) throw new Error("야후 응답 형식 변경");
  const start = html.indexOf("{", i);
  let depth = 0, inStr = false, esc = false;
  for (let j = start; j < html.length; j++) {
    const c = html[j];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return JSON.parse(html.slice(start, j + 1)); }
  }
  throw new Error("야후 데이터 추출 실패");
}


// 야후옥션 검색 파라미터: s1/o1 정렬(score2 추천, new 신착, cbids 현재가), min/max 가격, istatus 1 新品 2 中古
const YAHOO_SORT = { rec: "s1=score2&o1=d", new: "s1=new&o1=d", price_asc: "s1=cbids&o1=a", price_desc: "s1=cbids&o1=d" } as const;
export async function yahooAuctionSearch(keyword: string, f: SearchFilters = {}, page = 1): Promise<MarketItem[]> {
  const b = page > 1 ? `&b=${(page - 1) * 50 + 1}` : "";
  const extra = (f.min ? `&min=${f.min}` : "") + (f.max ? `&max=${f.max}` : "") + (f.cond === "new" ? "&istatus=1" : f.cond === "used" ? "&istatus=2" : "");
  return yahooAuctionSearchItems(await fetchHtml(
    `https://auctions.yahoo.co.jp/search/search?p=${encodeURIComponent(keyword)}&n=50&${YAHOO_SORT[f.sort ?? "rec"]}${extra}${b}`));
}

/** 검색 HTML → 카드(순수 함수, 단위 테스트 표본 tests/fixtures/market/yahoo-auction-search.html). 목록을 못 찾으면 형식 변경으로 던진다(조용한 0건 금지) */
export function yahooAuctionSearchItems(html: string): MarketItem[] {
  const list = extractNextData(html)?.props?.pageProps?.initialState?.search?.items?.listing;
  if (!list || !Array.isArray(list.items)) throw new Error(`야후옥션 검색 형식 변경 (len ${html.length})`);
  const items: MarketItem[] = [];
  const seen = new Set<string>();
  for (const it of list.items as any[]) {
    const id = String(it?.auctionId ?? "");
    const title = String(it?.title ?? "");
    if (!id || !title || seen.has(id) || items.length >= 40) continue;
    seen.add(id);
    const buyNow = Number(it.buyNowPrice) || 0;
    const fixed = it.isFixedPrice === true || it.isFleamarketItem === true;
    const auction = !fixed && buyNow === 0;
    items.push({
      source: "yahoo_auction", sourceId: id,
      url: `https://auctions.yahoo.co.jp/jp/auction/${id}`,
      title, price: buyNow > 0 ? buyNow : Number(it.price) || 0, currency: "JPY",
      thumb: typeof it.imageUrl === "string" ? it.imageUrl : "", soldOut: false,
      ...(it.isFreeShipping === true ? { shippingIncluded: true } : {}),
      // 즉시구매가도 정액도 아니면 입찰형 — 표시가는 현재가(낙찰가 미확정). 입찰 대행은 안 하므로 「구경만」(unbuyable)
      ...(auction ? { auction: true, unbuyable: UNBUYABLE_AUCTION } : unbuyableReason(title) ? { unbuyable: unbuyableReason(title) } : {}),
    });
  }
  return items;
}

function findItem(o: any): any {
  if (o && typeof o === "object") {
    if (typeof o.auctionId === "string" && typeof o.title === "string" && ("price" in o || "initPrice" in o)) return o;
    for (const v of Array.isArray(o) ? o : Object.values(o)) {
      const r = findItem(v);
      if (r) return r;
    }
  }
  return null;
}

// __NEXT_DATA__ 안의 상품 목록 객체들(auctionId+title) 수집 — 판매자 페이지용
function collectItems(o: any, out: any[], depth = 0): void {
  if (!o || typeof o !== "object" || depth > 12) return;
  if (typeof o.auctionId === "string" && typeof o.title === "string" && !out.some((x) => x.auctionId === o.auctionId)) { out.push(o); return; }
  for (const v of Array.isArray(o) ? o : Object.values(o)) collectItems(v, out, depth + 1);
}

// 판매자의 출품 목록 — /seller/<id> 페이지의 __NEXT_DATA__
export async function yahooSellerItems(sellerId: string, limit = 12): Promise<MarketItem[]> {
  const html = await fetchHtml(`https://auctions.yahoo.co.jp/seller/${encodeURIComponent(sellerId)}`);
  const j = extractNextData(html);
  const found: any[] = [];
  collectItems(j?.props?.pageProps ?? j, found);
  return found.slice(0, limit).map((it): MarketItem => {
    const buyNow = Number(it.buyNowPrice ?? it.bidorbuy ?? 0) || 0;
    const img = it.imageUrl ?? (typeof it.image === "string" ? it.image : it.image?.url) ?? it.img?.[0]?.image ?? "";
    const fixed = Boolean(it.isFixedPrice || it.isFleamarketItem || it.isFleaMarket);
    return {
      source: "yahoo_auction", sourceId: String(it.auctionId),
      url: `https://auctions.yahoo.co.jp/jp/auction/${it.auctionId}`,
      title: String(it.title), price: buyNow > 0 ? buyNow : Number(it.price) || 0, currency: "JPY",
      thumb: typeof img === "string" ? img : "", soldOut: Boolean(it.isClosed),
      auction: !fixed && buyNow === 0,
    };
  });
}

export async function yahooAuctionItem(id: string): Promise<MarketItemDetail> {
  if (!/^[a-zA-Z]?\d{5,}$/.test(id) && !/^[a-zA-Z]\d{5,}$/.test(id)) throw new Error("잘못된 상품 번호");
  return yahooAuctionDetail(await fetchHtml(`https://auctions.yahoo.co.jp/jp/auction/${id}`), id);
}

/** 상세 HTML → 공통 상세(순수 함수, 표본 tests/fixtures/market/yahoo-auction-item.html). 마켓 호출은 상세 1번뿐 — 판매자 다른 상품은 부르지 않는다(차단 악화 방지) */
export function yahooAuctionDetail(html: string, id: string): MarketItemDetail {
  const j = extractNextData(html);
  const item = findItem(j?.props?.pageProps ?? j);
  if (!item?.title) throw new Error("상품 정보를 찾을 수 없어요 (종료됐을 수 있어요)");

  const images: string[] = [];
  for (const im of item.img ?? []) {
    const u = typeof im === "string" ? im : im?.image ?? im?.url;
    if (u && !images.includes(u) && images.length < 8) images.push(u);
  }
  const buyNow = (() => {
    for (const k of Object.keys(item)) {
      if (/bidorbuy/i.test(k)) {
        const v = Number(item[k]);
        if (Number.isFinite(v) && v > 0) return v;
      }
    }
    return 0;
  })();
  const price = buyNow > 0 ? buyNow : Number(item.taxinPrice) || Number(item.price) || 0;

  const seller = item.seller ?? {};
  const sellerId: string = String(seller.aucUserId ?? seller.id ?? "");
  const rating = seller.rating ?? {};
  const catPath: string[] = Array.isArray(item.category?.path)
    ? item.category.path.map((c: any) => String(c?.name ?? "")).filter((n: string) => n && n !== "オークション")
    : [];
  const endsAt = typeof item.endTime === "string" && !Number.isNaN(Date.parse(item.endTime)) ? item.endTime : null;
  const cur = Number(item.price) || Number(item.taxinPrice) || 0;

  return {
    category: catPath.length ? catPath.join(" › ") : undefined,
    postedAt: item.startTime ? String(item.startTime) : undefined,
    counts: { favorites: Number(item.watchListNum ?? 0), bids: Number(item.bids ?? 0) },
    sellerRating: rating.summary != null ? `${rating.goodRating ?? ""} (${rating.summary})`.trim() : undefined,
    sellerUrl: seller.listUrl ?? (sellerId ? `https://auctions.yahoo.co.jp/seller/${sellerId}` : undefined),
    tradeTags: [
      item.isFleaMarket ? "フリマ(定額)" : buyNow > 0 ? "即決あり" : "オークション",
      item.chargeForShipping === "seller" ? "送料出品者負担" : item.chargeForShipping === "buyer" ? "送料落札者負担" : "",
      item.shipScheduleName ?? "",
      item.isWorldwideDelivery ? "海外発送可" : "",
    ].filter(Boolean),
    source: "yahoo_auction", sourceId: item.auctionId ?? id,
    url: `https://auctions.yahoo.co.jp/jp/auction/${item.auctionId ?? id}`,
    title: String(item.title), price, currency: "JPY",
    thumb: images[0] ?? "", soldOut: Boolean(item.isClosed),
    auction: !item.isFleaMarket && buyNow === 0,
    auctionInfo: { price: cur, bids: Number(item.bids ?? 0) || 0, startPrice: Number(item.initPrice ?? 0) || 0, endsAt, state: item.isClosed ? "closed" : "open", open: !item.isClosed },
    description: (Array.isArray(item.description) ? item.description.join("\n") : String(item.description ?? "")).slice(0, 800),
    images, sellerName: String(item.seller?.displayName ?? item.seller?.nickname ?? item.seller?.aucUserId ?? item.seller?.id ?? ""),
    condition: String(item.conditionName ?? ""),
    extra: {}, // 형태·입찰수는 tradeTags/counts로 옮김
  };
}
