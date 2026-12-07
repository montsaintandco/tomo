import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { createServerSupabase } from "@/lib/supabase/server";
import { getViewerOrGuest } from "@/lib/listings";
import { GUEST_CART_COOKIE, guestLineId, parseGuestCart } from "@/lib/guest-cart";
import CartMergeRefresh from "@/components/CartMergeRefresh";
import { t } from "@/lib/i18n";
import CartList, { type CartRow } from "@/components/CartList";
import type { MarketSource } from "@/lib/market/types";
import type { Currency } from "@/lib/currency";
import { linePrice } from "@/lib/cart-line";

export const metadata: Metadata = { title: "장바구니", robots: { index: false } };

function isStale(status: string, fetchedAt: string): boolean {
  return status === "sold" || new Date(fetchedAt).getTime() < Date.now() - 24 * 3600 * 1000;
}

export default async function CartPage() {
  const supabase = await createServerSupabase();
  // 비로그인도 연다(2026-12-07): 줄은 쿠키 tomo_cart, 상품 값은 external_items(공개 읽기). 주문(/order)만 로그인
  const viewer = await getViewerOrGuest(supabase);
  const guest = !viewer.id;
  const lang = viewer.language;

  const COLS = "source, source_id, title, title_translated, price, currency, images, status, fetched_at, variants";
  type Line = { id: string; variant_id: string; variant_name: string | null; external_items: unknown };
  let data: Line[] | null;
  if (guest) {
    const lines = parseGuestCart((await cookies()).get(GUEST_CART_COOKIE)?.value);
    const { data: items } = lines.length
      ? await supabase.from("external_items").select(`id, ${COLS}`).in("id", lines.map(([i]) => i))
      : { data: [] as { id: string }[] };
    const byId = new Map((items ?? []).map((it) => [it.id, it]));
    // 옵션 이름은 담을 때 트리거가 채우는 값이라 쿠키에 없다 — variants 에서 찾는다
    const optName = (v: unknown, id: string) => (Array.isArray(v) ? (v as { id?: string; name?: string }[]).find((x) => x?.id === id)?.name : undefined) ?? null;
    data = lines.map(([i, v]) => ({ id: guestLineId(i, v), variant_id: v, variant_name: v ? optName((byId.get(i) as { variants?: unknown } | undefined)?.variants, v) : null, external_items: byId.get(i) ?? null }));
  } else {
    ({ data } = await supabase.from("cart_items")
      .select(`id, variant_id, variant_name, created_at, external_items(${COLS})`)
      .order("created_at", { ascending: false }));
  }
  const rows: CartRow[] = (data ?? []).flatMap((c) => {
    const it = c.external_items as unknown as { source: MarketSource; source_id: string; title: string; title_translated: string | null; price: number; currency: Currency; images: string[]; status: string; fetched_at: string; variants: unknown } | null;
    if (!it) return [];
    // 줄 = 장바구니 줄(0062). 옵션 줄은 그 옵션 가격, 옵션이 품절·없어졌거나 옵션을 안 고른 옵션 상품이면 「바뀜」으로 막는다
    const lp = linePrice(it.price, it.variants, c.variant_id);
    return [{ id: c.id, sourceId: it.source_id, title: it.title_translated || it.title, source: it.source, price: lp.price, currency: it.currency,
      image: it.images[0] ?? null, stale: isStale(it.status, it.fetched_at) || lp.blocked, option: c.variant_name || undefined }];
  });

  return (
    <main className="mx-auto max-w-md p-4 pb-64 standalone:pb-72 md:max-w-5xl md:px-6 md:pb-16 md:pt-8">
      {!guest && <CartMergeRefresh />}
      <h1 className="mb-3 text-[17px] font-extrabold text-ink md:text-xl">{t(lang, "cart.title")}</h1>
      {guest && <p className="mb-3 rounded-card bg-accent-tint px-4 py-3 text-[13px] font-bold leading-relaxed text-accent-ink" data-guest-cart>{t(lang, "cart.guestNote")}</p>}
      {rows.length === 0 ? (
        <div className="rounded-card bg-tomo-navy/5 p-8 text-center">
          <p className="text-sm font-bold text-ink-soft">{t(lang, "cart.empty")}</p>
          <Link href="/global" className="btn mt-4 inline-block bg-tomo-navy px-5 py-2.5 text-sm text-white">{t(lang, "cart.emptyCta")}</Link>
        </div>
      ) : (
        <CartList lang={lang} rows={rows} viewerCurrency={viewer.currency} rate={viewer.rate} guest={guest} />
      )}
    </main>
  );
}
