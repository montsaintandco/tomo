"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createBrowserSupabase } from "@/lib/supabase/client";
import { proxySettleFees, type SettleItem } from "@/lib/proxy-fees";

// 2차 청구(0070) — 무게(g)를 넣으면 lib/proxy-fees(에어쉽 숫자)로 대행료·송금료·국제배송비를 미리 채운다. 칸은 고칠 수 있다.
// 저장 = DB admin_bill_proxy_settlement(모든 상품이 일본 센터 도착일 때만). 고객에게 알림이 가고 주문 내역에 「2차 결제하기」가 뜬다.
// 결제 전에는 다시 저장해 금액을 고칠 수 있다(열린 결제창은 무효). 결제 뒤에는 DB 가 거절한다.
type Init = { weight: number | null; purchase: number | null; remit: number | null; ship: number | null; etc: number | null; note: string | null };

export default function SettleBillForm({ orderId, items, init, ready }: { orderId: string; items: SettleItem[]; init: Init; ready: boolean }) {
  const [g, setG] = useState(init.weight ? String(init.weight) : "");
  const fees = (w: string) => proxySettleFees(items, Number(w) || 0);
  const first = init.purchase != null ? init : null;
  const [purchase, setPurchase] = useState(String(first?.purchase ?? fees(g).purchase));
  const [remit, setRemit] = useState(String(first?.remit ?? fees(g).remit));
  const [ship, setShip] = useState(first?.ship != null ? String(first.ship) : "");
  const [etc, setEtc] = useState(String(first?.etc ?? 0));
  const [note, setNote] = useState(first?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  const int = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);
  const total = [purchase, remit, ship, etc].map(int).reduce((s, n) => s + (Number.isFinite(n) ? n : 0), 0);

  function onWeight(v: string) {
    setG(v);
    const f = fees(v);
    setPurchase(String(f.purchase)); setRemit(String(f.remit)); setShip(f.ship == null ? "" : String(f.ship));
  }
  async function save() {
    const vals = [g, purchase, remit, ship, etc].map(int);
    if (vals.some((n) => !Number.isFinite(n)) || vals[0] <= 0 || total <= 0) { setError("무게(g)와 금액(엔, 숫자)을 모두 넣어 주세요. 국제배송비가 비면 표 밖 무게라 직접 넣어야 해요"); return; }
    setBusy(true); setError("");
    const { error: e } = await createBrowserSupabase().rpc("admin_bill_proxy_settlement", {
      p_order_id: orderId, p_weight_g: vals[0], p_purchase_jpy: vals[1], p_remit_jpy: vals[2], p_ship_jpy: vals[3], p_etc_jpy: vals[4], p_note: note,
    });
    setBusy(false);
    if (e) { setError(e.message); return; }
    startTransition(() => router.refresh());
  }
  const off = busy || isPending || !ready;
  const box = "h-8 px-2 text-[12px] tnum";
  return (
    <div className="mb-3 flex flex-col gap-1.5 rounded-md bg-[var(--a-hover)] p-2" data-settle-form>
      <span className="text-[12px] font-semibold">2차 청구 (입고·무게 측정 뒤) — 고객가 엔</span>
      {!ready && <span className="a-muted text-[12px]">모든 상품이 「일본 센터 도착」이 되면 청구할 수 있어요.</span>}
      <div className="flex flex-wrap items-center gap-1.5">
        <label className="text-[12px]">무게 g <input aria-label="무게(g)" value={g} onChange={(e) => onWeight(e.target.value)} inputMode="numeric" className={`${box} w-20`} /></label>
        <label className="text-[12px]">대행료 <input aria-label="구매대행료(엔)" value={purchase} onChange={(e) => setPurchase(e.target.value)} inputMode="numeric" className={`${box} w-20`} /></label>
        <label className="text-[12px]">송금료 <input aria-label="송금 수수료(엔)" value={remit} onChange={(e) => setRemit(e.target.value)} inputMode="numeric" className={`${box} w-20`} /></label>
        <label className="text-[12px]">국제배송 <input aria-label="국제배송비(엔)" value={ship} onChange={(e) => setShip(e.target.value)} inputMode="numeric" className={`${box} w-20`} /></label>
        <label className="text-[12px]">기타 <input aria-label="기타(엔, 착불 송료 등)" value={etc} onChange={(e) => setEtc(e.target.value)} inputMode="numeric" className={`${box} w-16`} /></label>
      </div>
      <input aria-label="메모(고객에게 안 보임)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="메모(내부)" className="h-8 px-2 text-[12px]" />
      <div className="flex items-center gap-2">
        <span className="tnum text-[13px] font-semibold">합계 ¥{total.toLocaleString("ko-KR")}</span>
        <button type="button" onClick={save} disabled={off} className="btn h-8 bg-tomo-navy px-3 text-[12px] text-white disabled:opacity-45">{busy || isPending ? "저장 중…" : first ? "청구 금액 고치기" : "2차 청구 보내기"}</button>
      </div>
      {error && <p role="alert" className="text-[11px] text-tomo-rose">{error}</p>}
    </div>
  );
}
