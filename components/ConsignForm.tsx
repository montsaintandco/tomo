"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createBrowserSupabase } from "@/lib/supabase/client";
import { t, type I18nKey, type Lang } from "@/lib/i18n";
import { centerShipLines } from "@/lib/inspection";
import { CONSIGN_DRAFT_KEY, readDraft, saveDraft, clearDraft } from "@/lib/sell-draft";

type Mine = { code: string; status: string; item_desc: string; created_at: string };
type Addr = { recipient: string; postal: string | null; address: string; phone: string | null };
const INPUT = "mt-1 w-full rounded-full bg-white px-4 py-3 text-base font-normal shadow-soft placeholder:text-ink-soft";
const LABEL = "text-[13px] font-bold text-ink";

// 위탁 판매 신청(0064 consign_requests). 수수료·정산 규칙은 여기서 정하지 않는다 — 접수 뒤 운영자가 연락.
// 비로그인은 입력을 저장하고 로그인으로(돌아오면 /sell?mode=consign 에서 불러온다). 신청 뒤 한국 센터 주소 + 받는 사람 「(CS…)」 안내
export default function ConsignForm({ lang, guest, top }: { lang: Lang; guest: boolean; top?: React.ReactNode }) {
  const [v, setV] = useState({ contact: "", item: "", qty: "1", price: "", shipDate: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ code: string; addr: Addr | null } | null>(null);
  const [mine, setMine] = useState<Mine[]>([]);
  const router = useRouter();
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });

  useEffect(() => {
    const d = readDraft<typeof v>(CONSIGN_DRAFT_KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 입력 보존은 localStorage 라 브라우저에서만 읽힌다
    if (d) setV({ contact: d.contact ?? "", item: d.item ?? "", qty: d.qty ?? "1", price: d.price ?? "", shipDate: d.shipDate ?? "" });
    if (guest) return;
    createBrowserSupabase().from("consign_requests").select("code, status, item_desc, created_at")
      .order("created_at", { ascending: false }).limit(10).then(({ data }) => setMine((data ?? []) as Mine[]), () => {});
  }, [guest, done]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (guest) { saveDraft(CONSIGN_DRAFT_KEY, v); router.push("/login?next=" + encodeURIComponent("/sell?mode=consign")); return; }
    setBusy(true);
    try {
      const res = await fetch("/api/consign", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contact: v.contact, itemDesc: v.item, qty: Number(v.qty), expectedPrice: v.price ? Number(v.price) : null, shipDate: v.shipDate || null }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 401) { saveDraft(CONSIGN_DRAFT_KEY, v); router.push("/login?next=" + encodeURIComponent("/sell?mode=consign")); return; }
      if (!res.ok || typeof j.code !== "string") throw new Error(res.status === 429 ? "consign.errRate" : "consign.err");
      clearDraft(CONSIGN_DRAFT_KEY);
      const { data: addr } = await createBrowserSupabase().from("center_addresses").select("recipient, postal, address, phone").eq("center", "SEOUL").maybeSingle();
      setDone({ code: j.code, addr: (addr as Addr | null) ?? null });
      setV({ contact: v.contact, item: "", qty: "1", price: "", shipDate: "" });
    } catch (err) {
      setError(t(lang, (err instanceof Error && err.message.startsWith("consign.") ? err.message : "consign.err") as I18nKey));
    } finally { setBusy(false); }
  }

  const lines = done?.addr ? centerShipLines(done.addr, done.code, { center: "SEOUL" }) : null;
  return (
    <main className="mx-auto max-w-md p-4 pb-8 standalone:pb-24 md:max-w-2xl md:px-6 md:pb-16 md:pt-8">
      <h1 className="text-[17px] font-extrabold leading-tight text-ink md:text-xl">{t(lang, "sell.title")}</h1>
      <p className="mb-4 mt-0.5 text-[12px] text-ink-soft">{t(lang, "sell.sub")}</p>
      {top}
      <section className="mb-4 rounded-card bg-tomo-navy/5 p-3.5 text-[13px] leading-relaxed text-ink">
        <h2 className="font-bold">{t(lang, "consign.title")}</h2>
        <p className="mt-1">{t(lang, "consign.intro")}</p>
        <p className="mt-1 text-[12px] text-ink-soft">{t(lang, "consign.introNext")}</p>
      </section>
      {done && (
        <section role="status" className="card mb-4 p-4 text-[13px]">
          <p className="font-bold text-tomo-navy">{t(lang, "consign.done", { code: done.code })}</p>
          {lines?.address ? (
            <>
              <p className="mt-2 font-bold text-ink">{t(lang, "consign.sendTo")}</p>
              <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                <dt className="font-bold">{t(lang, "ship.recipient")}</dt><dd className="select-all break-all">{lines.recipient}</dd>
                {lines.postal && <><dt className="font-bold">{t(lang, "ship.postal")}</dt><dd className="select-all">{lines.postal}</dd></>}
                <dt className="font-bold">{t(lang, "ship.address")}</dt><dd className="select-all break-all">{lines.address}</dd>
                {lines.phone && <><dt className="font-bold">{t(lang, "ship.phone")}</dt><dd className="select-all">{lines.phone}</dd></>}
              </dl>
              <p className="mt-2 rounded-card bg-amber-50 p-2.5 text-[12px] font-bold text-amber-900">{t(lang, "consign.codeNote", { name: lines.recipient })}</p>
            </>
          ) : <p className="mt-2 text-tomo-rose">{t(lang, "ship.noAddr")}</p>}
        </section>
      )}
      <form onSubmit={submit} className="flex flex-col gap-4">
        <label className={LABEL}>{t(lang, "consign.contact")}
          <input required minLength={3} maxLength={100} value={v.contact} onChange={set("contact")} className={INPUT} autoComplete="tel" />
        </label>
        <label className={LABEL}>{t(lang, "consign.item")}
          <textarea required minLength={2} maxLength={1000} rows={4} value={v.item} onChange={set("item")} placeholder={t(lang, "consign.itemPh")}
            className="mt-1 w-full rounded-card bg-white px-4 py-3 text-base font-normal shadow-soft placeholder:text-ink-soft" />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className={LABEL}>{t(lang, "consign.qty")}
            <input type="number" inputMode="numeric" min={1} max={999} required value={v.qty} onChange={set("qty")} className={INPUT} />
          </label>
          <label className={LABEL}>{t(lang, "consign.shipDate")}
            <input type="date" value={v.shipDate} onChange={set("shipDate")} className={INPUT} />
          </label>
        </div>
        <label className={LABEL}>{t(lang, "consign.price")}
          <span className="relative block">
            <input type="number" inputMode="numeric" min={0} max={100000000} value={v.price} onChange={set("price")} className={`${INPUT} pr-10`} />
            <span className="pointer-events-none absolute right-4 top-1/2 mt-0.5 -translate-y-1/2 text-[13px] text-ink-soft">{lang === "ja" ? "₩" : "원"}</span>
          </span>
        </label>
        <button disabled={busy} className="btn bg-tomo-coral-deep py-3 text-sm text-white">
          {busy ? t(lang, "consign.submitting") : t(lang, guest ? "consign.loginToSubmit" : "consign.submit")}
        </button>
        {error && <p role="alert" className="text-sm text-tomo-rose">{error}</p>}
      </form>
      {mine.length > 0 && (
        <section className="mt-6">
          <h2 className="text-[14px] font-bold text-ink">{t(lang, "consign.mine")}</h2>
          <ul className="mt-2 flex flex-col gap-2 text-[13px]">
            {mine.map((m) => (
              <li key={m.code} className="card flex items-start gap-3 p-3">
                <span className="tnum font-bold text-ink">{m.code}</span>
                <span className="min-w-0 flex-1 truncate text-ink-soft">{m.item_desc}</span>
                <span className="shrink-0 font-bold text-tomo-navy">{t(lang, `consign.st.${m.status}` as I18nKey)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
