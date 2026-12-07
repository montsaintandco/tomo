import { NextResponse } from "next/server";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { refreshSignupGeo } from "@/lib/signup-geo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// 이메일 가입 지역 제한 자료 갱신. 부르는 쪽: DB pg_cron 매주 월 04:20 KST(헤더 x-cron-secret = Vault tomo_cron_secret, 0063)
export async function POST(req: Request) {
  const admin = createAdminSupabase();
  const secret = req.headers.get("x-cron-secret") ?? "";
  const { data } = secret ? await admin.rpc("cron_secret_ok", { p_secret: secret }) : { data: false };
  if (data !== true) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const r = await refreshSignupGeo(admin);
  return NextResponse.json(r, { status: r.ok ? 200 : 502 });
}
