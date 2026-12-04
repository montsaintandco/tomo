"use client";
import { useState } from "react";
import { t, type Lang } from "@/lib/i18n";

export type OptionChoice = { id: string; name: string; translated?: string; price?: string; sold: boolean };

// 옵션 고르기(메루카리 Shops). 고른 옵션은 「tomo:option」 이벤트로 담기·바로 구매 버튼(CartButtons, 하단 고정 바)에 알린다.
// 이름은 원문을 크게, 번역은 작게 옆에 — 번역이 틀려도 원문으로 맞는 옵션을 고르게 한다
export default function OptionPicker({ lang, options }: { lang: Lang; options: OptionChoice[] }) {
  const [picked, setPicked] = useState("");
  const pick = (id: string) => { setPicked(id); window.dispatchEvent(new CustomEvent("tomo:option", { detail: id })); };
  return (
    <fieldset className="card p-3.5" data-option-picker>
      <legend className="sr-only">{t(lang, "detail.option.pick")}</legend>
      <p className="mb-2 text-[13px] font-extrabold text-ink">{t(lang, "detail.option.pick")}</p>
      <div role="radiogroup" aria-label={t(lang, "detail.option.pick")} className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={picked === o.id} disabled={o.sold} onClick={() => pick(o.id)}
            className={`press min-h-11 rounded-card border-[1.5px] px-3 py-1.5 text-left text-[13px] disabled:opacity-40 ${picked === o.id ? "border-tomo-coral-deep bg-tomo-coral-deep/5" : "border-tomo-navy/15 bg-white"}`}>
            <span lang="ja" className="font-bold text-ink">{o.name}</span>
            {o.translated && o.translated !== o.name && <span className="ml-1 text-[11px] text-ink-soft">({o.translated})</span>}
            {o.price && <span className="tnum ml-1.5 text-[12px] font-bold text-ink">{o.price}</span>}
            {o.sold && <span className="ml-1.5 text-[11px] font-bold text-tomo-rose">{t(lang, "detail.option.sold")}</span>}
          </button>
        ))}
      </div>
      {lang !== "ja" && <p className="mt-2 text-[11px] text-ink-soft">{t(lang, "detail.option.note")}</p>}
    </fieldset>
  );
}
