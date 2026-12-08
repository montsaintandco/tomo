"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createBrowserSupabase } from "@/lib/supabase/client";

// 일본 마켓 대행 기록(0069) — 재팬비즈(기본)·쇼핑월드 신청 번호를 저장해야 「구매 진행」으로 넘길 수 있다(DB proxy_agency_guard).
// 같은 값 다시 저장 = 성공(멱등). 다른 번호가 이미 있으면 DB가 거절한다.
const ACCOUNT = { japanbiz: "재팬비즈 yuwah@naver.com", shoppingworld: "쇼핑월드 yuwah@naver.com" } as const;

export default function AgencyRecordForm({ id, defaultItemJpy }: { id: string; defaultItemJpy?: number | null }) {
  const [agency, setAgency] = useState<keyof typeof ACCOUNT>("japanbiz");
  const [no, setNo] = useState("");
  const [item, setItem] = useState(defaultItemJpy ? String(defaultItemJpy) : "");
  const [ship, setShip] = useState("0");
  const [paid1, setPaid1] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  const pre = agency === "japanbiz" ? "JB" : "SW";
  const int = (v: string) => (v.trim() === "" ? null : Number(v));

  async function save() {
    const n = no.trim().toUpperCase();
    if (!new RegExp(`^${pre}[0-9]{3,12}$`).test(n) || !Number.isInteger(int(item))) { setError(`번호는 ${pre}+숫자, 상품가(엔)는 필수예요`); return; }
    setBusy(true); setError("");
    const { error: e } = await createBrowserSupabase().rpc("admin_record_agency_purchase", {
      p_id: id, p_agency: agency, p_account: ACCOUNT[agency], p_no: n, p_item_jpy: int(item), p_ship_jpy: int(ship) ?? 0, p_paid1_krw: int(paid1),
    });
    setBusy(false);
    if (e) { setError(e.message); return; }
    startTransition(() => router.refresh());
  }

  const off = busy || isPending;
  return (
    <div className="mb-2 flex flex-col gap-1.5 rounded-md bg-[var(--a-hover)] p-2" data-agency-form>
      <span className="text-[12px] font-semibold">대행 기록 (구매 진행 전 필수)</span>
      <div className="flex flex-wrap items-center gap-1.5">
        <select aria-label="대행사" value={agency} onChange={(e) => setAgency(e.target.value as keyof typeof ACCOUNT)} className="h-8 px-2 text-[12px]">
          <option value="japanbiz">재팬비즈(기본)</option>
          <option value="shoppingworld">쇼핑월드</option>
        </select>
        <input aria-label="대행사 번호" value={no} onChange={(e) => setNo(e.target.value)} maxLength={14} placeholder={`${pre}123456`} className="h-8 w-28 px-2 text-[12px]" />
        <input aria-label="상품가(엔)" value={item} onChange={(e) => setItem(e.target.value)} inputMode="numeric" placeholder="상품가 ¥" className="h-8 w-24 px-2 text-[12px]" />
        <input aria-label="판매자 송료(엔)" value={ship} onChange={(e) => setShip(e.target.value)} inputMode="numeric" placeholder="송료 ¥" className="h-8 w-20 px-2 text-[12px]" />
        <input aria-label="1차결제(원)" value={paid1} onChange={(e) => setPaid1(e.target.value)} inputMode="numeric" placeholder="1차결제 ₩(선택)" className="h-8 w-28 px-2 text-[12px]" />
        <button type="button" onClick={save} disabled={off} className="btn h-8 bg-tomo-navy px-3 text-[12px] text-white disabled:opacity-45">{off ? "저장 중…" : "기록 저장"}</button>
      </div>
      {error && <p role="alert" className="text-[11px] text-tomo-rose">{error}</p>}
    </div>
  );
}
