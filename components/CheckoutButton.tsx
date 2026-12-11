"use client";
import { useState } from "react";
import { t, type Lang } from "@/lib/i18n";
import { createBrowserSupabase } from "@/lib/supabase/client";

type PickAddr = { id: string; label: string; name: string; postal: string; address: string; is_default: boolean };

// meetup=true: 만남 거래(여행 직거래) — 선결제 에스크로, 센터·국제배송 없음. variant link는 보조 경로용
// needAddress: 국경 간 택배 거래(0071) — 결제 전에 배송지를 고른다. 주소는 구매자 주소록(본인 행 RLS)에서 읽는다
export default function CheckoutButton({ listingId, lang = "ko", meetup = false, variant = "primary", needAddress = false }: {
  listingId: string; lang?: Lang; meetup?: boolean; variant?: "primary" | "link"; needAddress?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [addrs, setAddrs] = useState<PickAddr[] | null>(null); // null = 고르기 창 닫힘
  const [pick, setPick] = useState("");

  async function openPicker() {
    setBusy(true); setMsg("");
    const sb = createBrowserSupabase();
    const { data: { user } } = await sb.auth.getUser();
    const { data } = user ? await sb.from("addresses").select("id, label, name, postal, address, is_default").eq("user_id", user.id)
      .order("is_default", { ascending: false }).order("created_at") : { data: [] };
    const list = (data ?? []) as PickAddr[];
    setAddrs(list); setPick(list[0]?.id ?? ""); setBusy(false);
  }

  async function go(addressId?: string) {
    if (needAddress && !addressId) { await openPicker(); return; }
    setBusy(true); setMsg("");
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ listingId, meetup, addressId }),
      });
      const json = await res.json().catch(() => ({}));
      if (json.code === "pay.err.needAddress" || json.code === "pay.err.addressGone") { setBusy(false); await openPicker(); setMsg(json.error ?? ""); return; }
      // 503 = 결제 키 미투입 — 오류가 아니라 대기 상태
      if (res.status === 503) { setMsg(t(lang, "detail.checkoutPending")); setBusy(false); return; }
      if (!res.ok) throw new Error(json.error || t(lang, "detail.checkoutFail"));
      if (json.url) { window.location.href = json.url; return; }            // Stripe 결제창 → 성공 리다이렉트
      if (json.transactionId) { window.location.href = `/transactions/${json.transactionId}`; return; }
      setMsg(t(lang, "detail.checkoutPending")); setBusy(false);
    } catch (e) {
      // 결제창을 닫은 것(USER_CANCEL)은 오류가 아니다 — 버튼만 되살린다
      const code = (e as { code?: string })?.code;
      if (code !== "USER_CANCEL") setMsg(e instanceof Error ? e.message : t(lang, "detail.checkoutFail"));
      setBusy(false);
    }
  }

  const label = meetup ? t(lang, "detail.buyMeetup") : t(lang, "detail.buy");

  const picker = addrs && (
    <div role="dialog" aria-modal="true" aria-label={t(lang, "addrpick.title")} className="fixed inset-0 z-50 flex items-end justify-center bg-tomo-navy/40 md:items-center" onClick={() => setAddrs(null)}>
      <div className="w-full max-w-md rounded-t-card bg-white p-4 text-left shadow-soft md:rounded-card" onClick={(e) => e.stopPropagation()}>
        <p className="text-[15px] font-extrabold text-ink">{t(lang, "addrpick.title")}</p>
        <p className="mt-1 text-[12px] text-ink-soft">{t(lang, "addrpick.help")}</p>
        {addrs.length === 0 ? <p className="mt-3 text-[13px] text-ink-soft">{t(lang, "addrpick.empty")}</p> : (
          <ul className="mt-3 flex max-h-[45vh] flex-col gap-2 overflow-y-auto">
            {addrs.map((a) => (
              <li key={a.id}>
                <label className="flex cursor-pointer gap-2 rounded-card border border-tomo-navy/10 p-3 text-[13px]">
                  <input type="radio" name="addrpick" checked={pick === a.id} onChange={() => setPick(a.id)} className="mt-0.5" />
                  <span className="min-w-0"><span className="block font-bold text-ink">{a.label || a.name}</span>
                    <span className="block break-words text-ink-soft">〒{a.postal} {a.address}</span></span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <a href="/mypage/addresses" className="mt-3 inline-block text-[12px] font-bold text-tomo-navy underline underline-offset-2">{t(lang, "addrpick.add")}</a>
        {msg && <p className="mt-2 text-xs text-ink-soft">{msg}</p>}
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={() => setAddrs(null)} className="btn flex-1 bg-tomo-navy/5 py-3 text-sm text-ink">{t(lang, "addrpick.cancel")}</button>
          <button type="button" disabled={!pick || busy} onClick={() => go(pick)} className="btn flex-[2] bg-tomo-coral-deep py-3 text-sm text-white disabled:opacity-45">
            {busy ? t(lang, "detail.connecting") : t(lang, "addrpick.pay")}
          </button>
        </div>
      </div>
    </div>
  );

  if (variant === "link") {
    return (
      <span>
        <button type="button" onClick={() => go()} disabled={busy}
          className="press text-[12px] font-bold text-tomo-navy underline underline-offset-2 disabled:opacity-45">
          {busy ? t(lang, "detail.connecting") : label}
        </button>
        {msg && !addrs && <span className="ml-2 text-[11px] text-ink-soft">{msg}</span>}
        {picker}
      </span>
    );
  }

  return (
    <div className="flex-1">
      <button onClick={() => go()} disabled={busy}
        className="btn flex w-full items-center justify-center gap-1.5 bg-tomo-coral-deep py-3 text-sm text-white">
        {busy ? t(lang, "detail.connecting") : (
          <>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}
              strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden>
              <path d="M12 3.5l6.5 2.7v4.6c0 4.3-2.8 7.6-6.5 9.7-3.7-2.1-6.5-5.4-6.5-9.7V6.2z" /><path d="m9.3 11.6 1.9 1.9 3.5-3.5" />
            </svg>
            {label}
          </>
        )}
      </button>
      {msg && !addrs && <p className="mt-1 text-xs text-ink-soft">{msg}</p>}
      {picker}
    </div>
  );
}
