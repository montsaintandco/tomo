import { describe, expect, it } from "vitest";
import { addGuestLine, guestLineId, parseGuestCart, serializeGuestCart, GUEST_CART_MAX } from "@/lib/guest-cart";

const A = "11111111-1111-1111-1111-111111111111";
const B = "22222222-2222-2222-2222-222222222222";

describe("비로그인 장바구니 쿠키", () => {
  it("직렬화 왕복·중복 제거·잘못된 줄 버림", () => {
    const raw = serializeGuestCart([[A, ""], [B, "abcDEF123456"]]);
    expect(parseGuestCart(raw)).toEqual([[A, ""], [B, "abcDEF123456"]]);
    expect(parseGuestCart(encodeURIComponent(JSON.stringify([[A, ""], [A, ""], ["x", ""], [B, "bad id!"], 3])))).toEqual([[A, ""]]);
    expect(parseGuestCart(encodeURIComponent(raw))).toEqual([[A, ""], [B, "abcDEF123456"]]); // Next 쿠키 API 가 한 번 더 인코딩한 값
    expect(parseGuestCart(JSON.stringify([[A, ""]]))).toEqual([[A, ""]]); // 이미 풀린 값
    expect(parseGuestCart("%%%")).toEqual([]);
    expect(parseGuestCart(undefined)).toEqual([]);
  });
  it("담기: 같은 줄은 그대로, 새 줄은 맨 앞, 최대 개수", () => {
    expect(addGuestLine([[A, ""]], A, "")).toEqual([[A, ""]]);
    expect(addGuestLine([[A, ""]], B, "")).toEqual([[B, ""], [A, ""]]);
    const full = Array.from({ length: GUEST_CART_MAX }, (_, i) => [`${String(i).padStart(8, "0")}-1111-1111-1111-111111111111`, ""] as [string, string]);
    expect(addGuestLine(full, B, "")).toHaveLength(GUEST_CART_MAX);
    expect(guestLineId(A, "v1")).toBe(`${A}~v1`);
  });
});
