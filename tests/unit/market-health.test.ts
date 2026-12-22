import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 2026-12-04 마켓 파서 재발 방지: 메루카리 Shops 상세, 야후옥션 검색 형식 변경, 목록↔상세 번호 정합, 건강 점검 판정.
// 표본은 tests/fixtures/market (실제 응답을 개인정보 없는 칸만 남겨 줄인 것)
vi.mock("next/cache", () => ({ unstable_cache: (fn: () => unknown) => fn }));
const fetchWithRetry = vi.fn();
vi.mock("../../lib/market/http", async (orig) => ({ ...(await orig<object>()), fetchWithRetry: (...a: unknown[]) => fetchWithRetry(...a) }));
const report = vi.fn();
vi.mock("../../lib/observe", () => ({ report: (...a: unknown[]) => report(...a) }));

import { mercariShopsDetail, toSearchItem, isShopsId, mercariUrl } from "../../lib/market/mercari";
import { yahooAuctionSearchItems, aucPause } from "../../lib/market/yahoo-auction";
import { toItem as fleaToItem, fleaPause } from "../../lib/market/yahoo-flea";
import { loadItemResult, upsertExternalItem } from "../../lib/market/item";
import { parseMarketUrl } from "../../lib/market/url";
import { detailIdOk, visibleItems, type MarketItem } from "../../lib/market/types";
import { classify, checkPair, missingFields, summarizeHealth, type HealthResult } from "../../lib/market/health";
import { alertsOf, recoveredOf } from "../../lib/market/health-run";
import { recheckDecision, BLOCKING } from "../../lib/price-check";
import { unbuyableKind, ruleFlags } from "../../lib/item-insight";
import { isMarketImageUrl } from "../../lib/url-guard";
import { UNBUYABLE_OPTIONS, UNBUYABLE_AUCTION } from "../../lib/unbuyable";

const fx = (n: string) => readFileSync(join(__dirname, "../fixtures/market", n), "utf8");
const SHOP_SINGLE = JSON.parse(fx("mercari-shops-single.json"));
const SHOP_OPTIONS = JSON.parse(fx("mercari-shops-options.json"));
const res = (body: unknown, status = 200) => ({ ok: status < 400, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)), json: async () => body });

beforeEach(() => { fetchWithRetry.mockReset(); report.mockReset(); fleaPause.until = 0; aucPause.until = 0; });

describe("메루카리 Shops", () => {
  it("번호 판별·주소", () => {
    expect(isShopsId("RUzk4HQaB8246HW3Vw7xan")).toBe(true);
    expect(isShopsId("m30805401475")).toBe(false);
    expect(mercariUrl("RUzk4HQaB8246HW3Vw7xan")).toBe("https://jp.mercari.com/shops/product/RUzk4HQaB8246HW3Vw7xan");
    expect(parseMarketUrl("https://jp.mercari.com/shops/product/2JaQeXGUeLxyhX46FGftAS")).toEqual({ source: "mercari", id: "2JaQeXGUeLxyhX46FGftAS" });
    expect(parseMarketUrl("https://jp.mercari.com/en/shops/product/2JaQeXGUeLxyhX46FGftAS?x=1")).toEqual({ source: "mercari", id: "2JaQeXGUeLxyhX46FGftAS" });
  });

  it("옵션 하나(재고 5) — 살 수 있는 상세", () => {
    const d = mercariShopsDetail(SHOP_SINGLE);
    expect(d).toMatchObject({ source: "mercari", sourceId: "RUzk4HQaB8246HW3Vw7xan", price: 1880, soldOut: false, shippingIncluded: true, condition: "新品、未使用" });
    expect(d.url).toContain("/shops/product/");
    expect(d.images.length).toBeGreaterThan(0);
    expect(d.images.every((u) => isMarketImageUrl("mercari", u))).toBe(true); // Shops 사진 호스트 허용
    expect(d.sellerName).toContain("mini2x");
    expect(d.sellerRating).toMatch(/^★5 \(\d+\)$/);
    expect(d.extra.재고).toBe("5");
    expect(d.category).toBe("ゲーム・おもちゃ・グッズ › トレーディングカード › ポケモンカードゲーム");
    expect(d.unbuyable).toBeUndefined();
    expect(unbuyableKind(d)).toBeNull();
    expect(missingFields(d)).toEqual([]);
  });

  it("옵션 둘 이상(구조 읽음) — 고를 옵션으로 낸다(12/04 후반: 옵션 구매 지원)", () => {
    const d = mercariShopsDetail(SHOP_OPTIONS);
    expect(d.unbuyable).toBeUndefined();
    expect(d.variants?.map((v) => v.name)).toEqual(["ブラック", "グレー", "ネイビー"]);
    expect(unbuyableKind(d)).toBeNull();
  });

  it("옵션 구조를 못 읽으면 「구경만」(옵션), 구매자 지정 경고로 섞이지 않음", () => {
    const d = mercariShopsDetail({ ...SHOP_OPTIONS, productDetail: { ...SHOP_OPTIONS.productDetail, variants: undefined } });
    expect(d.unbuyable).toBe(UNBUYABLE_OPTIONS);
    expect(unbuyableKind(d)).toBe("options");
    expect(ruleFlags(d)).not.toContain("buyer_only");
  });

  it("품절·가격 이상은 그대로 드러낸다", () => {
    expect(mercariShopsDetail({ ...SHOP_SINGLE, productTags: ["sold_out"] }).soldOut).toBe(true);
    expect(() => mercariShopsDetail({ ...SHOP_SINGLE, price: "0" })).toThrow(/형식 변경/);
  });

  it("loadItemResult 가 Shops 번호를 Shops API 로 읽는다(예전: items/get 400 → 「없음」)", async () => {
    fetchWithRetry.mockImplementation(async (url: string) => (url.includes("/v1/marketplaces/shops/products/RUzk4HQaB8246HW3Vw7xan") ? res(SHOP_SINGLE) : res("", 400)));
    const r = await loadItemResult("mercari", "RUzk4HQaB8246HW3Vw7xan");
    expect(r.item?.price).toBe(1880);
    expect(report).not.toHaveBeenCalled();
  });

  it("없는 Shops 번호(404)는 「없음」", async () => {
    fetchWithRetry.mockResolvedValue(res({ code: 5 }, 404));
    expect(await loadItemResult("mercari", "AAAAAAAAAAAAAAAAAAAAAA")).toEqual({ item: null, gone: true });
  });

  it("옵션 구조를 못 읽는 상품은 장바구니·대행 신청에서 거부(409 options), 결제 직전 재확인도 막는다", async () => {
    fetchWithRetry.mockResolvedValue(res({ ...SHOP_OPTIONS, productDetail: { ...SHOP_OPTIONS.productDetail, variants: "x" } }));
    const r = await upsertExternalItem({} as never, "mercari", "2JZykvxJS8w3vdMxQA9bK2", {}, { allowClientSnapshot: true });
    expect(r).toMatchObject({ status: 409, code: "options" });
    const d = recheckDecision(880, { price: 880, status: "active", fetchedAt: new Date().toISOString() }, { price: 880, soldOut: false, options: true }, Date.now());
    expect(d.kind).toBe("options");
    expect(BLOCKING).toContain("options");
  });

  it("검색 카드: Shops 는 Shops 주소, 송료 정보 없음(\"0\")은 비운다", () => {
    const { items } = JSON.parse(fx("mercari-search.json"));
    const shop = toSearchItem(items.find((i: { itemType: string }) => i.itemType === "ITEM_TYPE_BEYOND"));
    expect(shop.url).toContain("/shops/product/");
    expect(shop.shippingIncluded).toBeUndefined();
  });
});

describe("야후옥션", () => {
  it("검색: __NEXT_DATA__ listing 에서 읽는다(2026-12-04 마크업 변경으로 0건이던 것)", () => {
    const items = yahooAuctionSearchItems(fx("yahoo-auction-search.html"));
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ sourceId: "d1254819081", price: 4999 }); // 정액
    expect(items[0].auction).toBeUndefined();
    expect(items[1]).toMatchObject({ sourceId: "k1254774323", price: 10000 }); // 즉결 있음 → 즉결가
    expect(items[2]).toMatchObject({ sourceId: "u1254340036", auction: true, unbuyable: UNBUYABLE_AUCTION });
    expect(items.every((i) => missingFields(i).length === 0)).toBe(true);
  });

  it("검색 형식이 또 바뀌면 조용한 0건 대신 형식 변경 오류", () => {
    expect(() => yahooAuctionSearchItems('<html><li class="Product" data-auction-id="x"></li></html>')).toThrow(/형식 변경/);
  });

  it("상세: 표본 파싱(LIVE_SOURCES 밖이라 화면은 숨김 — 점검만 부른다)", async () => {
    fetchWithRetry.mockImplementation(async (url: string) => (url.includes("/jp/auction/") ? res(fx("yahoo-auction-item.html")) : res("<html></html>", 404)));
    const r = await loadItemResult("yahoo_auction", "d1254819081");
    expect(r.item).toMatchObject({ title: expect.stringContaining("ポケモンカード"), price: 4999 });
    expect(r.item!.images.length).toBeGreaterThan(0);
  });

  it("429 면 10분 쉰다(재시도 없음)", async () => {
    fetchWithRetry.mockResolvedValue(res("<title>x</title>", 429));
    expect((await loadItemResult("yahoo_auction", "d1254819081")).gone).toBe(false);
    expect(aucPause.until).toBeGreaterThan(Date.now());
    expect(fetchWithRetry.mock.calls[0][1]).toMatchObject({ retries: 0 });
  });
});

describe("목록 ↔ 상세 정합", () => {
  // 목록에 나가는 모든 항목은 ① 상세를 열 수 있는 번호 형식이고 ② 카드 주소를 붙여넣으면 같은 상품으로 돌아온다
  const lists: [string, MarketItem[]][] = [
    ["메루카리(일반+Shops)", JSON.parse(fx("mercari-search.json")).items.map(toSearchItem)],
    ["Shops 판매자 다른 상품", mercariShopsDetail(SHOP_SINGLE).sellerItems ?? []],
    ["야후옥션", yahooAuctionSearchItems(fx("yahoo-auction-search.html"))],
    ["야후 플리마", [fleaToItem({ id: "z738546624", title: "t", price: 100, thumbnailImageUrl: "https://auctions.c.yimg.jp/a.jpg" })]],
  ];
  it.each(lists)("%s", (_, items) => {
    expect(items.length).toBeGreaterThan(0);
    for (const it of items) {
      expect(detailIdOk(it.source, it.sourceId), `${it.source} ${it.sourceId}`).toBe(true);
      expect(parseMarketUrl(it.url), it.url).toEqual({ source: it.source, id: it.sourceId });
    }
  });
  it("못 여는 번호는 목록에서 빠진다", () => {
    const bad = { ...toSearchItem({ id: "x-1", name: "t", price: 1, status: "ITEM_STATUS_ON_SALE" }) };
    expect(visibleItems([bad])).toEqual([]);
  });
});

describe("건강 점검 판정", () => {
  it("사유 분류", () => {
    expect(classify("Yahoo Flea 429 (Yahoo! JAPAN - ご覧になろうとしているページは現在表示できません。)")).toBe("blocked");
    expect(classify("Mercari API 403")).toBe("blocked");
    // 2026-12-04 운영: 야후옥션 상세가 500 상태로 차단 화면을 줌
    expect(classify("Yahoo Auction 500 (Yahoo! JAPAN - ご覧になろうとしているページは現在表示できません。)")).toBe("blocked");
    expect(classify("Yahoo Flea 404 (Yahoo!フリマ（旧PayPayフリマ）)")).toBe("gone");
    expect(classify("Mercari API 400")).toBe("gone");
    expect(classify("The operation was aborted due to timeout")).toBe("timeout");
    expect(classify("야후 응답 형식 변경")).toBe("format");
  });

  it("플리마 상세 429 차단 화면은 「차단」(검색은 정상)", async () => {
    fetchWithRetry.mockImplementation(async (url: string) => (url.includes("/item/") ? res(fx("yahoo-flea-429.html"), 429) : res({})));
    const { yahooFleaItem } = await import("../../lib/market/yahoo-flea");
    const search = async () => Array.from({ length: 6 }, (_, i) => fleaToItem({ id: `z73854662${i}`, title: "t", price: 100, thumbnailImageUrl: "https://a/1.jpg" }));
    const [s, d] = await checkPair({ prefix: "yahoo_flea", source: "yahoo_flea", search, detail: yahooFleaItem }, detailIdOk);
    expect(s).toMatchObject({ ok: true, n: 6 });
    expect(d).toMatchObject({ ok: false, reason: "blocked" });
    expect(d.msg).toContain("ご覧になろうとしているページ");
  });

  it("0건·필수 칸 누락·상세 「없음」·못 여는 번호는 실패", async () => {
    const one = (o: Partial<MarketItem> = {}): MarketItem => ({ source: "mercari", sourceId: "m123456789", url: "", title: "t", price: 1, currency: "JPY", thumb: "https://a", soldOut: false, ...o });
    const detail = async () => ({ ...one(), description: "", images: ["https://a"], sellerName: "", condition: "", extra: {} });
    const run = (items: MarketItem[], d = detail) => checkPair({ prefix: "m", source: "mercari", search: async () => items, detail: d }, detailIdOk);
    expect((await run([one()]))[0]).toMatchObject({ ok: false, reason: "empty" });
    expect((await run(Array(5).fill(one({ price: 0 }))))[0]).toMatchObject({ ok: false, reason: "missing_fields", msg: "price" });
    expect((await run(Array(5).fill(one()), async () => { throw new Error("Mercari API 400"); }))[1]).toMatchObject({ ok: false, reason: "gone" });
    // 첫 상품만 「없음」(검색 직후 삭제)이면 다음 상품으로 본다. 차단은 다시 부르지 않는다
    const seen: string[] = [];
    const firstGone = (msg: string) => async (id?: string) => { seen.push(id!); if (seen.length === 1) throw new Error(msg); return detail(); };
    const five = Array.from({ length: 5 }, (_, i) => one({ sourceId: `m12345678${i}` }));
    expect((await run(five, firstGone("Mercari API 404")))[1]).toMatchObject({ ok: true, id: "m123456781" });
    seen.length = 0;
    expect((await run(five, firstGone("Yahoo Flea 429")))[1]).toMatchObject({ ok: false, reason: "blocked" });
    expect(seen).toHaveLength(1);
    expect((await run(Array(5).fill(one({ sourceId: "bad-id" }))))[1]).toMatchObject({ ok: false, reason: "format" });
    expect(await run(Array(5).fill(one()))).toMatchObject([{ ok: true }, { ok: true }]);
  });

  it("알림 대상: 숨김 소스·건너뜀 제외", () => {
    const r = (o: Partial<HealthResult>): HealthResult => ({ check: "c", source: "mercari", ok: false, reason: "blocked", ms: 0, ...o });
    expect(alertsOf([r({}), r({ hidden: true, source: "yahoo_auction" }), r({ reason: "skipped" }), r({ ok: true, reason: "ok" })])).toHaveLength(1);
  });

  it("요약: 마지막 결과와 마지막 성공 시각", () => {
    const row = (at: string, ok: boolean) => ({ ok: true, created_at: at, detail: { results: [{ check: "yahoo_flea_detail", source: "yahoo_flea" as const, ok, reason: ok ? "ok" as const : "blocked" as const, ms: 0 }] } });
    const s = summarizeHealth([row("2026-12-04T06:00Z", false), row("2026-12-04T00:00Z", false), row("2026-12-03T00:00Z", true)]);
    expect(s.checks[0]).toMatchObject({ ok: false, reason: "blocked", lastOkAt: "2026-12-03T00:00Z" });
    expect(s.down).toEqual(["yahoo_flea_detail:blocked"]);
  });
});

describe("검색에서 뺀 소스(당근)의 점검", () => {
  const item = { source: "daangn" as const, sourceId: "a1", url: "", title: "t", price: 1, currency: "KRW" as const, thumb: "x", soldOut: false };
  const detail = async (id: string) => { if (id === "gone1") throw new Error("Daangn 404"); return { ...item, sourceId: id, images: ["x"] } as never; };
  const pair = (search: () => Promise<MarketItem[]>, d = detail) => checkPair({ prefix: "daangn", source: "daangn", searchOff: true, sampleIds: ["gone1", "a2"], search, detail: d }, detailIdOk);

  it("검색이 막혀도 알리지 않고, 상세는 고정 표본으로 계속 본다", async () => {
    const r = await pair(async () => { throw new Error("Daangn 202 차단(확인 절차)"); });
    expect(r.map((x) => [x.check, x.ok, x.reason, x.id])).toEqual([["daangn_search", false, "blocked", undefined], ["daangn_detail", true, "ok", "a2"]]);
    expect(alertsOf(r)).toEqual([]);
    expect(recoveredOf(r)).toEqual([]);
  });
  it("상세까지 막히면 알린다", async () => {
    const r = await pair(async () => { throw new Error("Daangn 202 차단(확인 절차)"); }, async () => { throw new Error("Daangn 202 차단(확인 절차)"); });
    expect(alertsOf(r).map((x) => x.check)).toEqual(["daangn_detail"]);
  });
  it("검색이 다시 되면 되살릴 때라고 알린다", async () => {
    const r = await pair(async () => Array.from({ length: 6 }, (_, i) => ({ ...item, sourceId: `b${i}` })));
    expect(recoveredOf(r).map((x) => x.check)).toEqual(["daangn_search"]);
  });
});