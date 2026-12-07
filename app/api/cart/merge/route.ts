import { NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { allow } from "@/lib/ratelimit";
import { GUEST_CART_COOKIE, parseGuestCart } from "@/lib/guest-cart";

export const runtime = "nodejs";

// 비로그인 장바구니(쿠키 tomo_cart) → 로그인 사용자의 cart_items. HeaderCounts 가 로그인 직후 한 번 부른다.
// 줄은 담을 때 서버가 이미 확인한 external_items 번호뿐이다. 옵션 규칙은 DB 트리거(0062 cart_items_variant_guard)가 다시 본다 —
// 거절된 줄(옵션 품절 등)은 건너뛰고 나머지는 옮긴다. 금액은 여기서 다루지 않는다(주문 때 create_proxy_order 가 다시 계산).
export async function POST(req: Request) {
  const supabase = await createServerSupabase();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!allow(`cart-merge:${auth.user.id}`, 10)) return NextResponse.json({ error: "busy" }, { status: 429 });

  const raw = req.headers.get("cookie")?.split(";").map((x) => x.trim()).find((x) => x.startsWith(`${GUEST_CART_COOKIE}=`));
  const lines = parseGuestCart(raw?.slice(GUEST_CART_COOKIE.length + 1));
  let moved = 0, failed = 0;
  // 한 줄씩 — 트리거가 한 줄을 거절해도 나머지는 들어간다(최근 담은 순으로 들어 있으므로 거꾸로 넣어 created_at 순서를 맞춘다)
  for (const [itemId, variantId] of [...lines].reverse()) {
    const { error } = await supabase.from("cart_items")
      .upsert({ user_id: auth.user.id, external_item_id: itemId, variant_id: variantId }, { onConflict: "user_id,external_item_id,variant_id", ignoreDuplicates: true });
    if (error) {
      failed++;
      // 프로필(온보딩) 전이라 외래키로 막히면 쿠키를 남겨 다음에 다시 옮긴다
      if (/foreign key|violates/i.test(error.message) && !/option/i.test(error.message)) return NextResponse.json({ moved, retry: true }, { status: 409 });
    } else moved++;
  }
  const { count } = await supabase.from("cart_items").select("*", { count: "exact", head: true }).eq("user_id", auth.user.id);
  const res = NextResponse.json({ moved, failed, count: count ?? 0 });
  res.cookies.set(GUEST_CART_COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}
