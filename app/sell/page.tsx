import Link from "next/link";
import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
import { getViewerOrGuest } from "@/lib/listings";
import { parseMarketUrl } from "@/lib/market/url";
import { loadItem } from "@/lib/market/item";
import { SOURCE_CURRENCY } from "@/lib/market/types";
import { t, type Lang } from "@/lib/i18n";
import SellForm, { type SellPrefill } from "@/components/SellForm";
import ConsignForm from "@/components/ConsignForm";

export const metadata = { title: "판매하기 · 出品する", robots: { index: false } };

// 판매 수수료 0% 기간(0064 fee_promo). 표시 전용 — 켜져 있고 기간 안일 때만 띠를 보인다. 실제 수수료 계산은 바뀌지 않는다
async function feePromoEnd(supabase: Awaited<ReturnType<typeof createServerSupabase>>, lang: Lang): Promise<string | null> {
  const { data } = await supabase.from("fee_promo").select("enabled, starts_at, ends_at").maybeSingle();
  const now = Date.now();
  if (!data?.enabled || !data.starts_at || !data.ends_at || now < Date.parse(data.starts_at) || now >= Date.parse(data.ends_at)) return null;
  return new Date(data.ends_at).toLocaleDateString(lang === "ja" ? "ja-JP" : "ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric" });
}

// ?hint= : 홈 "상대국이 찾는 것" 칩에서 제목 프리필
// ?from= : 크로스리스팅 — 메루카리·야후 플리마·당근·중고나라 내 상품 링크를 파서로 읽어 폼을 채운다 (공급 확보의 핵심)
// ?mode=consign : 위탁 판매 신청(한국 센터로 택배만 보내면 센터가 등록). 한국 화폐(원) 화면에서만
// 비로그인도 연다(2026-12-07) — 등록·신청 버튼에서 로그인. 로그인했지만 프로필이 없으면 온보딩으로
export default async function SellPage(props: { searchParams: Promise<{ hint?: string; from?: string; mode?: string }> }) {
  const { hint, from, mode } = await props.searchParams;
  const supabase = await createServerSupabase();
  const viewer = await getViewerOrGuest(supabase);
  const lang = viewer.language;
  const guest = viewer.guest === true;
  if (guest) {
    const { data: { user } } = await supabase.auth.getUser();
    if (user) redirect("/onboarding");
  }
  const canConsign = viewer.currency === "KRW";
  const consign = canConsign && mode === "consign";
  const promoEnd = await feePromoEnd(supabase, lang);

  const tab = (on: boolean) => `btn flex-1 py-2.5 text-[13px] ${on ? "bg-tomo-navy text-white shadow-soft" : "bg-white text-ink-soft shadow-soft"}`;
  const top = (
    <>
      {promoEnd && <p className="mb-3 rounded-card bg-tomo-coral-deep/10 p-3 text-[13px] font-bold text-tomo-coral-deep">{t(lang, "sell.promo", { end: promoEnd })}</p>}
      {canConsign && (
        <nav className="mb-4 flex gap-2" aria-label={t(lang, "sell.title")}>
          <Link href="/sell" aria-current={!consign ? "page" : undefined} className={tab(!consign)}>{t(lang, "sell.modeSelf")}</Link>
          <Link href="/sell?mode=consign" aria-current={consign ? "page" : undefined} className={tab(consign)}>{t(lang, "sell.modeConsign")}</Link>
        </nav>
      )}
    </>
  );
  if (consign) return <ConsignForm lang={lang} guest={guest} top={top} />;

  let prefill: SellPrefill | undefined;
  let importMsg: string | undefined;
  if (from) {
    const target = parseMarketUrl(from.trim());
    const item = target ? await loadItem(target.source, target.id) : null;
    if (item) {
      const sameCurrency = SOURCE_CURRENCY[target!.source] === viewer.currency;
      prefill = {
        title: item.title.slice(0, 80),
        description: (item.description || item.title).slice(0, 2000),
        price: sameCurrency && item.price > 0 ? Math.round(item.price) : undefined,
      };
      importMsg = sameCurrency ? t(lang, "sell.importedNoPhoto") : `${t(lang, "sell.importedNoPhoto")} · ${t(lang, "sell.importCurrency")}`;
    } else {
      importMsg = t(lang, "sell.importFail");
    }
  }
  return <SellForm lang={lang} hint={hint?.slice(0, 80) ?? ""} prefill={prefill} importMsg={importMsg} currency={viewer.currency} guest={guest} top={top} />;
}
