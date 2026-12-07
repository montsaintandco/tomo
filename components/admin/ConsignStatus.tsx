"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createBrowserSupabase } from "@/lib/supabase/client";

const NEXT: Record<string, { value: string; label: string }[]> = {
  requested: [{ value: "received", label: "센터 도착" }, { value: "cancelled", label: "취소" }],
  received: [{ value: "listed", label: "등록 완료" }, { value: "returned", label: "반송" }],
};

// 위탁 신청 상태·메모 — RLS(admin updates) + 열 권한(status·admin_note·updated_at). 변경은 활동 기록에 남는다(log_ops_write)
export default function ConsignStatus({ id, status, note }: { id: string; status: string; note: string }) {
  const [memo, setMemo] = useState(note);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();

  async function save(next?: string) {
    setBusy(true); setErr("");
    const { error } = await createBrowserSupabase().from("consign_requests")
      .update({ ...(next ? { status: next } : {}), admin_note: memo.trim() || null, updated_at: new Date().toISOString() }).eq("id", id);
    setBusy(false);
    if (error) return setErr(error.message);
    start(() => router.refresh());
  }
  const off = busy || pending;
  return (
    <div className="flex w-[220px] flex-col items-end gap-1.5">
      <input value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={1000} placeholder="메모(운영자만)"
        className="h-7 w-full rounded border border-[var(--a-border)] bg-white px-2 text-[12px]" />
      <div className="flex flex-wrap justify-end gap-1.5">
        <button type="button" disabled={off} onClick={() => save()} className="press rounded-full bg-tomo-navy/5 px-3 py-1 text-[12px] font-bold text-ink-soft">메모 저장</button>
        {(NEXT[status] ?? []).map((n) => (
          <button key={n.value} type="button" disabled={off} onClick={() => save(n.value)} className="press rounded-full bg-tomo-navy px-3 py-1 text-[12px] font-bold text-white">{n.label}</button>
        ))}
      </div>
      {err && <p className="text-[11px] text-tomo-rose">{err}</p>}
    </div>
  );
}
