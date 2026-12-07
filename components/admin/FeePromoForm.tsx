"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createBrowserSupabase } from "@/lib/supabase/client";

type Promo = { enabled: boolean; starts_at: string | null; ends_at: string | null };
// datetime-local 값(한국 시간) ↔ ISO. 운영자는 한국 시간으로 넣는다
const toLocal = (iso: string | null) => iso ? new Date(Date.parse(iso) + 9 * 3600_000).toISOString().slice(0, 16) : "";
const toIso = (local: string) => local ? new Date(`${local}:00+09:00`).toISOString() : null;

// 판매 수수료 0% 기간(0064 fee_promo). 표시 전용 — 켜면 판매 화면에 띠만 나온다. 실제 수수료(10%)는 그대로라 켜지 않는다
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
    if (on && !confirm("실제 정산은 아직 판매가의 10%예요. 화면에만 0%가 보입니다. 그래도 켤까요?")) return;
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
      <p className="rounded-md bg-amber-50 p-2 font-bold text-amber-900">실제 정산은 아직 10% — 계산 경로(start_transaction·정산)를 바꾼 뒤 켤 것. 지금 켜면 화면만 0%로 보입니다.</p>
      <label className="flex items-center gap-2"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> 판매 화면에 「수수료 0%」 띠 표시</label>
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
