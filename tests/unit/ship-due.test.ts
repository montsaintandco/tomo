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
