"use client";
import { useRef } from "react";
import { t, type Lang } from "@/lib/i18n";
import { formatPrice } from "@/lib/currency";
import { PURCHASE_FEE_JPY, REMIT_FEE_LOW_JPY, REMIT_FEE_HIGH_JPY, JP_REMIT_CUTOFF_JPY, jpAirFeeJpy } from "@/lib/proxy-fees";

// 결제 비용 안내 — 합계 아래 ? 버튼 → 네이티브 <dialog>. 사줘의 비용 안내 모달과 같은 4항목
// later = 2단계 주문(0070, 한국 고객의 일본 마켓 주문): 1차 상품가, 2차 입고 뒤 수수료·국제배송비. 숫자는 lib/proxy-fees(고객가만)
export default function CostInfo({ lang, later }: { lang: Lang; later?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const y = (n: number) => formatPrice(n, "JPY", lang);
  const vars = {
    fee: y(PURCHASE_FEE_JPY), low: y(REMIT_FEE_LOW_JPY), high: y(REMIT_FEE_HIGH_JPY), cut: y(JP_REMIT_CUTOFF_JPY),
    ex: ([500, 1000, 2000] as const).map((g) => `${g / 1000}kg ${y(jpAirFeeJpy(g) ?? 0)}`).join(" · "),
  };
  const s = later
    ? { h1: "ts.costTitle", b1: "ts.cost1Body", h: "ts.box", items: ["ts.costI1", "ts.costI2", "ts.costI3", "ts.costI4"], h2: "ts.cost2", b2: "ts.cost2Body" } as const
    : { h1: "order.cost1", b1: "order.cost1Body", h: "order.costItems", items: ["order.costI1", "order.costI2", "order.costI3", "order.costI4"], h2: "order.cost2", b2: "order.cost2Body" } as const;
  return (
    <>
      <button type="button" onClick={() => ref.current?.showModal()} aria-label={t(lang, "order.costTitle")}
        className="press ml-1 inline-flex h-5 w-5 items-center justify-center rounded-full border border-ink-soft/50 text-[11px] font-bold text-ink-soft align-middle">?</button>
      <dialog ref={ref} aria-labelledby="cost-title"
        className="sheet m-0 mt-auto w-full max-w-md rounded-t-card bg-white p-0 shadow-lift backdrop:bg-tomo-navy/40 md:m-auto md:rounded-card">
        <div className="flex flex-col gap-4 p-5 text-left">
          <div className="flex items-center justify-between">
            <h2 id="cost-title" className="text-[17px] font-extrabold text-ink">{t(lang, "order.costTitle")}</h2>
            <button type="button" onClick={() => ref.current?.close()} aria-label={t(lang, "ext.cancel")} className="press flex h-9 w-9 items-center justify-center rounded-full text-ink-soft">✕</button>
          </div>
          <section>
            <h3 className="text-[15px] font-bold text-ink">{t(lang, s.h1)}</h3>
            <p className="mt-1 text-[13px] leading-relaxed text-ink-soft">{t(lang, s.b1)}</p>
          </section>
          <section>
            <h3 className="text-[15px] font-bold text-ink">{t(lang, s.h)}</h3>
            <ul className="mt-1 list-disc pl-5 text-[13px] leading-relaxed text-ink-soft">
              {s.items.map((k) => <li key={k}>{t(lang, k, vars)}</li>)}
            </ul>
          </section>
          <section>
            <h3 className="text-[15px] font-bold text-ink">{t(lang, s.h2)}</h3>
            <p className="mt-1 text-[13px] leading-relaxed text-ink-soft">{t(lang, s.b2)}</p>
          </section>
        </div>
      </dialog>
    </>
  );
}
