"use client";
import { useState } from "react";
import { t, type Lang } from "@/lib/i18n";

// 2차 결제(0070) — 서버(/api/order/settle)가 DB 청구 금액·결제 시점 환율로 결제창을 연다. 화면은 금액을 보내지 않는다
export default function SettlePayButton({ id, lang }: { id: string; lang: Lang }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function pay() {
    setBusy(true); setErr("");
    const r = await fetch("/api/order/settle", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ orderId: id }) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (r?.ok && typeof j.url === "string") { window.location.href = j.url; return; }
    setBusy(false); setErr(typeof j.error === "string" ? j.error : t(lang, "ts.err"));
  }
  return (
    <>
      <button type="button" onClick={pay} disabled={busy} className="btn mt-3 w-full bg-tomo-coral-deep py-3 text-sm text-white disabled:opacity-45" data-settle-pay>
        {busy ? t(lang, "ts.paying") : t(lang, "ts.pay")}
      </button>
      {err && <p role="alert" className="mt-1.5 text-[12px] text-tomo-rose">{err}</p>}
    </>
  );
}
