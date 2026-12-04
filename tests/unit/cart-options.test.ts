import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 2026-12-04 메루카리 Shops 옵션 구매(0062)·야후옥션 주소 붙여넣기 「구경만」.
// DB 규칙(cart_line_price·트리거)은 docs/aaa/20-rehearsal-0062.sql 이 운영 DB 에서 본다. 여기서는 같은 규칙의 TS 쪽과 재확인·파서
vi.mock("next/cache", () => ({ unstable_cache: (fn: () => unknown) => fn }));
const fetchWithRetry = vi.fn();
vi.mock("../../lib/market/http", async (orig) => ({ ...(await orig<object>()), fetchWithRetry: (...a: unknown[]) => fetchWithRetry(...a) }));
vi.mock("../../lib/observe", () => ({ report: vi.fn() }));

import { mercariShopsDetail, shopsVariants } from "../../lib/market/mercari";
import { yahooAuctionDetail, aucPause } from "../../lib/market/yahoo-auction";
import { upsertExternalItem, isGoneError } from "../../lib/market/item";
import { lineVerdict, linePrice, readVariants, optionLabel } from "../../lib/cart-line";
import { liveForLine, recheckDecision, recheckItems, BLOCKING } from "../../lib/price-check";
import { resolveSearchInput } from "../../lib/search-input";
import { UNBUYABLE_OPTIONS } from "../../lib/unbuyable";
import type { MarketItemDetail } from "../../lib/market/types";

const fx = (n: string) => readFileSync(join(__dirname, "../fixtures/market", n), "utf8");
const SHOP = JSON.parse(fx("mercari-shops-options.json"));
const res = (body: unknown, status = 200) => ({ ok: status < 400, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)), json: async () => body });
const withVariants = (vs: unknown) => ({ ...SHOP, productDetail: { ...SHOP.productDetail, variants: vs } });
const V = [
  { id: "VARAAAAAAAA1", name: "ブラック", price: 1000, stock: 2, sold: false },
  { id: "VARBBBBBBBB2", name: "グレー", price: 1500, stock: 1, sold: false },
  { id: "VARCCCCCCCC3", name: "ネイビー", price: 1000, stock: 0, sold: true },
];

beforeEach(() => { fetchWithRetry.mockReset(); aucPause.until = 0; });

describe("Shops 옵션 읽기", () => {
  it("실측 표본: 번호·원문 라벨·재고, 옵션별 가격이 없으면 상품 가격", () => {
    const d = mercariShopsDetail(SHOP);
    expect(d.variants).toEqual([
      { id: "2JZykvxVCcsji5k97B36HV", name: "ブラック", price: 880, stock: 2, sold: false },
      { id: "2JZykvxZd5cAkvrgqjkYNr", name: "グレー", price: 880, stock: 2, sold: false },
      { id: "2JZykvxbqDRDXhvxtYdvX8", name: "ネイビー", price: 880, stock: 3, sold: false },
    ]);
    expect(d.unbuyable).toBeUndefined();
  });
  it("옵션별 가격이 오면 그 값, 사이즈는 라벨에 붙는다, 재고 0 은 품절", () => {
    const vs = shopsVariants([{ variantId: "AAAAAAAA1", displayName: "黒", size: "M", quantity: "0", soldOut: false, price: "990" }, { variantId: "AAAAAAAA2", displayName: "黒", size: "L", quantity: "3" }], 880);
    expect(vs).toEqual([{ id: "AAAAAAAA1", name: "黒 M", price: 990, stock: 0, sold: true }, { id: "AAAAAAAA2", name: "黒 L", price: 880, stock: 3, sold: false }]);
  });
  it("구조를 못 읽으면 null → 「구경만」: 누락·빈 배열·라벨 겹침·번호 없음·재고 칸 없음", () => {
    for (const bad of [undefined, [], "x",
      [{ variantId: "AAAAAAAA1", displayName: "黒", quantity: "1" }, { variantId: "AAAAAAAA2", displayName: "黒", quantity: "1" }],
      [{ variantId: "", displayName: "黒", quantity: "1" }, { variantId: "AAAAAAAA2", displayName: "白", quantity: "1" }],
      [{ variantId: "AAAAAAAA1", displayName: "黒" }, { variantId: "AAAAAAAA2", displayName: "白", quantity: "1" }]]) {
      expect(mercariShopsDetail(withVariants(bad)).unbuyable).toBe(UNBUYABLE_OPTIONS);
    }
  });
  it("옵션 하나짜리는 옵션 고르기 없이 일반 상품", () => {
    const d = mercariShopsDetail(withVariants([SHOP.productDetail.variants[0]]));
    expect(d.variants).toBeUndefined();
    expect(d.unbuyable).toBeUndefined();
  });
});

describe("줄 금액(lib/cart-line = DB cart_line_price)", () => {
  it("옵션 줄은 그 옵션 가격", () => {
    expect(lineVerdict(1000, V, "VARBBBBBBBB2")).toEqual({ ok: true, price: 1500, name: "グレー" });
  });
  it("옵션 없는 상품·옛 줄은 상품 가격 그대로", () => {
    expect(lineVerdict(2000, null, "")).toEqual({ ok: true, price: 2000, name: "" });
    expect(lineVerdict(2000, [V[0]], null)).toEqual({ ok: true, price: 2000, name: "" });
  });
  it("옵션 상품을 옵션 없이 = 옵션 필요, 없는 옵션 = 없어짐, 품절·재고 0·가격 이상 = 품절", () => {
    expect(lineVerdict(1000, V, "")).toEqual({ ok: false, reason: "option_required" });
    expect(lineVerdict(1000, V, "NOPE00000000")).toEqual({ ok: false, reason: "option_gone" });
    expect(lineVerdict(1000, V, "VARCCCCCCCC3")).toEqual({ ok: false, reason: "option_sold" });
    expect(lineVerdict(1000, [{ ...V[0], stock: 0, sold: false }, V[1]], "VARAAAAAAAA1")).toEqual({ ok: false, reason: "option_sold" });
    expect(lineVerdict(1000, [{ ...V[0], price: 0 }, V[1]], "VARAAAAAAAA1")).toEqual({ ok: false, reason: "option_sold" });
    expect(linePrice(1000, V, "VARCCCCCCCC3")).toEqual({ price: 1000, blocked: true });
  });
  it("sold 칸이 boolean 이 아니면 품절로 본다(DB 와 같은 쪽으로 막음)", () => {
    expect(readVariants([{ id: "A1234567", name: "x", price: 1, stock: 1 }])[0].sold).toBe(true);
  });
  it("옵션 표시는 원문이 앞, 번역은 괄호", () => {
    expect(optionLabel("ブラック", "블랙")).toBe("ブラック (블랙)");
    expect(optionLabel("ブラック", "ブラック")).toBe("ブラック");
  });
});

describe("결제 직전 재확인 — 그 옵션의 가격·재고", () => {
  const live = { price: 1000, soldOut: false, variants: V } as unknown as MarketItemDetail;
  const fresh = { price: 1500, status: "active", fetchedAt: new Date().toISOString() };
  it("옵션 줄: 그 옵션 가격으로 판정(올랐으면 막힘), 품절·없어짐은 sold", () => {
    expect(recheckDecision(1500, fresh, liveForLine(live, "VARBBBBBBBB2"), Date.now()).kind).toBe("ok");
    const up = { ...live, variants: [V[0], { ...V[1], price: 1800 }, V[2]] } as MarketItemDetail;
    expect(recheckDecision(1500, fresh, liveForLine(up, "VARBBBBBBBB2"), Date.now())).toEqual({ kind: "up", price: 1800 });
    expect(recheckDecision(1000, fresh, liveForLine(live, "VARCCCCCCCC3"), Date.now()).kind).toBe("sold");
    expect(recheckDecision(1000, fresh, liveForLine(live, "GONE00000000"), Date.now()).kind).toBe("sold");
  });
  it("옵션 없는 줄인데 상품이 옵션 상품이 됨 = options(막힘)", () => {
    expect(recheckDecision(1000, fresh, liveForLine(live, null), Date.now()).kind).toBe("options");
    expect(BLOCKING).toContain("options");
  });
  it("옵션 없는 상품은 예전과 같다", () => {
    const plain = { price: 2000, soldOut: false } as MarketItemDetail;
    expect(liveForLine(plain, null)).toEqual({ price: 2000, soldOut: false, auction: false, options: false });
  });
  it("recheckItems: 줄 번호로 바뀜을 돌려주고 variants 를 캐시에 적는다", async () => {
    fetchWithRetry.mockResolvedValue(res(withVariants([
      { variantId: "VARAAAAAAAA1", displayName: "ブラック", quantity: "2" }, { variantId: "VARBBBBBBBB2", displayName: "グレー", quantity: "0" }])));
    const updates: unknown[] = [];
    const admin = { from: () => ({ update: (x: unknown) => { updates.push(x); return { eq: async () => ({ error: null }) }; } }) };
    const out = await recheckItems(admin as never, [
      { id: "ext-1", line: "line-grey", variant_id: "VARBBBBBBBB2", source: "mercari", source_id: "2JZykvxJS8w3vdMxQA9bK2", title: "t", price: 880, currency: "JPY", status: "active", fetched_at: new Date().toISOString() },
      { id: "ext-1", line: "line-black", variant_id: "VARAAAAAAAA1", source: "mercari", source_id: "2JZykvxJS8w3vdMxQA9bK2", title: "t", price: 880, currency: "JPY", status: "active", fetched_at: new Date().toISOString() },
    ], { "line-grey": 880, "line-black": 880 });
    expect(out.map((c) => [c.id, c.kind])).toEqual([["line-grey", "sold"], ["line-black", "ok"]]);
    expect((updates[0] as { variants: { name: string }[] }).variants.map((v) => v.name)).toEqual(["ブラック", "グレー"]);
  });
});

describe("담기(upsertExternalItem) — 옵션 번호", () => {
  const admin = () => ({ from: () => ({ upsert: () => ({ select: () => ({ single: async () => ({ data: { id: "ext-1" }, error: null }) }) }) }) });
  it("옵션 없이 담기 = option_required, 품절 옵션 = option_sold, 고른 옵션 = 통과", async () => {
    fetchWithRetry.mockResolvedValue(res(withVariants([
      { variantId: "VARAAAAAAAA1", displayName: "ブラック", quantity: "2" }, { variantId: "VARBBBBBBBB2", displayName: "グレー", quantity: "0" }])));
    expect(await upsertExternalItem(admin() as never, "mercari", "2JZykvxJS8w3vdMxQA9bK2", {}, { allowClientSnapshot: false })).toMatchObject({ status: 409, code: "option_required" });
    expect(await upsertExternalItem(admin() as never, "mercari", "2JZykvxJS8w3vdMxQA9bK2", {}, { allowClientSnapshot: false, variantId: "VARBBBBBBBB2" })).toMatchObject({ status: 409, code: "option_sold" });
    expect(await upsertExternalItem(admin() as never, "mercari", "2JZykvxJS8w3vdMxQA9bK2", {}, { allowClientSnapshot: false, variantId: "VARAAAAAAAA1" })).toEqual({ id: "ext-1" });
  });
  it("대행 신청(견적) 경로는 옵션 칸이 없어 옵션 상품을 거부", async () => {
    fetchWithRetry.mockResolvedValue(res(SHOP));
    expect(await upsertExternalItem(admin() as never, "mercari", "2JZykvxJS8w3vdMxQA9bK2", {}, { allowClientSnapshot: true })).toMatchObject({ status: 409, code: "option_required" });
  });
});

describe("야후옥션 주소 붙여넣기 — 「경매 · 구경만」", () => {
  it("주소·경매 번호 → 야후옥션 상세. 메루카리 번호·플리마(z)는 그대로", () => {
    expect(resolveSearchInput("https://page.auctions.yahoo.co.jp/jp/auction/d1254819081")).toEqual({ source: "yahoo_auction", id: "d1254819081" });
    expect(resolveSearchInput("auctions.yahoo.co.jp/jp/auction/x1197236412?x=1")).toEqual({ source: "yahoo_auction", id: "x1197236412" });
    expect(resolveSearchInput("D1254819081")).toEqual({ source: "yahoo_auction", id: "d1254819081" });
    expect(resolveSearchInput("m12345678901")).toEqual({ source: "mercari", id: "m12345678901" });
    expect(resolveSearchInput("z123456789")).toBeNull();
  });
  it("상세 표본: 제목·현재가·마감·사진, 판매자 다른 상품은 부르지 않는다", () => {
    const d = yahooAuctionDetail(fx("yahoo-auction-item.html"), "d1254819081");
    expect(d.auctionInfo).toMatchObject({ price: 4999, endsAt: "2026-12-04T21:59:45+09:00", open: true });
    expect(d.title).toBeTruthy();
    expect(d.sellerItems).toBeUndefined();
    expect(fetchWithRetry).not.toHaveBeenCalled();
  });
  it("차단 화면(404·500 + 現在表示できません)은 「없음」이 아니다 → 404 대신 「불러오지 못했어요」", () => {
    expect(isGoneError("Yahoo Auction 404 (Yahoo! JAPAN - ご覧になろうとしているページは現在表示できません。)")).toBe(false);
    expect(isGoneError("Yahoo Auction 500 (Yahoo! JAPAN - ご覧になろうとしているページは現在表示できません。)")).toBe(false);
    expect(isGoneError("Yahoo Auction 404 (-)")).toBe(true);
  });
  it("차단 화면을 받으면 10분 쉰다", async () => {
    const { yahooAuctionItem } = await import("../../lib/market/yahoo-auction");
    fetchWithRetry.mockResolvedValue({ ok: false, status: 500, text: async () => "<title>Yahoo! JAPAN - ご覧になろうとしているページは現在表示できません。</title>" });
    await expect(yahooAuctionItem("d1254819081")).rejects.toThrow(/500/);
    expect(aucPause.until).toBeGreaterThan(Date.now());
    await expect(yahooAuctionItem("d1254819081")).rejects.toThrow(/차단 대기/);
    expect(fetchWithRetry).toHaveBeenCalledTimes(1);
  });
});
