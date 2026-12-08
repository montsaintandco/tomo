import { describe, it, expect } from "vitest";
import { proxySettleFees, jpAirFeeJpy, jpRemitFeeJpy, settleKrw } from "../../lib/proxy-fees";
import { proxyOrderTotal } from "../../lib/fees";

// 2차 결제(엔) — 에어쉽 숫자: 품목당 ¥300, 송금 ¥180(<¥25,000)/¥250, 항공 원가 × 1.10 10엔 올림
describe("proxySettleFees", () => {
  const one = (price: number, g: number) => proxySettleFees([{ price, source: "mercari", seller: "A" }], g);
  it("0.5kg·1kg·2kg 상품 1개", () => {
    expect(one(3000, 500)).toMatchObject({ purchase: 300, remit: 180, ship: 1220, total: 1700 });   // 1107×1.1=1217.7→1220
    expect(one(3000, 1000)).toMatchObject({ ship: 1680, total: 2160 });                            // 1524→1680
    expect(one(3000, 2000)).toMatchObject({ ship: 2530, total: 3010 });                            // 2298→2530
  });
  it("판매자 2명 상품 2개 = 대행료 2번·송금 2번", () => {
    const f = proxySettleFees([{ price: 3000, source: "mercari", seller: "A" }, { price: 5000, source: "yahoo_flea", seller: "B" }], 1000);
    expect(f).toMatchObject({ purchase: 600, remit: 360, ship: 1680, total: 2640, groups: 2 });
  });
  it("플리마켓은 같은 판매자여도 상품마다 송금(에어쉽 jpFees flea 규칙)", () => {
    expect(proxySettleFees([{ price: 1000, source: "mercari", seller: "A" }, { price: 1000, source: "mercari", seller: "A" }], 500).groups).toBe(2);
  });
  it("쇼핑몰(플리마켓 밖)은 같은 판매처 합계로 한 번", () => {
    const f = proxySettleFees([{ price: 20000, source: "shop", seller: "S" }, { price: 6000, source: "shop", seller: "S" }], 500);
    expect(f).toMatchObject({ groups: 1, remit: 250 });
  });
  it("¥25,000 경계", () => {
    expect(jpRemitFeeJpy(24999)).toBe(180);
    expect(jpRemitFeeJpy(25000)).toBe(250);
    expect(one(24999, 1000).total).toBe(2160);
    expect(one(25000, 1000).total).toBe(2230);
  });
  it("표 밖 무게는 null(직접 입력)", () => {
    expect(jpAirFeeJpy(0)).toBeNull();
    expect(jpAirFeeJpy(400001)).toBeNull();
    expect(one(1000, 400001).total).toBeNull();
    expect(jpAirFeeJpy(1)).toBe(1100);   // 300g 995 → 1094.5 → 1100
  });
  it("원화 = 엔 × 결제 시점 JPY_KRW 반올림", () => {
    expect(settleKrw(1700, 9.4213)).toBe(16016);
  });
});

describe("proxyOrderTotal 2단계", () => {
  it("한국 고객(원화) = 1차 상품가만", () => {
    const t = proxyOrderTotal([{ price: 3000, currency: "JPY" }], "KRW", 9.5);
    expect(t).toMatchObject({ subtotal: 28500, intlShipping: 0, customs: 0, total: 28500, later: true });
  });
  it("일본 고객(엔)은 옛 정액 그대로", () => {
    const t = proxyOrderTotal([{ price: 10000, currency: "KRW" }], "JPY", 0.1);
    expect(t.later).toBeFalsy();
    expect(t.intlShipping).toBe(900);
  });
});
