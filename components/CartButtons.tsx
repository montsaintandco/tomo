"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { t, type Lang } from "@/lib/i18n";

type Item = { source: string; sourceId: string; title: string; price: number; currency: "KRW" | "JPY"; url: string; images: string[]; sellerName: string };

// SAZO식 2버튼: 장바구니(아웃라인) + 바로 구매(코랄). 둘 다 /api/cart로 담고, 바로 구매는 주문서로 이동
// needsOption: 옵션 상품(메루카리 Shops) — 본문 OptionPicker 가 「tomo:option」 이벤트로 알린 옵션을 고르기 전엔 두 버튼을 막는다
export default function CartButtons({ lang = "ko", needsOption = false, ...item }: Item & { lang?: Lang; needsOption?: boolean }) {
  const [state, setState] = useState<"idle" | "adding" | "added">("idle");
  const [error, setError] = useState("");
  const [variantId, setVariantId] = useState("");
  const router = useRouter();
  const guestRef = useRef(false);
  useEffect(() => {
    if (!needsOption) return;
    const on = (e: Event) => { setVariantId(String((e as CustomEvent).detail ?? "")); setState("idle"); setError(""); };
    window.addEventListener("tomo:option", on);
    return () => window.removeEventListener("tomo:option", on);
  }, [needsOption]);
  const locked = needsOption && !variantId;

  async function add(): Promise<string | null> {
    setError("");
    const res = await fetch("/api/cart", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(needsOption ? { ...item, variantId } : item) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) { setError(json.error || t(lang, "cart.addFail")); return null; }
    window.dispatchEvent(new CustomEvent("tomo:cart", { detail: json.count })); // GNB 배지 즉시 갱신
    guestRef.current = json.guest === true; // 비로그인 담기(쿠키) — 바로 구매는 주문서 대신 로그인으로
    return (json.lineId ?? json.itemId) as string; // 줄 번호(0062) — 주문서가 줄 단위로 받는다
  }

  async function onAdd() { setState("adding"); const id = await add(); setState(id ? "added" : "idle"); }
  async function onBuy() {
    setState("adding");
    const id = await add();
    if (!id) return setState("idle");
    // 비로그인: 담은 뒤 로그인 → /cart 에서 서버 장바구니로 합쳐진 뒤 주문(줄 번호가 로그인 뒤 새로 생긴다)
    router.push(guestRef.current ? "/login?next=/cart" : `/order?items=${id}`);
  }

  return (
    <div className="flex-1">
      <div className="flex gap-2">
        {state === "added" ? (
          <Link href="/cart" className="press flex flex-1 items-center justify-center rounded-full border-[1.5px] border-tomo-navy/15 bg-white py-3 text-sm font-bold text-tomo-navy">
            {t(lang, "cart.added")}
          </Link>
        ) : (
          <button type="button" onClick={onAdd} disabled={state === "adding" || locked}
            className="btn flex flex-1 items-center justify-center gap-1.5 border-[1.5px] border-tomo-navy/15 bg-white py-3 text-sm text-ink">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden>
              <path d="M3.5 4.5h2l2.2 10.5h10.6l1.9-7.5H7" /><circle cx="9.5" cy="19" r="1.3" /><circle cx="17" cy="19" r="1.3" />
            </svg>
            {state === "adding" ? t(lang, "cart.adding") : t(lang, "cart.add")}
          </button>
        )}
        <button type="button" onClick={onBuy} disabled={state === "adding" || locked} className="btn flex-[1.4] bg-tomo-coral-deep py-3 text-sm text-white">
          {t(lang, "cart.buyNow")}
        </button>
      </div>
      {locked && <p className="mt-1 text-center text-[11px] font-bold text-tomo-coral-deep" data-need-option>{t(lang, "detail.option.needPick")}</p>}
      {error && <p role="alert" className="mt-1 text-xs text-tomo-rose">{error}</p>}
    </div>
  );
}
