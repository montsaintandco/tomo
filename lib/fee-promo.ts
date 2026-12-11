import { unstable_cache } from "next/cache";
import { createAdminSupabase } from "./supabase/admin";
import { t, type Lang } from "./i18n";
import { directFeeText } from "./seo";

// 판매 수수료 0% 기간(0064 fee_promo 한 행, 0072 부터 실제 적용 — start_transaction 이 거래 생성 시각에 판정).
// 문구는 이 값에서만 만든다(날짜 하드코딩 금지). ends_at 은 「그 시각 전까지」라 화면 날짜는 끝 시각 1ms 전의 한국 날짜.
export type FeePromo = { endsAt: string } | null;

const load = unstable_cache(async (): Promise<{ enabled: boolean; starts_at: string | null; ends_at: string | null } | null> => {
  const { data, error } = await createAdminSupabase().from("fee_promo").select("enabled, starts_at, ends_at").maybeSingle();
  if (error) throw error;   // 실패는 캐시하지 않는다
  return data;
}, ["fee-promo-v1"], { revalidate: 300 });

/** 지금 0% 기간이면 끝 시각, 아니면 null. 읽기 실패도 null(문구만 빠지고 결제·정산은 DB 가 정한다) */
export async function getFeePromo(now = Date.now()): Promise<FeePromo> {
  const d = await load().catch(() => null);
  if (!d?.enabled || !d.starts_at || !d.ends_at) return null;
  if (now < Date.parse(d.starts_at) || now >= Date.parse(d.ends_at)) return null;
  return { endsAt: d.ends_at };
}

/** 마지막 날(한국 날짜) — 2027-03-10T15:00Z(=3/11 00:00 KST) → 3월 10일 */
export function promoLastDay(p: NonNullable<FeePromo>, lang: Lang, withYear = false): string {
  return new Date(Date.parse(p.endsAt) - 1).toLocaleDateString(lang === "ja" ? "ja-JP" : "ko-KR",
    { timeZone: "Asia/Seoul", ...(withYear ? { year: "numeric" } : {}), month: "long", day: "numeric" });
}

/** 판매 수수료 안내 문장(10% 규칙) + 기간 중이면 0% 문장 */
export function feeTextWithPromo(lang: Lang, p: FeePromo): string {
  const base = directFeeText(lang);
  return p ? `${t(lang, "fee.promoNote", { end: promoLastDay(p, lang, true) })} ${base}` : base;
}

/** FAQ 목록에서 직거래 수수료 답만 기간 문장으로 바꾼다(help·guide 화면, AI 상담) */
export function withFeePromo<T extends readonly (readonly [string, string])[]>(lang: Lang, faq: T, p: FeePromo): [string, string][] {
  const q = t(lang, "seo.fee.directQ");
  return faq.map(([k, v]) => [k, k === q ? feeTextWithPromo(lang, p) : v]);
}
