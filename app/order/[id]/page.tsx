import { orderLabel } from "@/lib/order-code";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
import { getViewer } from "@/lib/listings";
import { t, type I18nKey } from "@/lib/i18n";
import type { Currency } from "@/lib/currency";
import type { MarketSource } from "@/lib/market/types";
import OrderSummary from "@/components/OrderSummary";
import OrderActions from "@/components/OrderActions";
import PayNotice from "@/components/PayNotice";
import { Suspense } from "react";
import { rows as safeRows } from "@/lib/safe";
import { formatPrice } from "@/lib/currency";
import OptionTag from "@/components/OptionTag";
import SettlePayButton from "@/components/SettlePayButton";
import { settleKrw } from "@/lib/proxy-fees";

// 개인 화면 — 색인 안 함. 없는 id 는 proxy.ts 가 스트리밍 전에 404 로 돌린다
export const metadata = { robots: { index: false, follow: false } };

export default async function OrderReceiptPage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const supabase = await createServerSupabase();
  const viewer = await getViewer(supabase);
  if (!viewer) redirect(`/login?next=/order/${id}`);
  const lang = viewer.language;

  const [{ data: o }, { data: reqs }, refundRes, { data: fx }] = await Promise.all([
    supabase.from("proxy_orders").select("*").eq("id", id).maybeSingle(),
    supabase.from("proxy_requests").select("id, status, variant_name, external_items(source, title, title_translated, images)").eq("order_id", id),
    supabase.from("refunds").select("id, amount, currency, status, created_at").eq("proxy_order_id", id).neq("status", "void").order("created_at"),   // 0025 전이면 빈 목록
    supabase.from("exchange_rates").select("rate").eq("pair", "JPY_KRW").maybeSingle(),   // 2차 결제 원화 안내(결제 때 다시 계산)
  ]);
  const refunds = safeRows(refundRes) as { id: string; amount: number; currency: Currency; status: string; created_at: string }[];
  if (!o) notFound();
  const statusKey = `order.status.${o.status}` as I18nKey;

  return (
    <main className="mx-auto max-w-md p-4 pb-8 standalone:pb-24 md:max-w-2xl md:px-6 md:pb-16 md:pt-8">
      <Suspense fallback={null}><PayNotice lang={lang} /></Suspense>
      <h1 className="mb-1 text-[17px] font-extrabold text-ink md:text-xl">{t(lang, "order.receipt")}</h1>
      {/* 주문 번호 = 어드민 주문 목록과 같은 T 번호(0042, 없으면 앞 8자리) — 고객 문의 때 같은 번호로 찾는다 */}
      <p className="mb-1 text-[12px] text-ink-soft">{t(lang, "pay.orderNo")} <span className="tnum font-bold text-ink">{orderLabel(o.code, o.id)}</span></p>
      <p className={`mb-4 text-[13px] font-bold ${o.status === "paid" ? "text-tomo-navy" : "text-tomo-coral-deep"}`}>{t(lang, statusKey)}</p>

      <div className="mb-4"><OrderSummary lang={lang} totals={{ subtotal: o.subtotal, intlShipping: o.intl_shipping, customs: o.service_fee, total: o.total, currency: o.currency as Currency, later: o.fee_model === "v2" }} /></div>

      {o.fee_model === "v2" && o.status === "paid" && <SettleBox lang={lang} o={o} rate={Number(fx?.rate) || 0} />}

      <section className="card mb-4 p-4 text-[13px]">
        <h2 className="mb-1 font-extrabold text-ink">{t(lang, "order.address")}</h2>
        <p className="text-ink">{o.ship_name} · <span className="tnum">{o.ship_phone}</span></p>
        <p className="text-ink-soft">(<span className="tnum">{o.ship_postal}</span>) {o.ship_address}</p>
        {o.ship_note && <p className="mt-1 text-ink-soft">{o.ship_note}</p>}
      </section>

      <section className="mb-4">
        <h2 className="mb-2 text-[15px] font-extrabold text-ink">{t(lang, "order.itemsTitle")}</h2>
        <ul className="flex flex-col gap-2">
          {(reqs ?? []).map((r) => {
            const it = r.external_items as unknown as { source: MarketSource; title: string; title_translated: string | null; images: string[] } | null;
            return (
              <li key={r.id}>
                <Link href={`/proxy/${r.id}`} className="card flex items-center gap-3 p-3">
                  {it?.images?.[0] && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={it.images[0]} alt="" className="h-11 w-11 rounded-thumb object-cover" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-1 text-[13px] text-ink">{it?.title_translated || it?.title}</p>
                    {r.variant_name && <OptionTag lang={lang} name={r.variant_name} />}
                    <p className="text-[12px] text-ink-soft">{it ? t(lang, `source.${it.source}`) : ""} · {t(lang, `pstatus.${r.status}` as I18nKey)}</p>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>

      {refunds.length > 0 && (
        <section className="card mb-4 p-4 text-[13px]">
          <h2 className="mb-1 font-extrabold text-ink">{t(lang, "refund.history")}</h2>
          {refunds.map((f) => (
            <div key={f.id} className="mt-1 flex justify-between gap-3 first:mt-0">
              <span className="text-ink-soft">{t(lang, f.status === "done" ? "refund.status.done" : "refund.status.pending")}</span>
              <span className="tnum text-ink">{formatPrice(f.amount, f.currency, lang)}</span>
            </div>
          ))}
        </section>
      )}

      {o.status === "pending_payment" && <OrderActions id={o.id} lang={lang} />}
    </main>
  );
}

// 2차 결제(0070): 일본 센터 입고·무게 측정 뒤 어드민이 청구한 금액(엔). 원화는 지금 환율 안내, 결제 때 서버가 다시 계산
type SettleRow = { id: string; settle_status: string; settle_weight_g: number | null; settle_purchase_jpy: number | null; settle_remit_jpy: number | null;
  settle_ship_jpy: number | null; settle_etc_jpy: number | null; settle_total_jpy: number | null; settle_paid_krw: number | null };
function SettleBox({ lang, o, rate }: { lang: "ko" | "ja"; o: SettleRow; rate: number }) {
  const y = (n: number | null) => formatPrice(n ?? 0, "JPY", lang);
  const row = (k: string, v: string) => (
    <div className="flex justify-between gap-3"><span className="text-ink-soft">{k}</span><span className="tnum text-ink">{v}</span></div>
  );
  return (
    <section className="card mb-4 flex flex-col gap-1.5 p-4 text-[13px]" data-settle={o.settle_status}>
      <h2 className="mb-1 text-[15px] font-extrabold text-ink">{t(lang, "ts.box")}</h2>
      {o.settle_status === "none" && <p className="text-ink-soft">{t(lang, "ts.boxWaiting")}</p>}
      {o.settle_status !== "none" && <>
        {row(t(lang, "ts.purchase"), y(o.settle_purchase_jpy))}
        {row(t(lang, "ts.remit"), y(o.settle_remit_jpy))}
        {row(t(lang, "ts.ship", { w: ((o.settle_weight_g ?? 0) / 1000).toFixed(2).replace(/\.?0+$/, "") }), y(o.settle_ship_jpy))}
        {(o.settle_etc_jpy ?? 0) > 0 && row(t(lang, "ts.etc"), y(o.settle_etc_jpy))}
        <div className="mt-1 flex items-baseline justify-between gap-3 border-t border-tomo-navy/10 pt-2">
          <span className="font-bold text-ink">{t(lang, "ts.total")}</span>
          <span className="tnum text-[17px] font-extrabold text-tomo-navy">{y(o.settle_total_jpy)}</span>
        </div>
      </>}
      {o.settle_status === "billed" && <>
        {rate > 0 && <p className="text-right text-[11px] text-ink-soft">{t(lang, "ts.krw", { krw: formatPrice(settleKrw(o.settle_total_jpy ?? 0, rate), "KRW", lang) })}</p>}
        <SettlePayButton id={o.id} lang={lang} />
      </>}
      {o.settle_status === "paid" && <p className="font-bold text-tomo-navy">{t(lang, "ts.paid", { krw: formatPrice(o.settle_paid_krw ?? 0, "KRW", lang) })}</p>}
    </section>
  );
}
