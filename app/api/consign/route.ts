import { NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { allow } from "@/lib/ratelimit";

// 위탁 판매 신청(0064). 미들웨어 밖 — 자체 인증. RLS 가 user_id = auth.uid()·정지 회원 차단, 열 권한이 상태·메모 쓰기를 막는다
export async function POST(req: Request) {
  const supabase = await createServerSupabase();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!allow(`consign:${auth.user.id}`, 5)) return NextResponse.json({ error: "too many requests" }, { status: 429 });

  const b = await req.json().catch(() => ({}));
  const contact = String(b.contact ?? "").trim().slice(0, 100);
  const itemDesc = String(b.itemDesc ?? "").trim().slice(0, 1000);
  const qty = Number(b.qty);
  const price = b.expectedPrice == null || b.expectedPrice === "" ? null : Number(b.expectedPrice);
  const shipDate = typeof b.shipDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.shipDate) ? b.shipDate : null;
  if (contact.length < 3 || itemDesc.length < 2 || !Number.isInteger(qty) || qty < 1 || qty > 999
    || (price != null && !(Number.isInteger(price) && price >= 0 && price <= 100_000_000)))
    return NextResponse.json({ error: "invalid" }, { status: 400 });

  const { data, error } = await supabase.from("consign_requests")
    .insert({ contact, item_desc: itemDesc, qty, expected_price: price, currency: "KRW", ship_date: shipDate })
    .select("code").single();
  if (error) return NextResponse.json({ error: "invalid" }, { status: 400 }); // 제약명·컬럼명 노출 방지
  return NextResponse.json({ code: data.code });
}
