import { describe, it, expect, vi } from "vitest";
import { shipDueLabel, txMail, MAIL_KINDS } from "../../lib/ship-due";
import { sendMail } from "../../lib/mail";
import { NOTIF_KINDS } from "../../lib/notifications";
import { readFileSync } from "node:fs";

describe("0073 발송 마감", () => {
  it("마감(다음 날 00:00 KST)을 3일째 23:59 로 보인다", () => {
    expect(shipDueLabel("2026-12-15T00:00:00+09:00")).toBe("12/14 23:59");
    expect(shipDueLabel("2026-12-14T15:00:00Z")).toBe("12/14 23:59");
  });
  it("메일 종류는 앱 알림 종류이고 DB 인덱스와 같다", () => {
    for (const k of MAIL_KINDS) expect(NOTIF_KINDS as readonly string[]).toContain(k);
    const sql = readFileSync("supabase/migrations/0073_ship_due_auto_cancel.sql", "utf8");
    expect(sql).toContain(`kind in (${MAIL_KINDS.map((k) => `'${k}'`).join(", ")})`);
  });
  it("메일 본문에 상품·마감·거래 링크", () => {
    const m = txMail("ja", { kind: "tx_ship_due_soon", ref_id: "abc", data: { title: "カメラ", due_at: "2026-12-15T00:00:00+09:00" } }, "https://tomomarket.net");
    expect(m.subject.startsWith("[TOMO] ")).toBe(true);
    expect(m.text).toContain("カメラ");
    expect(m.text).toContain("12/14 23:59");
    expect(m.text).toContain("https://tomomarket.net/transactions/abc");
  });
});

describe("sendMail", () => {
  it("키가 없으면 보내지 않는다", async () => {
    const f = vi.fn();
    expect(await sendMail({ to: "a@b.c", subject: "s", text: "t" }, {}, f as unknown as typeof fetch)).toEqual({ ok: false, skipped: "RESEND_API_KEY" });
    expect(f).not.toHaveBeenCalled();
  });
  it("MAIL_TEST_TO 가 있으면 그 주소로만", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ id: "m1" }), { status: 200 }));
    const r = await sendMail({ to: "seller@x.y", subject: "s", text: "t" }, { RESEND_API_KEY: "k", MAIL_TEST_TO: "ops@internal.test" }, f as unknown as typeof fetch);
    expect(r).toEqual({ ok: true, id: "m1" });
    const body = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.to).toEqual(["ops@internal.test"]);
    expect(body.subject).toContain("seller@x.y");
  });
});

describe("0074 도착·정산 기한", () => {
  const sql = readFileSync("supabase/migrations/0074_arrival_payout_terms.sql", "utf8");
  it("공휴일 표에 2026·2027 평일 공휴일·대체공휴일이 있다(우주항공청 월력요항)", () => {
    for (const d of ["2026-12-25", "2027-01-01", "2027-02-08", "2027-02-09", "2027-05-03", "2027-07-19", "2027-09-14", "2027-10-11", "2027-12-27"]) expect(sql).toContain(`'${d}'`);
  });
  it("도착 알림 종류를 앱이 안다", () => {
    expect(NOTIF_KINDS as readonly string[]).toContain("tx_arrived");
  });
});

describe("0075 국내 택배비 정액", () => {
  it("꺼짐(0)이면 결제 금액은 지금과 같고, 켜면 국경 간 거래에만 더한다(DB tx_charge_base 와 같은 식)", async () => {
    const { txChargeBase } = await import("../../lib/fees");
    const base = { item_price: 10000, intl_shipping_fee: 5000, customs_deposit: 0, is_cross_border: true };
    expect(txChargeBase(base)).toBe(15000);
    expect(txChargeBase({ ...base, domestic_ship_fee: 0 })).toBe(15000);
    expect(txChargeBase({ ...base, domestic_ship_fee: 4000 })).toBe(19000);
    expect(txChargeBase({ ...base, is_cross_border: false, domestic_ship_fee: 4000 })).toBe(10000);
    const sql = readFileSync("supabase/migrations/0075_domestic_ship_fee.sql", "utf8");
    expect(sql).toContain("then t.intl_shipping_fee + coalesce(t.domestic_ship_fee, 0) else 0 end");
  });
  it("상세 합계: 견적의 domestic_fee 를 더하고, 없으면 0", async () => {
    const { directDetailTotal, parseQuote } = await import("../../components/detail/total");
    const q0 = parseQuote({ intl_fee: 5000, customs_min: 150000 })!;
    expect(directDetailTotal(10000, "KRW", true, q0).total).toBe(15000);
    const q1 = parseQuote({ intl_fee: 5000, customs_min: 150000, domestic_fee: 4000 })!;
    const t1 = directDetailTotal(10000, "KRW", true, q1);
    expect(t1.domesticShipping).toBe(4000);
    expect(t1.total).toBe(19000);
  });
});
