// 장바구니·주문 한 줄의 옵션 판정 — 순수 함수(검사 tests/unit/cart-options.test.ts).
// DB 의 cart_line_price(0062)와 같은 규칙이다. 바꾸면 SQL 도 같이 바꾼다.
//   옵션 없음(variant_id '')  : 옵션이 둘 이상인 상품이면 「옵션 필요」, 아니면 상품 가격
//   옵션 있음                 : 그 옵션이 없으면 「없어짐」, 품절(sold·재고 0)이면 「품절」, 아니면 그 옵션 가격
import type { MarketVariant } from "./market/types";

export type LineVerdict = { ok: true; price: number; name: string } | { ok: false; reason: "option_required" | "option_gone" | "option_sold" };

/** jsonb(external_items.variants) → 옵션 목록. id 없는 원소는 버린다. sold 가 boolean 이 아니거나 stock 이 숫자가 아니면 품절로 본다(DB 와 같은 쪽으로 막는다) */
export function readVariants(raw: unknown): MarketVariant[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x) => {
    const v = x as Partial<Record<keyof MarketVariant, unknown>> | null;
    if (!v || typeof v !== "object" || typeof v.id !== "string") return [];
    return [{ id: v.id, name: String(v.name ?? ""), price: typeof v.price === "number" ? v.price : NaN, stock: typeof v.stock === "number" ? v.stock : 0, sold: typeof v.sold !== "boolean" || v.sold }];
  });
}

export function lineVerdict(itemPrice: number, variants: unknown, variantId: string | null | undefined): LineVerdict {
  const list = readVariants(variants);
  const vid = variantId ?? "";
  if (!vid) return list.length > 1 ? { ok: false, reason: "option_required" } : { ok: true, price: itemPrice, name: "" };
  const v = list.find((x) => x.id === vid);
  if (!v) return { ok: false, reason: "option_gone" };
  if (v.sold || !(v.stock > 0) || !(Number.isInteger(v.price) && v.price > 0)) return { ok: false, reason: "option_sold" };
  return { ok: true, price: v.price, name: v.name };
}

/** 화면 표시용 줄 가격 — 판정이 실패한 줄은 상품 가격을 보여 주고 stale 로 막는다 */
export function linePrice(itemPrice: number, variants: unknown, variantId: string | null | undefined): { price: number; blocked: boolean } {
  const v = lineVerdict(itemPrice, variants, variantId);
  return v.ok ? { price: v.price, blocked: false } : { price: itemPrice, blocked: true };
}

/** 옵션 원문 + 번역(다르면 괄호로). 잘못된 번역으로 다른 옵션을 고르지 않게 원문을 항상 앞에 둔다 */
export function optionLabel(name: string, translated?: string | null): string {
  const tr = translated?.trim();
  return tr && tr !== name ? `${name} (${tr})` : name;
}
