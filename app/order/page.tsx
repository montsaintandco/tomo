import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
import { getViewer } from "@/lib/listings";
import { t } from "@/lib/i18n";
import { proxyOrderTotal } from "@/lib/fees";
import OrderForm from "@/components/OrderForm";
import type { CartRow } from "@/components/CartList";
import type { MarketSource } from "@/lib/market/types";
import type { Currency } from "@/lib/currency";
import type { Addr } from "@/components/AddressBook";
import { linePrice } from "@/lib/cart-line";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; // items = 장바구니 줄 번호(cart_items.id, 0062)

export const metadata: Metadata = { title: "주문하기", robots: { index: false } };

// react-hooks/purity: Date.now()는 렌더 바디가 아닌 모듈 스코프 헬퍼로 (app/cart/page.tsx의 isStale과 동일 패턴)
function isFresh(status: string, fetchedAt: string): boolean {
  return status !== "sold" && new Date(fetchedAt).getTime() >= Date.now() - 24 * 3600 * 1000;
}

export default async function OrderPage(props: { searchParams: Promise<{ items?: string }> }) {
  const { items = "" } = await props.searchParams;
  const ids = items.split(",").filter(Boolean);
  const supabase = await createServerSupabase();
  const viewer = await getViewer(supabase);
  if (!viewer) redirect(`/login?next=${encodeURIComponent(`/order?items=${items}`)}`);
  if (ids.length === 0) redirect("/cart");
  const lang = viewer.language;

  const [{ data }, addrRes] = await Promise.all([
    supabase.from("cart_items").select("id, variant_id, variant_name, external_items(source, source_id, title, title_translated, price, currency, images, status, fetched_at, variants)").in("id", ids.filter((x) => UUID.test(x))),
    supabase.from("addresses").select("id, label, name, phone, postal, address, note, pccc, is_default")
      .eq("user_id", viewer.id).order("is_default", { ascending: false }).order("created_at", { ascending: true }),
  ]);
  // 주소록(0028)이 없으면 기존대로 profiles.ship_* 프리필. 있으면 기본 배송지(0028은 profiles.ship_* 공개 조회를 막는다)
  const addresses = addrRes.error ? null : ((addrRes.data ?? []) as Addr[]);
  const def = addresses?.[0];
  const prof = addresses ? null
    : (await supabase.from("profiles").select("ship_name, ship_phone, ship_postal, ship_address, ship_note").eq("id", viewer.id).single()).data;
  const rows: CartRow[] = (data ?? []).flatMap((c) => {
    const it = c.external_items as unknown as { source: MarketSource; source_id: string; title: string; title_translated: string | null; price: number; currency: Currency; images: string[]; status: string; fetched_at: string; variants: unknown } | null;
    if (!it || !isFresh(it.status, it.fetched_at)) return [];
    const lp = linePrice(it.price, it.variants, c.variant_id); // 옵션 줄은 그 옵션 가격. 못 사는 옵션 줄은 빼고 장바구니에서 「바뀜」으로 보인다
    if (lp.blocked) return [];
    return [{ id: c.id, sourceId: it.source_id, title: it.title_translated || it.title, source: it.source, price: lp.price, currency: it.currency, image: it.images[0] ?? null, stale: false, option: c.variant_name || undefined }];
  });
  if (rows.length === 0) redirect("/cart");
  const totals = proxyOrderTotal(rows, viewer.currency, viewer.rate);

  return (
    <main className="mx-auto max-w-md p-4 pb-64 standalone:pb-72 md:max-w-5xl md:px-6 md:pb-16 md:pt-8">
      <h1 className="mb-3 text-[17px] font-extrabold text-ink md:text-xl">{t(lang, "order.title")}</h1>
      <OrderForm lang={lang} rows={rows} totals={totals} rate={viewer.rate}
        addresses={addresses} needPccc={!!addresses && viewer.country === "KR"}
        initialShip={def
          ? { name: def.name, phone: def.phone, postal: def.postal, address: def.address, note: def.note }
          : { name: prof?.ship_name ?? "", phone: prof?.ship_phone ?? "", postal: prof?.ship_postal ?? "", address: prof?.ship_address ?? "", note: prof?.ship_note ?? "" }} />
    </main>
  );
}
