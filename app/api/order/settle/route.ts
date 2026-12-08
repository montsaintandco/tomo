import { NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { getStripe, krwAmount, createSession } from "@/lib/stripe";
import { t } from "@/lib/i18n";
import { apiError, reqLang } from "@/lib/api-error";
import { allow } from "@/lib/ratelimit";
import { orderLabel } from "@/lib/order-code";

export const runtime = "nodejs";

// 2차 결제(0070): 일본 센터 입고·무게 측정 뒤 어드민이 청구한 엔 금액(proxy_orders.settle_total_jpy)을
// 결제 시점 JPY_KRW(에어쉽과 같은 가산 포함, lib/fx-refresh)로 원화 결제한다. 화면이 보낸 금액은 받지 않는다.
// 확정은 lib/stripe-settle settleProxySettlement(웹훅·성공 리다이렉트) — 창 id·청구 금액이 그대로여야 확정, 아니면 자동 환불
export async function POST(req: Request) {
  const supabase = await createServerSupabase();
  const { data: auth } = await supabase.auth.getUser();
  const rl = reqLang(req);
  if (!auth.user) return apiError(rl, "pay.err.unauthorized", 401);
  const stripe = getStripe();
  if (!stripe) return apiError(rl, "pay.err.notReady", 503);
  const { data: profile } = await supabase.from("profiles").select("language").eq("id", auth.user.id).maybeSingle();
  const lang = profile?.language === "ja" ? "ja" : "ko";
  if (!allow(`settle:${auth.user.id}`, 10)) return apiError(lang, "pay.err.busy", 429);

  const body = await req.json().catch(() => ({}));
  if (typeof body.orderId !== "string") return apiError(lang, "pay.err.notPayable");
  const { data: o } = await supabase.from("proxy_orders")
    .select("id, code, user_id, status, fee_model, settle_status, settle_total_jpy, settle_session_id")
    .eq("id", body.orderId).eq("user_id", auth.user.id).maybeSingle();
  if (!o || o.status !== "paid" || o.fee_model !== "v2" || o.settle_status !== "billed" || !(Number(o.settle_total_jpy) > 0)) {
    return apiError(lang, "pay.err.notPayable");
  }

  // 열린 창이 있으면 그대로, 이미 결제됐으면 확정 경로로(새 창으로 덮으면 그 결제가 옛 창 취급돼 환불된다)
  const prev = o.settle_session_id?.startsWith("cs_") ? o.settle_session_id : null;
  if (prev) {
    const s = await stripe.checkout.sessions.retrieve(prev).catch(() => null);
    if (s?.status === "open" && s.url) return NextResponse.json({ url: s.url });
    if (s?.status === "complete") return NextResponse.json({ url: `/api/stripe/return?session_id=${s.id}` });
  }

  const base = Number(o.settle_total_jpy);
  const amount = await krwAmount(supabase, base, "JPY");
  if (amount == null) return apiError(lang, "pay.err.notReady", 503);
  const origin = process.env.NEXT_PUBLIC_SITE_URL ?? req.headers.get("origin") ?? new URL(req.url).origin;
  let session;
  try {
    session = await createSession(stripe, {
      kind: "ps", id: o.id, amount, base, cur: "JPY", lang, email: auth.user.email, method: "card",
      name: t(lang, "ts.stripeName", { code: orderLabel(o.code, o.id) }), origin, back: `/order/${o.id}`,
    });
  } catch {
    return NextResponse.json({ error: t(lang, "pay.err.session"), code: "pay.err.session" }, { status: 400 });
  }
  // 청구 상태·금액이 그대로일 때만 창 id 를 적는다. 못 적으면 창을 닫는다
  const { data: up, error } = await createAdminSupabase().from("proxy_orders").update({ settle_session_id: session.id })
    .eq("id", o.id).eq("settle_status", "billed").eq("settle_total_jpy", base).select("id");
  if (error || !up || up.length === 0) {
    await stripe.checkout.sessions.expire(session.id).catch(() => {});
    return apiError(lang, "pay.err.notReady", 503);
  }
  if (prev) await stripe.checkout.sessions.expire(prev).catch(() => {});
  return NextResponse.json({ url: session.url });
}
