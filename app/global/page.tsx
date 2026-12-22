import { createServerSupabase } from "@/lib/supabase/server";
import { pageMeta } from "@/lib/seo";
import { getRequestLang } from "@/lib/locale";
import { getViewerOrGuest, type ViewerOrGuest } from "@/lib/listings";
import { Suspense } from "react";
import ResultsSkeleton from "@/components/search/ResultsSkeleton";
import { wishedKeys } from "@/components/search/wish-server";
import { wishKey } from "@/components/search/wish";
import ExternalItemCard, { type ExternalCardItem } from "@/components/ExternalItemCard";
import { TomoSymbol } from "@/components/Brand";
import { searchMarkets } from "@/lib/market/search";
import { SEARCH_SOURCES, SOURCE_CURRENCY, type MarketSource, type SearchFilters } from "@/lib/market/types";
import { t, otherCountry, type Lang } from "@/lib/i18n";
import Link from "next/link";
import { redirect } from "next/navigation";
import { resolveSearchInput, extractUrl } from "@/lib/search-input";
import SourceLogo from "@/components/SourceLogo";
import { withTranslatedTitles } from "@/lib/market/translate-items";
import { titleForLang } from "@/lib/market/title";
import { logSearch } from "@/lib/search-log";
import { formatPrice } from "@/lib/currency";
import type { MercariMore } from "@/lib/market/search";
import ResultBar from "@/components/search/ResultBar";
import RecentSearches from "@/components/search/RecentSearches";
import MoreResults from "@/components/search/MoreResults";
import { parseCat, catScope, krCatIds, catCrumbs, catParam, name as catName } from "@/lib/categories";

export const dynamic = "force-dynamic"; // 외부 검색은 요청 시점 조회

// 해외직구 = 상대국 마켓만. 내 나라 마켓은 TOMO가 더해줄 게 없다(대행 불필요) — 한국 뷰어는 메루카리·야후 플리마, 일본 뷰어는 당근·중고나라
function sourcesFor(country: "KR" | "JP"): MarketSource[] {
  return SEARCH_SOURCES.filter((s) => SOURCE_CURRENCY[s] === (country === "KR" ? "JPY" : "KRW"));
}

export default async function GlobalPage(props: {
  searchParams: Promise<{ q?: string; source?: string; min?: string; max?: string; sort?: string; cond?: string; sold?: string; cat?: string }>;
}) {
  const searchParams = await props.searchParams;
  const supabase = await createServerSupabase();
  const viewer = await getViewerOrGuest(supabase);
  const lang: Lang = viewer.language;
  const q = searchParams.q?.trim() ?? "";
  // SAZO식: 상품 URL(공유 문구 안의 링크·https 없는 링크·메루카리 ID 포함)을 넣으면 검색 대신 바로 외부상품 상세로
  const target = resolveSearchInput(q);
  if (target) redirect(`/global/${target.source}/${target.id}`);
  const looksLikeUrl = !!extractUrl(q);
  const mySources = sourcesFor(viewer.country);
  const TABS: (MarketSource | "all")[] = ["all", ...mySources];
  const source = (mySources.includes(searchParams.source as MarketSource) ? searchParams.source : "all") as MarketSource | "all";
  const liveSource = source === "all" || SEARCH_SOURCES.includes(source as MarketSource);
  // 필터 (메루카리 참조: 가격·상태·정렬·판매완료). 가격은 뷰어 통화로 입력받아 소스 통화로 환산
  const num = (v?: string) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined; };
  const filters: SearchFilters = {
    min: num(searchParams.min), max: num(searchParams.max),
    sort: (["rec", "new", "price_asc", "price_desc"] as const).find((x) => x === searchParams.sort) ?? "rec",
    cond: searchParams.cond === "new" || searchParams.cond === "used" ? searchParams.cond : undefined,
    sold: searchParams.sold === "1",
  };
  const activeFilters = [filters.min, filters.max, filters.cond, filters.sold || undefined, filters.sort !== "rec" || undefined].filter(Boolean).length;
  const filterParams = new URLSearchParams();
  if (filters.min) filterParams.set("min", String(filters.min));
  if (filters.max) filterParams.set("max", String(filters.max));
  if (filters.sort !== "rec") filterParams.set("sort", filters.sort!);
  if (filters.cond) filterParams.set("cond", filters.cond);
  if (filters.sold) filterParams.set("sold", "1");
  // 카테고리(?cat=, lib/categories.ts) — 메루카리는 categoryId 로 거른다. 검색어 없이 카테고리만으로도 찾는다. 모든 링크·폼이 filterParams 로 이어 받는다
  const catRef = parseCat(searchParams.cat);
  const scope = catRef ? { ...catScope(catRef), ...krCatIds(catRef) } : undefined;
  const catKey = catRef ? (catRef.kind === "mercari" ? `m${catRef.root.id}` : catParam(catRef.major, catRef.sub)) : "";
  const catLabel = catRef ? catName(lang, catRef.kind === "mercari" ? catRef.root : catRef.sub ?? catRef.major) : "";
  if (catKey) filterParams.set("cat", catKey);

  const live = (!!q || !!scope) && liveSource && !looksLikeUrl;

  // 결과 줄(건수·정렬·필터 칩)에 쓸 지금 검색의 쿼리와 걸린 조건
  const searchParamsNow = new URLSearchParams(filterParams);
  if (q) searchParamsNow.set("q", q);
  if (source !== "all") searchParamsNow.set("source", source);
  const chips = [
    catRef ? { key: ["cat"], label: catLabel } : null,
    filters.min ? { key: ["min"], label: t(lang, "search.chipPriceMin", { v: formatPrice(filters.min, viewer.currency, lang) }) } : null,
    filters.max ? { key: ["max"], label: t(lang, "search.chipPriceMax", { v: formatPrice(filters.max, viewer.currency, lang) }) } : null,
    filters.cond ? { key: ["cond"], label: t(lang, filters.cond === "new" ? "filter.condNew" : "filter.condUsed") } : null,
    filters.sold ? { key: ["sold"], label: t(lang, "filter.sold") } : null,
  ].filter((c): c is { key: string[]; label: string } => !!c);

  // 검색어 지우기 — 소스·카테고리는 남긴다
  const clearParams = new URLSearchParams();
  if (source !== "all") clearParams.set("source", source);
  if (catKey) clearParams.set("cat", catKey);
  const clearHref = clearParams.toString() ? `/global?${clearParams.toString()}` : "/global";

  return (
    <main className="mx-auto max-w-md md:max-w-6xl md:px-6">
      <header className="sticky top-0 z-20 bg-white/95 px-4 pb-3 pt-3 backdrop-blur md:static md:bg-transparent md:px-0 md:pb-4 md:pt-8 md:backdrop-blur-0">
        <div className="mb-3 flex items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[17px] font-extrabold leading-tight text-ink md:text-xl">{t(lang, "global.title")}</h1>
            <p className="mt-0.5 text-[12px] text-ink-soft md:text-sm">
              {t(lang, "global.sub", { sources: t(lang, `sources.${otherCountry(viewer.country)}`) })}
            </p>
          </div>
          {viewer.guest && (
            <Link href="/login" className="btn shrink-0 bg-tomo-navy px-4 py-2 text-sm text-white">{t(lang, "nav.login")}</Link>
          )}
        </div>

        <form className="mb-3 md:max-w-xl" role="search">
          <label htmlFor="global-q" className="sr-only">{t(lang, "global.searchLabel")}</label>
          <div className="relative">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
              strokeLinecap="round" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint md:left-4 md:h-[18px] md:w-[18px]" aria-hidden>
              <circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" />
            </svg>
            {/* 16px 고정 — 14px 이하 입력은 iOS 사파리가 포커스 시 뷰포트를 확대한다 */}
            <input id="global-q" name="q" type="search" enterKeyHint="search" autoComplete="off" defaultValue={q}
              placeholder={t(lang, "global.placeholder")}
              className={`w-full rounded-full bg-tomo-ivory py-2.5 pl-10 text-base placeholder:text-ink-soft md:py-3.5 md:pl-12 ${q ? "pr-11" : "pr-4"}`} />
            {q && (
              <Link href={clearHref} aria-label={t(lang, "search.clear")}
                className="press absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-ink-soft hover:text-ink">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
                  strokeLinecap="round" className="h-4 w-4" aria-hidden>
                  <path d="m7 7 10 10M17 7 7 17" />
                </svg>
              </Link>
            )}
          </div>
          {source !== "all" && <input type="hidden" name="source" value={source} />}
          {Array.from(filterParams.entries()).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          <p className="mt-1.5 px-1 text-[11px] text-ink-soft">{viewer.country === "JP" ? t(lang, "global.urlHintDaangn") : t(lang, "global.urlHint", { sources: t(lang, `sources.${otherCountry(viewer.country)}`) })}</p>
        </form>

        <nav className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:mx-0 md:px-0" aria-label={t(lang, "global.searchLabel")}>
          {TABS.map((s) => {
            const params = new URLSearchParams(filterParams);
            if (s !== "all") params.set("source", s);
            if (q) params.set("q", q);
            const qs = params.toString();
            const live = s === "all" || SEARCH_SOURCES.includes(s as MarketSource);
            return (
              <Link key={s} href={qs ? `/global?${qs}` : "/global"} aria-current={source === s ? "page" : undefined}
                className={`press inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-3 text-[13px] font-bold transition-colors md:px-4 md:py-2 md:text-sm ${
                  source === s ? "bg-tomo-navy text-white shadow-soft" : "bg-white text-ink-soft hover:text-ink"}`}>
                {s !== "all" && live && <SourceLogo source={s as MarketSource} lang={lang} size={16} />}
                {s === "all" ? t(lang, "global.all") : t(lang, `source.${s}`)}
                {!live && <span className="ml-1 font-normal opacity-60">{t(lang, "global.comingSoon")}</span>}
              </Link>
            );
          })}
        </nav>

        {/* 필터 — 메루카리 참조(가격·상태·정렬·판매완료)를 4마켓 공통으로. 네이티브 details+select, JS 없음 */}
        {(q || scope) && liveSource && (
          <details className="group mt-2" open={activeFilters > 0}>
            <summary className="press inline-flex cursor-pointer list-none items-center gap-1.5 rounded-full border border-tomo-navy/15 bg-white px-3 py-1.5 text-[13px] font-bold text-ink [&::-webkit-details-marker]:hidden">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" className="h-4 w-4" aria-hidden><path d="M4 6h16M7 12h10M10 18h4" /></svg>
              {t(lang, "filter.title")}{activeFilters > 0 && <span className="rounded-full bg-tomo-coral-deep px-1.5 text-[11px] text-white">{activeFilters}</span>}
            </summary>
            <form className="reveal mt-2 flex flex-wrap items-end gap-x-3 gap-y-2 rounded-card border border-tomo-navy/10 bg-white p-3 text-[13px]">
              {q && <input type="hidden" name="q" value={q} />}
              {source !== "all" && <input type="hidden" name="source" value={source} />}
              {catKey && <input type="hidden" name="cat" value={catKey} />}
              <label className="flex flex-col gap-1 text-[11px] font-bold text-ink-soft">{t(lang, "filter.price")} ({viewer.currency === "KRW" ? "원" : "¥"})
                <span className="flex items-center gap-1">
                  <input name="min" type="number" inputMode="numeric" min={0} defaultValue={filters.min ?? ""} placeholder={t(lang, "filter.min")} className="w-24 rounded-[6px] border border-tomo-navy/15 px-2 py-1.5 text-base font-normal text-ink md:text-[13px]" />
                  <span aria-hidden>–</span>
                  <input name="max" type="number" inputMode="numeric" min={0} defaultValue={filters.max ?? ""} placeholder={t(lang, "filter.max")} className="w-24 rounded-[6px] border border-tomo-navy/15 px-2 py-1.5 text-base font-normal text-ink md:text-[13px]" />
                </span>
              </label>
              <label className="flex flex-col gap-1 text-[11px] font-bold text-ink-soft">{t(lang, "filter.cond")}
                <select name="cond" defaultValue={filters.cond ?? ""} className="rounded-[6px] border border-tomo-navy/15 bg-white px-2 py-1.5 text-base font-normal text-ink md:text-[13px]">
                  <option value="">{t(lang, "filter.condAll")}</option><option value="new">{t(lang, "filter.condNew")}</option><option value="used">{t(lang, "filter.condUsed")}</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px] font-bold text-ink-soft">{t(lang, "filter.sort")}
                <select name="sort" defaultValue={filters.sort} className="rounded-[6px] border border-tomo-navy/15 bg-white px-2 py-1.5 text-base font-normal text-ink md:text-[13px]">
                  <option value="rec">{t(lang, "filter.sortRec")}</option><option value="new">{t(lang, "filter.sortNew")}</option><option value="price_asc">{t(lang, "filter.sortAsc")}</option><option value="price_desc">{t(lang, "filter.sortDesc")}</option>
                </select>
              </label>
              <label className="flex items-center gap-1.5 py-1.5 text-[13px] text-ink"><input type="checkbox" name="sold" value="1" defaultChecked={filters.sold} className="h-4 w-4 accent-[#1d4ed8]" />{t(lang, "filter.sold")}</label>
              <button type="submit" className="btn bg-tomo-navy px-4 py-2 text-[13px] text-white">{t(lang, "filter.apply")}</button>
              {activeFilters > 0 && <Link href={`/global?q=${encodeURIComponent(q)}${source !== "all" ? `&source=${source}` : ""}${catKey ? `&cat=${catKey}` : ""}`} className="press py-2 text-[13px] text-ink-soft underline underline-offset-2">{t(lang, "filter.reset")}</Link>}
              <p className="basis-full text-[11px] text-ink-faint">{t(lang, "filter.note")}</p>
            </form>
          </details>
        )}
      </header>

      <div className="min-h-[70dvh] px-4 pb-6 pt-2 md:px-0 md:pb-16">
        <RecentSearches lang={lang} q={live ? q : ""} source={source !== "all" ? source : undefined} />
        {live && catRef && (
          <div className="mb-2">
            <nav aria-label={t(lang, "cats.where")} className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-ink-soft md:text-[13px]">
              {catCrumbs(lang, catRef, t(lang, "cats.all")).map((c, i) => (
                <span key={i} className="inline-flex items-center gap-1.5">
                  {i > 0 && <span aria-hidden>›</span>}
                  {c.href ? <Link href={c.href} className="press py-1 underline-offset-2 hover:underline">{c.label}</Link> : <span className="font-bold text-ink" aria-current="page">{c.label}</span>}
                </span>
              ))}
            </nav>
            <p className="mt-0.5 text-[11px] text-ink-faint">
              {mySources.includes("mercari") && (source === "all" || source === "mercari")
                ? t(lang, "search.catByMercari")
                : t(lang, "search.catByKeyword", { term: q || (mySources.includes("mercari") ? scope!.ja : scope!.ko) })}
            </p>
          </div>
        )}
        <Suspense key={`${searchParamsNow.toString()}|${looksLikeUrl}`} fallback={<ResultsSkeleton />}>
          <Results q={q} source={source} mySources={mySources} filters={filters} scope={scope} live={live} looksLikeUrl={looksLikeUrl}
            catLabel={catLabel} viewer={viewer} params={searchParamsNow} chips={chips} />
        </Suspense>
      </div>
    </main>
  );
}

// 검색 결과(느린 부분: 외부 마켓 라이브 조회·번역·찜 여부). 페이지가 Suspense key=지금 쿼리로 감싸
// 검색어·탭·필터·칩을 바꿀 때마다 스켈레톤이 보인다(같은 경로의 쿼리만 바뀌면 loading.tsx 는 다시 안 뜬다)
async function Results({ q, source, mySources, filters, scope, live, looksLikeUrl, catLabel, viewer, params, chips }: {
  q: string; source: MarketSource | "all"; mySources: MarketSource[]; filters: SearchFilters;
  scope: Parameters<typeof searchMarkets>[5]; live: boolean; looksLikeUrl: boolean; catLabel: string;
  viewer: ViewerOrGuest; params: URLSearchParams; chips: { key: string[]; label: string }[];
}) {
  const supabase = await createServerSupabase();
  const lang: Lang = viewer.language;
  let items: ExternalCardItem[] = [];
  let excluded: ExternalCardItem[] = [];
  let usedQueries: string[] = [];
  let widenedFrom: string | undefined;
  let mercariMore: MercariMore | undefined;
  let failed: MarketSource[] = [];
  let wished = new Set<string>();

  if (live) {
    // 실시간 검색 — 소스별 언어로 번역해 조회. 살 수 없는 출품은 excluded 로 빠진다
    const r = await searchMarkets(q, source === "all" ? mySources : source, filters, viewer.currency, viewer.rate, scope);
    // 상대국 소스 제목은 뷰어 언어로(한 요청). 검색 로그는 같은 시간에 적는다(최대 400ms, 실패해도 무시)
    // 찜 여부는 카드 전체를 한 번에(비로그인은 조회 안 함)
    const [translated, , w] = await Promise.all([
      withTranslatedTitles([...r.items, ...r.excluded], lang),
      q ? logSearch(q, lang, source, r.items.length) : undefined, // 카테고리만 본 것은 인기 검색어에 넣지 않는다
      wishedKeys(supabase, viewer.id, [...r.items, ...r.excluded]),
    ]);
    wished = w;
    items = translated.slice(0, r.items.length) as ExternalCardItem[];
    excluded = translated.slice(r.items.length) as ExternalCardItem[];
    usedQueries = q ? Array.from(new Set(Object.values(r.queries).filter((s): s is string => !!s && s !== q))) : [];
    widenedFrom = r.widenedFrom;
    mercariMore = r.mercariMore;
    failed = r.failed ?? [];
  } else if (!looksLikeUrl) {
    // 검색어 없거나 한국 소스: 캐시된 상품 (어드민 수동 등록 포함). 미지원 URL은 빈 상태로 안내
    // 번역 제목은 화면 언어와 같을 때만(lib/market/title). title_translated_lang 열(0036)이 아직 없으면 그 열 없이 다시 읽는다
    type Row = { source: string; source_id: string; title: string; title_translated: string | null; title_translated_lang?: string | null; price: number; currency: string; images: string[] };
    const read = (cols: string) => {
      const c = supabase.from("external_items").select(cols)
        .eq("status", "active").not("images", "eq", "{}").order("fetched_at", { ascending: false }).limit(60); // 이미지 없는 행(테스트·파싱 실패)은 첫 화면에서 제외
      return source !== "all" ? c.eq("source", source) : c.in("source", mySources);
    };
    const base = "source, source_id, title, title_translated, price, currency, images";
    let res = await read(`${base}, title_translated_lang`);
    if (res.error) res = await read(base);
    const cached = ((res.data ?? []) as unknown as Row[]).map((r) => ({
      source: r.source as MarketSource, sourceId: r.source_id, url: "", soldOut: false,
      ...titleForLang(r.title, r.title_translated, r.title_translated_lang, lang), price: r.price,
      currency: r.currency as "KRW" | "JPY", thumb: r.images[0] ?? "",
    }));
    const [tr, w] = await Promise.all([withTranslatedTitles(cached, lang), wishedKeys(supabase, viewer.id, cached)]);
    items = tr as ExternalCardItem[]; // 화면 언어 번역이 없는 상대국 제목은 지금 번역
    wished = w;
  }
  const wish = (it: ExternalCardItem) => ({ wished: wished.has(wishKey(it.source, it.sourceId)), guest: !!viewer.guest });

  return (
    <>
        {live && (
          <ResultBar lang={lang} currency={viewer.currency} params={params} count={items.length} more={!!mercariMore}
            sort={filters.sort ?? "rec"} chips={chips} translated={usedQueries} widenedFrom={widenedFrom} />
        )}

        {failed.length > 0 && (
          <p role="status" data-market-failed className="mb-4 rounded-card bg-tomo-ivory px-4 py-3 text-[13px] text-ink">
            {t(lang, "search.sourceFailed", { s: failed.map((s) => t(lang, `source.${s}`)).join("·") })}
          </p>
        )}

        {items.length > 0 ? (
          <div className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 md:grid-cols-4 md:gap-x-5 md:gap-y-7 lg:grid-cols-5">
            {items.map((it) => (
              <ExternalItemCard key={`${it.source}-${it.sourceId}`} item={it} wish={wish(it)}
                rate={viewer.rate} viewerCurrency={viewer.currency} lang={lang} />
            ))}
          </div>
        ) : excluded.length > 0 || (failed.length > 0 && (source !== "all" || failed.length === mySources.length)) ? null : (
          <div className="mt-12 flex flex-col items-center px-6 text-center">
            <TomoSymbol />
            <p className="mt-3 text-sm text-ink-soft">
              {looksLikeUrl ? t(lang, "global.urlFail") : q || catLabel ? t(lang, "empty.search", { q: q || catLabel }) : t(lang, "global.emptyIdle")}
            </p>
            <p className="mt-1 text-xs text-ink-soft">
              {looksLikeUrl ? t(lang, "global.urlHint") : q || catLabel ? t(lang, "global.emptySearchSub") : t(lang, "global.emptyIdleSub")}
            </p>
          </div>
        )}

        {live && mercariMore && (
          <MoreResults lang={lang} guest={!!viewer.guest} rate={viewer.rate} viewerCurrency={viewer.currency} more={mercariMore}
            seen={[...items, ...excluded].filter((i) => i.source === "mercari").map((i) => i.sourceId)} />
        )}

        {/* 살 수 없는 출품(専用·取り置き·예약중 등)은 목록에서 빼고, 원하면 펼쳐 본다 — 필터가 잘못 지웠을 때 되살리는 길 */}
        {excluded.length > 0 && (
          <details className="group mt-8 border-t border-tomo-navy/10 pt-4">
            <summary className="press flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-2 text-[12px] text-ink-soft md:text-[13px] [&::-webkit-details-marker]:hidden">
              <span>{t(lang, "search.excluded", { n: excluded.length })}</span>
              <span className="font-bold text-ink underline underline-offset-2 group-open:hidden">{t(lang, "search.excludedShow")}</span>
              <span className="hidden font-bold text-ink underline underline-offset-2 group-open:inline">{t(lang, "search.excludedHide")}</span>
            </summary>
            <h2 className="sr-only">{t(lang, "search.excludedTitle")}</h2>
            <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-5 opacity-70 sm:grid-cols-3 md:grid-cols-4 md:gap-x-5 md:gap-y-7 lg:grid-cols-5">
              {excluded.map((it) => (
                <ExternalItemCard key={`${it.source}-${it.sourceId}`} item={it} wish={wish(it)} rate={viewer.rate} viewerCurrency={viewer.currency} lang={lang} />
              ))}
            </div>
          </details>
        )}
    </>
  );
}

export async function generateMetadata() {
  return pageMeta("/global", "global", await getRequestLang());
}
