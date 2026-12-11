"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createBrowserSupabase } from "@/lib/supabase/client";

type Promo = { enabled: boolean; starts_at: string | null; ends_at: string | null };
// datetime-local 값(한국 시간) ↔ ISO. 운영자는 한국 시간으로 넣는다
const toLocal = (iso: string | null) => iso ? new Date(Date.parse(iso) + 9 * 3600_000).toISOString().slice(0, 16) : "";
const toIso = (local: string) => local ? new Date(`${local}:00+09:00`).toISOString() : null;

// 판매 수수료 0% 기간(0064 fee_promo). 0072 부터 실제 적용 — 켜져 있고 기간 안이면 그때 만든 거래의 platform_fee = 0(start_transaction·start_auction_transaction 의 platform_fee_for)
export default function FeePromoForm({ initial }: { initial: Promo | null }) {
  const [on, setOn] = useState(!!initial?.enabled);
  const [start, setStart] = useState(toLocal(initial?.starts_at ?? null));
  const [end, setEnd] = useState(toLocal(initial?.ends_at ?? null));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pending, go] = useTransition();
  const router = useRouter();

  async function save() {
    if (on && (!start || !end || toIso(end)! <= toIso(start)!)) return setErr("시작·끝을 넣어 주세요(끝이 시작보다 뒤)");
    if (!on && !confirm("끄면 지금부터 만드는 거래는 판매가의 10% 수수료예요. 판매 화면·안내 문구의 0%도 사라집니다. 끌까요?")) return;
    setBusy(true); setErr("");
    const { error } = await createBrowserSupabase().from("fee_promo")
      .update({ enabled: on, starts_at: toIso(start), ends_at: toIso(end), updated_at: new Date().toISOString() }).eq("id", true);
    setBusy(false);
    if (error) return setErr(error.message);
    go(() => router.refresh());
  }
  const field = "h-8 rounded border border-tomo-navy/15 px-2 text-[13px]";
  return (
    <div className="grid max-w-xl gap-2 p-3 text-[13px]">
      <p className="rounded-md bg-amber-50 p-2 font-bold text-amber-900">실제 적용 중 — 기간 안에 결제(거래 생성)된 거래는 수수료 0원, 끝난 뒤 거래는 10%. 이미 만든 거래의 수수료는 바뀌지 않습니다. 끝 시각은 「그 시각 전까지」입니다.</p>
      <label className="flex items-center gap-2"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> 판매 수수료 0% 적용(판매 화면 띠·안내 문구 함께)</label>
      <div className="flex flex-wrap items-center gap-2">
        <label>시작 <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} className={field} /></label>
        <label>끝 <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} className={field} /></label>
        <span className="a-faint">한국 시간</span>
      </div>
      <button type="button" disabled={busy || pending} onClick={save} className="btn h-8 w-fit bg-tomo-navy px-3 text-[12px] text-white">{busy || pending ? "저장 중…" : "저장"}</button>
      {err && <p role="alert" className="text-tomo-rose">{err}</p>}
    </div>
  );
}
