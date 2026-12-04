"use client";
import { useState } from "react";
import { t, type Lang } from "@/lib/i18n";
import { proxyOrderTotal, type ProxyOrderTotal } from "@/lib/fees";
import type { RecheckChange } from "@/lib/price-check";
import PriceChangedDialog from "@/components/pay/PriceChangedDialog";
import OrderSummary from "@/components/OrderSummary";
import type { CartRow } from "@/components/CartList";
import { formatPrice, convertPrice } from "@/lib/currency";
import Link from "next/link";
import PolicyNote from "@/components/PolicyNote";
import type { Addr } from "@/components/AddressBook";
import OptionTag from "@/components/OptionTag";

type Ship = { name: string; phone: string; postal: string; address: string; note: string };
const METHODS_KRW = ["card", "kakao_pay", "naver_pay"] as const;
const METHODS_JPY = ["card"] as const;

// react-hooks/static-components: OrderForm 내부가 아닌 모듈 스코프에 정의, ship/onChange는 props로 전달
function Field({ k, label, value, onChange, type = "text", required = true }: {
  k: keyof Ship; label: string; value: string; onChange: (e: React.ChangeEvent<HTMLInputElement>) => void; type?: string; required?: boolean;
}) {
  return (
    <label className="block text-[12px] font-bold text-ink">{label}
      <input type={type} value={value} onChange={onChange} required={required} autoComplete={k === "name" ? "name" : k === "phone" ? "tel" : k === "postal" ? "postal-code" : "street-address"}
        className="mt-1 w-full rounded-full bg-white px-4 py-2.5 text-base font-normal shadow-soft placeholder:text-ink-soft" />
    </label>
  );
}

// addresses: null = 주소록(0028) 없음 → 기존 프로필 프리필만. needPccc: 주소록이 있고 한국 수취 주문일 때만 통관부호 필수
// 결제 직전 재확인: 화면 가격(seen)을 같이 보낸다. 서버가 409(pay.err.changed)면 확인 창을 띄우고,
// 동의하면 바뀜 가격을 화면에 반영해 다시 보낸다(합계는 서버와 같은 proxyOrderTotal).
export default function OrderForm({ lang, rows: initialRows, totals: initialTotals, rate, initialShip, addresses = null, needPccc = false }: {
  lang: Lang; rows: CartRow[]; totals: ProxyOrderTotal; rate: number; initialShip: Ship; addresses?: Addr[] | null; needPccc?: boolean;
}) {
  const [rows, setRows] = useState<CartRow[]>(initialRows);
  const [changes, setChanges] = useState<RecheckChange[] | null>(null);
  const totals = proxyOrderTotal(rows, initialTotals.currency, rate);
  const applied = (list: CartRow[], cs: RecheckChange[]) => list.map((r) => {
    const c = cs.find((x) => x.id === r.id && (x.kind === "up" || x.kind === "down"));
    return c ? { ...r, price: c.to } : r;
  });
  const first = addresses?.find((a) => a.is_default) ?? addresses?.[0];
  const [ship, setShip] = useState<Ship>(initialShip);
  const [addressId, setAddressId] = useState<string | null>(first?.id ?? null);
  const [pccc, setPccc] = useState(first?.pccc ?? "");
  const [method, setMethod] = useState<string>("card");
  const [open, setOpen] = useState(() => initialRows.some((r) => !!r.option)); // 옵션 줄이 있으면 펼쳐서 고른 옵션을 결제 전에 보인다
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [consent, setConsent] = useState(false);
  const methods = totals.currency === "KRW" ? METHODS_KRW : METHODS_JPY;
  const set = (k: keyof Ship) => (e: React.ChangeEvent<HTMLInputElement>) => setShip((s) => ({ ...s, [k]: e.target.value }));
  const pick = (a: Addr | null) => {
    setAddressId(a?.id ?? null);
    setShip(a ? { name: a.name, phone: a.phone, postal: a.postal, address: a.address, note: a.note } : { name: "", phone: "", postal: "", address: "", note: "" });
    setPccc(a?.pccc ?? "");
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    await send(rows);
  }

  async function send(list: CartRow[]) {
    if (!consent) { setError(t(lang, "order.consentNeeded")); return; }
    const code = pccc.trim().toUpperCase();
    if (needPccc && !/^P[0-9]{12}$/.test(code)) { setError(t(lang, code ? "addr.pcccInvalid" : "addr.pcccRequired")); return; }
    setBusy(true); setMsg(""); setError("");
    const seen = Object.fromEntries(list.map((r) => [r.id, r.price]));
    const res = await fetch("/api/order", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemIds: list.map((r) => r.id), seen, method, ship: needPccc ? { ...ship, pccc: code } : ship, addressId }) });
    const json = await res.json().catch(() => ({}));
    if (res.status === 409 && json.code === "pay.err.changed" && Array.isArray(json.changes)) { setChanges(json.changes); setBusy(false); return; }
    if (res.status === 503) { setMsg(json.error || t(lang, "order.pending")); setBusy(false); return; }
    if (res.status === 401) { setError(t(lang, "order.fail")); setBusy(false); return; }
    if (!res.ok) { setError(json.error || t(lang, "order.fail")); setBusy(false); return; }
    // 주문은 이미 생성됨 — 결제창을 닫으면 주문 페이지에서 다시 결제할 수 있다
    window.location.href = json.url ?? `/order/${json.orderId}`;
  }

  return (
    <form id="order-form" onSubmit={submit} className="md:grid md:grid-cols-[1fr_320px] md:items-start md:gap-6">
      <div className="flex flex-col gap-4">
        {/* 주문 상품 (접이식) */}
        <section className="card p-4">
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex min-h-11 w-full items-center justify-between text-[15px] font-extrabold text-ink">
            {t(lang, "order.items", { n: rows.length })}
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={`h-4 w-4 transition ${open ? "rotate-180" : ""}`} aria-hidden><path d="m6 9 6 6 6-6" /></svg>
          </button>
          {open && (
            <ul className="mt-2 flex flex-col gap-2">
              {rows.map((r) => (
                <li key={r.id} className="flex items-center gap-3 text-[13px]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {r.image && <img src={r.image} alt="" className="h-10 w-10 rounded-thumb object-cover" />}
                  <span className="min-w-0 flex-1"><span className="line-clamp-1 text-ink">{r.title}</span>{r.option && <OptionTag lang={lang} name={r.option} />}</span>
                  <span className="tnum font-bold text-ink">{formatPrice(r.currency === totals.currency ? r.price : convertPrice(r.price, r.currency, rate), totals.currency, lang)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card flex flex-col gap-3 p-4">
          <h2 className="text-[15px] font-extrabold text-ink">{t(lang, "order.address")}</h2>
          {addresses && addresses.length > 0 && (
            <div role="radiogroup" aria-label={t(lang, "addr.saved")} className="flex flex-wrap gap-1.5">
              {addresses.map((a) => (
                <button key={a.id} type="button" role="radio" aria-checked={addressId === a.id} onClick={() => pick(a)}
                  className={`press rounded-full px-3 py-2 text-[12px] font-bold ${addressId === a.id ? "bg-tomo-navy text-white" : "bg-tomo-navy/5 text-ink"}`}>
                  {a.label || a.name}
                </button>
              ))}
              <button type="button" role="radio" aria-checked={addressId === null} onClick={() => pick(null)}
                className={`press rounded-full px-3 py-2 text-[12px] font-bold ${addressId === null ? "bg-tomo-navy text-white" : "bg-tomo-navy/5 text-ink"}`}>
                {t(lang, "addr.new")}
              </button>
            </div>
          )}
          <Field k="name" label={t(lang, "order.name")} value={ship.name} onChange={set("name")} />
          <Field k="phone" label={t(lang, "order.phone")} type="tel" value={ship.phone} onChange={set("phone")} />
          <Field k="postal" label={t(lang, "order.postal")} value={ship.postal} onChange={set("postal")} />
          <Field k="address" label={t(lang, "order.addressLine")} value={ship.address} onChange={set("address")} />
          <Field k="note" label={t(lang, "order.shipNote")} required={false} value={ship.note} onChange={set("note")} />
          {needPccc && (
            <label className="block text-[12px] font-bold text-ink">{t(lang, "addr.pccc")}
              <input value={pccc} onChange={(e) => setPccc(e.target.value)} required pattern="[Pp][0-9]{12}" maxLength={13} autoComplete="off"
                className="mt-1 w-full rounded-full bg-white px-4 py-2.5 text-base font-normal shadow-soft placeholder:text-ink-soft" />
              <span className="mt-1 block text-[11px] font-normal text-ink-soft">{t(lang, "addr.pcccHint")}</span>
            </label>
          )}
        </section>

        <section className="rounded-card bg-tomo-navy/5 p-4 text-[12px] text-ink-soft">
          <p className="font-bold text-ink">{t(lang, "order.shipInfo")}</p>
          <p className="mt-1">{t(lang, "order.shipEta")}</p>
          <p className="mt-3 font-bold text-ink">{t(lang, "order.customs")}</p>
          <p className="mt-1">{t(lang, "ext.customsNote")}</p>
        </section>

        <fieldset className="card p-4">
          <legend className="sr-only">{t(lang, "order.payMethod")}</legend>
          <h2 className="text-[15px] font-extrabold text-ink">{t(lang, "order.payMethod")}</h2>
          <p className="mt-1 text-[12px] text-ink-soft">{t(lang, "order.payHint")}</p>
          <div className={`mt-3 grid gap-2 ${methods.length === 1 ? "grid-cols-1" : "grid-cols-3"}`}>
            {methods.map((m) => (
              <label key={m} className={`flex min-h-14 cursor-pointer items-center justify-center rounded-card border-[1.5px] text-[13px] font-bold ${
                method === m ? "border-tomo-coral-deep bg-tomo-coral-deep/5 text-tomo-coral-deep" : "border-tomo-navy/15 text-ink"}`}>
                <input type="radio" name="method" value={m} checked={method === m} onChange={() => setMethod(m)} className="sr-only" />
                {t(lang, `pay.${m}`)}
              </label>
            ))}
          </div>
        </fieldset>

        {msg && <p className="text-center text-xs text-ink-soft">{msg}</p>}
        {error && <p role="alert" className="text-center text-xs text-tomo-rose">{error}</p>}
        <PolicyNote lang={lang} kind="proxy" />
        <p className="text-[11px] text-ink-soft">{t(lang, "order.agree")}</p>
        {/* 필수 동의 — 심사 항목: 결제 전 약관·개인정보·환불정책 동의 */}
        <label className="flex items-start gap-2 rounded-card border border-tomo-navy/10 p-3 text-[12px] leading-relaxed text-ink">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} required className="mt-0.5 h-4 w-4 shrink-0 accent-accent" />
          <span>{t(lang, "order.consent")} <Link href="/terms" className="underline" target="_blank">{t(lang, "footer.terms")}</Link> · <Link href="/privacy" className="underline" target="_blank">{t(lang, "footer.privacy")}</Link> · <Link href="/refund" className="underline" target="_blank">{t(lang, "footer.refund")}</Link></span>
        </label>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-tomo-navy/5 bg-white p-3 standalone:bottom-16 md:static md:border-0 md:bg-transparent md:p-0 md:sticky md:top-24">
        <OrderSummary lang={lang} totals={totals} cta={{ label: busy ? t(lang, "order.paying") : t(lang, "order.checkout"), busy, onClick: () => (document.getElementById("order-form") as HTMLFormElement)?.requestSubmit() }} />
      </div>
      {changes && (
        <PriceChangedDialog lang={lang} changes={changes} newTotal={proxyOrderTotal(applied(rows, changes), initialTotals.currency, rate)}
          onClose={() => setChanges(null)}
          onAgree={() => { const next = applied(rows, changes); setRows(next); setChanges(null); void send(next); }} />
      )}
    </form>
  );
}
