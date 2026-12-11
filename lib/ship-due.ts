// 0073 발송 마감(한국 센터 거래) 표시와 거래 메일 본문 — 화면·메일·시험이 같은 함수를 쓴다.
import { t, type Lang } from "./i18n";
import { notifText } from "./notifications";

/** 2026-12-15T00:00+09 마감 → 「12/14 23:59」(KST). 마감 시각은 다음 날 00:00 이므로 1초 빼서 보인다 */
export function shipDueLabel(iso: string): string {
  const d = new Date(new Date(iso).getTime() - 1000);
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const g = (k: string) => p.find((x) => x.type === k)?.value ?? "";
  return `${Number(g("month"))}/${Number(g("day"))} ${g("hour")}:${g("minute")}`;
}

/** 메일로도 보내는 알림 종류(판매자 결제·마감 임박·자동 취소). DB 인덱스 notifications_mail_queue 와 같은 목록 */
export const MAIL_KINDS = ["tx_paid", "tx_ship_due_soon", "tx_ship_cancelled"] as const;

export function txMail(lang: Lang, n: { kind: string; ref_id: string | null; data: Record<string, unknown> | null }, siteUrl: string) {
  const d = n.data ?? {};
  const title = typeof d.title === "string" ? d.title : "";
  const due = typeof d.due_at === "string" ? shipDueLabel(d.due_at) : "";
  const line = notifText(lang, n);
  const body = [
    line,
    title && `${t(lang, "mail.item")}: ${title}`,
    due && `${t(lang, "tx.shipDue", { due })}`,
    n.ref_id ? `${siteUrl}/transactions/${n.ref_id}` : siteUrl,
    "",
    t(lang, "mail.footer"),
  ].filter((x): x is string => typeof x === "string" && x !== "").join("\n");
  return { subject: `[TOMO] ${line.split(/[.。]/)[0]}`, text: body };
}
