import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { createServerSupabase } from "@/lib/supabase/server";
import { getViewerOrGuest } from "@/lib/listings";
import { loadItemResult } from "@/lib/market/item";
import { LIVE_SOURCES, SOURCE_CURRENCY, SOURCE_LABEL, type MarketItemDetail, type MarketSource } from "@/lib/market/types";
import { convertPrice } from "@/lib/currency";
import { GLOSSARY_VERSION } from "@/lib/goods-glossary";
import { translateProductTitle } from "@/lib/product-title";
import { translateTexts } from "@/lib/translate";
import { ruleFlags, unbuyableKind } from "@/lib/item-insight";
import { proxyDetailTotal } from "@/components/detail/total";
import { wishedKeys } from "@/components/search/wish-server";
import { allow, clientIp } from "@/lib/ratelimit";
import type { Lang } from "@/lib/i18n";

export const runtime = "nodejs";

function translateExternal(source: MarketSource, id: string, to: Lang, texts: string[]) {
  return unstable_cache(
    async () => {
      const from: Lang = to === "ko" ? "ja" : "ko";
      const [title, ...rest] = texts;
      const idx = rest.map((x, i) => (x.trim() ? i : -1)).filter((i) => i >= 0);
      const [trTitle, out] = await Promise.all([
        translateProductTitle(title, from, to),
        idx.length ? translateTexts(idx.map((i) => rest[i]), from, to) : Promise.resolve([] as string[]),
      ]);
      if (!out || trTitle == null) return null;
      const res = rest.slice();
      idx.forEach((i, k) => {
        res[i] = out[k];
      });
      return [trTitle, ...res];
    },
    ["ext-tr", "v4", GLOSSARY_VERSION, source, id, to],
    { revalidate: 3600 }
  )().catch(() => null);
}

export async function GET(req: Request) {
  if (!allow(`item:${clientIp(req)}`, 40)) {
    return NextResponse.json({ error: "too many requests" }, { status: 429 });
  }
  const { searchParams: p } = new URL(req.url);
  const sourceParam = (p.get("source") ?? "") as MarketSource;
  const id = (p.get("id") ?? "").trim();
  const lang: Lang = p.get("lang") === "ja" ? "ja" : "ko";

  if (!SOURCE_LABEL[sourceParam] || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return NextResponse.json({ error: "invalid source or id" }, { status: 400 });
  }

  const source = sourceParam;
  const viewOnly = source === "yahoo_auction";
  const supabase = await createServerSupabase();
  const viewer = await getViewerOrGuest(supabase);

  const buyerCurrency: "KRW" | "JPY" = viewer.guest
    ? lang === "ja"
      ? "JPY"
      : "KRW"
    : viewer.currency;

  const [{ item: live, gone }, { data: cached }, fxRes] = await Promise.all([
    !LIVE_SOURCES.includes(source) && !viewOnly
      ? Promise.resolve({ item: null, gone: true })
      : loadItemResult(source, id),
    supabase.from("external_items").select("*").eq("source", source).eq("source_id", id).maybeSingle(),
    viewer.currency === buyerCurrency && viewer.rate > 0
      ? Promise.resolve({ data: { rate: viewer.rate } })
      : supabase
          .from("exchange_rates")
          .select("rate")
          .eq("pair", buyerCurrency === "KRW" ? "JPY_KRW" : "KRW_JPY")
          .maybeSingle(),
  ]);

  if (!live && !cached) {
    return NextResponse.json(
      { error: gone ? "not found" : "unavailable" },
      { status: gone ? 404 : 503 }
    );
  }

  const rate =
    Number(fxRes?.data?.rate ?? 0) > 0
      ? Number(fxRes!.data!.rate)
      : buyerCurrency === "KRW"
        ? 9
        : 0.11;

  const item: MarketItemDetail = live ?? {
    source,
    sourceId: cached!.source_id,
    url: cached!.url,
    title: cached!.title_translated || cached!.title,
    price: cached!.price,
    currency: cached!.currency as "KRW" | "JPY",
    thumb: (cached!.images as string[])?.[0] ?? "",
    soldOut: cached!.status === "sold",
    auction: false,
    description: "",
    images: (cached!.images as string[]) ?? [],
    sellerName: cached!.seller_name ?? "",
    condition: "",
    extra: {},
  };

  const stale = !live && !!cached;
  const images = (item.images.length ? item.images : [item.thumb]).filter(Boolean).slice(0, 8);
  const foreign = item.currency !== buyerCurrency;
  const buyerPrice = foreign ? convertPrice(item.price, item.currency, rate) : item.price;
  const blocked = viewOnly ? "yahooAuction" : unbuyableKind(item);
  const options = !viewOnly && foreign && !item.soldOut && !blocked ? item.variants ?? [] : [];
  const totals = proxyDetailTotal(item, buyerCurrency, rate);
  const sourceLang: Lang = SOURCE_CURRENCY[source] === "JPY" ? "ja" : "ko";
  const needsTranslation = !!live && sourceLang !== lang;

  const [tr, wishedSet] = await Promise.all([
    needsTranslation
      ? translateExternal(source, id, lang, [
          item.title,
          item.description,
          item.condition,
          item.category ?? "",
          ...(item.tradeTags ?? []),
          ...Object.values(item.extra),
          ...options.map((o) => o.name),
        ])
      : Promise.resolve(null),
    viewer.id && !viewOnly
      ? wishedKeys(supabase, viewer.id, [{ source, sourceId: id }])
      : Promise.resolve(new Set<string>()),
  ]);

  const category = tr?.[3] || item.category || null;
  const tradeTags = item.tradeTags?.map((tag, i) => tr?.[4 + i] || tag) ?? [];
  const extraBase = 4 + (item.tradeTags?.length ?? 0);
  const extra = Object.entries(item.extra)
    .map(([k, v], i) => ({ key: k, value: tr?.[extraBase + i] || v }))
    .filter((e) => Boolean(e.value));
  const optBase = extraBase + Object.keys(item.extra).length;
  const variants = options.map((o, i) => ({
    id: o.id,
    name: o.name,
    translated: tr?.[optBase + i] || null,
    price: o.price,
    sold: o.sold || !(o.stock > 0),
  }));

  const shipExtra = extra.find((e) => /발송지|発送元/.test(e.key))?.value ?? null;
  const shipFrom = item.shipFrom || item.region || shipExtra;

  return NextResponse.json({
    item: {
      source,
      sourceId: id,
      url: item.url,
      title: tr?.[0] ?? item.title,
      titleOriginal: item.title,
      description: tr?.[1] || item.description || "",
      descriptionOriginal: item.description || "",
      condition: tr?.[2] || item.condition || "",
      conditionOriginal: item.condition || "",
      category,
      price: item.price,
      currency: item.currency,
      buyerCurrency,
      buyerPrice,
      rate,
      foreign,
      totals,
      images,
      soldOut: item.soldOut,
      auction: !!item.auction,
      shippingIncluded: item.shippingIncluded ?? null,
      sellerName: item.sellerName || "",
      sellerRating: item.sellerRating ?? null,
      sellerSales: item.sellerSales ?? null,
      sellerTemp: item.sellerTemp ?? null,
      shipFrom,
      tradeTags,
      extra,
      variants,
      blocked,
      viewOnly,
      stale,
      wished: wishedSet.size > 0,
      postedAt: item.postedAt ?? null,
      counts: item.counts ?? null,
      flags: foreign ? ruleFlags(item) : [],
    },
  });
}
