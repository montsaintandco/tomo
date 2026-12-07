import { NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { upsertExternalItem } from "@/lib/market/item";
import { SOURCE_LABEL, type MarketSource } from "@/lib/market/types";
import { allow, clientIp } from "@/lib/ratelimit";
import { GUEST_CART_COOKIE, GUEST_CART_MAX, GUEST_CART_MAX_AGE, addGuestLine, guestLineId, parseGuestCart, serializeGuestCart } from "@/lib/guest-cart";
import { apiError, reqLang } from "@/lib/api-error";

export const runtime = "nodejs";

// 장바구니 담기: 외부 상품 스냅샷 upsert(service_role) → cart_items insert(본인 RLS). 미들웨어 밖 — 자체 인증
// 비로그인(2026-12-07): 같은 스냅샷 확인(경매·옵션·품절 거절)까지 하고 줄을 쿠키 tomo_cart 에 적는다(lib/guest-cart). 로그인하면 /api/cart/merge 가 옮긴다
export async function POST(req: Request) {
  const supabase = await createServerSupabase();
  const { data: auth } = await supabase.auth.getUser();
  const lang = reqLang(req);
  const guest = !auth.user;
  if (!allow(guest ? `cart-guest:${clientIp(req)}` : `cart:${auth.user!.id}`, guest ? 20 : 40)) return apiError(lang, "pay.err.busy", 429);

  const body = await req.json().catch(() => ({}));
  const { source, sourceId } = body;
  // 옵션 번호(메루카리 Shops variantId). 이름·가격은 받지 않는다 — 서버가 마켓에서 다시 읽은 값과 DB 트리거(0062)가 정본
  const variantId = typeof body.variantId === "string" && /^[A-Za-z0-9]{8,40}$/.test(body.variantId) ? body.variantId : "";
  if (!SOURCE_LABEL[source as MarketSource] || typeof sourceId !== "string" || !sourceId || (body.variantId != null && body.variantId !== "" && !variantId))
    return apiError(lang, "pay.err.invalidSource");

  let itemId: string;
  try {
    const admin = createAdminSupabase();
    const result = await upsertExternalItem(admin, source, sourceId, body, { allowClientSnapshot: false, variantId });
    // upsertExternalItem 문구는 한국어 고정 — 상태로 언어별 키를 고른다(409 품절 / 409 확인 불가 / 그 밖)
    if ("error" in result) {
      if ("code" in result && result.code === "auction") return apiError(lang, "pay.err.auction", 409);
      if ("code" in result && result.code === "options") return apiError(lang, "pay.err.options", 409);
      if ("code" in result && result.code === "option_required") return apiError(lang, "pay.err.optionRequired", 409);
      if ("code" in result && result.code === "option_sold") return apiError(lang, "pay.err.optionSold", 409);
      if (result.status === 409) return apiError(lang, result.error.includes("품절") ? "pay.err.soldOut" : "pay.err.cannotVerify", 409);
      return apiError(lang, "pay.err.cart", result.status);
    }
    itemId = result.id;
  } catch {
    return apiError(lang, "pay.err.cartNotReady", 503);
  }

  if (guest) {
    const before = parseGuestCart(req.headers.get("cookie")?.split(";").map((x) => x.trim()).find((x) => x.startsWith(`${GUEST_CART_COOKIE}=`))?.slice(GUEST_CART_COOKIE.length + 1));
    if (before.length >= GUEST_CART_MAX && !before.some(([i, v]) => i === itemId && v === variantId)) return apiError(lang, "cart.guestFull", 409);
    const lines = addGuestLine(before, itemId, variantId);
    const res = NextResponse.json({ itemId, lineId: guestLineId(itemId, variantId), count: lines.length, guest: true }, { status: 201 });
    res.cookies.set(GUEST_CART_COOKIE, serializeGuestCart(lines), { path: "/", maxAge: GUEST_CART_MAX_AGE, sameSite: "lax", secure: process.env.NODE_ENV === "production" });
    return res;
  }
  const user = auth.user!;
  // 같은 상품의 다른 옵션은 따로운 줄(기본키 user·상품·옵션, 0062). 옵션 이름은 트리거가 external_items.variants 에서 채운다
  const { error } = await supabase.from("cart_items").upsert({ user_id: user.id, external_item_id: itemId, variant_id: variantId }, { onConflict: "user_id,external_item_id,variant_id", ignoreDuplicates: true });
  if (error) return apiError(lang, error.message.includes("option required") ? "pay.err.optionRequired" : error.message.includes("option") ? "pay.err.optionSold" : "pay.err.cart", error.message.includes("option") ? 409 : 400);
  const { data: line } = await supabase.from("cart_items").select("id").eq("user_id", user.id).eq("external_item_id", itemId).eq("variant_id", variantId).maybeSingle();
  const { count } = await supabase.from("cart_items").select("*", { count: "exact", head: true }).eq("user_id", user.id);
  // lineId = 장바구니 줄 번호 — 주문서(/order?items=)·주문 API 가 줄 단위로 받는다
  return NextResponse.json({ itemId, lineId: line?.id ?? null, count: count ?? 0 }, { status: 201 });
}
