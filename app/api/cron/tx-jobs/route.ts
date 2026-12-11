import { createAdminSupabase } from "@/lib/supabase/admin";
import { processRefund } from "@/lib/refunds";
import { sendMail } from "@/lib/mail";
import { MAIL_KINDS, txMail } from "@/lib/ship-due";
import { SITE_URL } from "@/lib/site";
import type { Lang } from "@/lib/i18n";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 0073 거래 작업(pg_cron tomo_tx_jobs 5분, 헤더 x-cron-secret = Vault tomo_cron_secret).
// 1) 대기 중인 거래 환불(발송 기한 자동 취소 등 DB 가 만든 행)을 Stripe 로 실행. 실패는 refunds.failed → /admin/refunds 대기열.
//    2분 안에 만든 행은 건너뛴다(운영자 화면이 막 보내는 중일 수 있다). processRefund 는 Stripe 에 같은 refund_id 가 있으면 다시 보내지 않는다.
// 2) 판매자 메일(결제·마감 임박·자동 취소). RESEND_API_KEY 없으면 보내지 않고 표시도 안 한다(24시간 지난 알림은 메일 안 함).
export async function POST(req: Request) {
  const admin = createAdminSupabase();
  const secret = req.headers.get("x-cron-secret") ?? "";
  const { data: okSecret } = secret ? await admin.rpc("cron_secret_ok", { p_secret: secret }) : { data: false };
  if (okSecret !== true) return Response.json({ error: "unauthorized" }, { status: 401 });

  const refunds: Record<string, string> = {};
  const { data: rows } = await admin.from("refunds").select("id").eq("kind", "tx").eq("status", "pending")
    .lt("created_at", new Date(Date.now() - 2 * 60_000).toISOString()).order("created_at").limit(10);
  for (const r of rows ?? []) {
    try { refunds[r.id] = (await processRefund(admin, r.id)).status; } catch (e) { refunds[r.id] = `error ${e instanceof Error ? e.message : ""}`; }
  }

  const mail = { sent: 0, failed: 0, skipped: "" };
  if (process.env.RESEND_API_KEY) {
    const { data: ns } = await admin.from("notifications").select("id, user_id, kind, ref_id, data").is("mailed_at", null)
      .in("kind", [...MAIL_KINDS]).gt("created_at", new Date(Date.now() - 86_400_000).toISOString()).order("created_at").limit(20);
    for (const n of ns ?? []) {
      const [{ data: u }, { data: p }] = await Promise.all([
        admin.auth.admin.getUserById(n.user_id),
        admin.from("profiles").select("language").eq("id", n.user_id).maybeSingle(),
      ]);
      const to = u?.user?.email;
      const lang: Lang = p?.language === "ja" ? "ja" : "ko";
      const r = to ? await sendMail({ to, ...txMail(lang, n, SITE_URL) }) : { ok: false as const, error: "no email" };
      if (r.ok || !to) await admin.from("notifications").update({ mailed_at: new Date().toISOString() }).eq("id", n.id);
      if (r.ok) mail.sent++; else mail.failed++;
    }
  } else mail.skipped = "RESEND_API_KEY";
  return Response.json({ ok: true, refunds, mail });
}
