// 거래 메일(Resend HTTP API). 키가 없으면 보내지 않는다(skipped). 인증 메일 SMTP(Supabase Auth)와 한도가 따로다.
// 시험: MAIL_TEST_TO 가 있으면 모든 메일을 그 주소로만 보낸다(제목에 원래 받는 사람 표시).
export type MailResult = { ok: true; id?: string } | { ok: false; skipped?: string; error?: string };

export async function sendMail(m: { to: string; subject: string; text: string }, env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): Promise<MailResult> {
  const key = env.RESEND_API_KEY;
  if (!key) return { ok: false, skipped: "RESEND_API_KEY" };
  const test = env.MAIL_TEST_TO?.trim();
  const res = await f("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: env.MAIL_FROM || "TOMO <no-reply@airship.click>",
      to: [test || m.to],
      subject: test ? `[TEST → ${m.to}] ${m.subject}` : m.subject,
      text: m.text,
    }),
    signal: AbortSignal.timeout(8000),
  });
  const j = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
  return res.ok ? { ok: true, id: j.id } : { ok: false, error: `${res.status} ${j.message ?? ""}`.trim() };
}
