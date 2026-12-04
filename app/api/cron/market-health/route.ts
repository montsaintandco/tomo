import { NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { getViewer } from "@/lib/listings";
import { runAndRecord } from "@/lib/market/health-run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 마켓 파서 건강 점검 지금 한 번 실행(검색→상세→필수 칸, 소스별). 부르는 쪽: 헤더 x-cron-secret(Vault tomo_cron_secret) 또는 운영자 세션.
// 정기 실행은 /api/cron/ops-outbox 가 6시간마다 대신 부른다(lib/market/health-run.ts). 결과는 cron_runs(job=market_health)·/admin/errors
export async function POST(req: Request) {
  const admin = createAdminSupabase();
  const secret = req.headers.get("x-cron-secret") ?? "";
  let by = "";
  if (secret) {
    const { data } = await admin.rpc("cron_secret_ok", { p_secret: secret });
    if (data === true) by = "cron";
  }
  if (!by) {
    const viewer = await getViewer(await createServerSupabase());
    if (!viewer?.isAdmin) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    by = `admin:${viewer.id}`;
  }
  const r = await runAndRecord(admin, by);
  return NextResponse.json({ ok: true, ...r });
}
