// 0078 예약 작업 감시 — 오래된 기록을 알리고, 같은 내용은 6시간에 한 번만 쌓는다. 임시 Supabase 에서만 돈다(db-guard).
// 실패·멈춤 작업(cron.job_run_details)은 PostgREST 로 못 쓰므로 운영에서 되돌리는 블록으로 확인했다(HANDOFF 2026-12-22)
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { config } from "dotenv";
config({ path: ".env.local" });

const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const svc = key ? createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, { auth: { persistSession: false } }) : null;

describe.skipIf(!svc)("예약 작업 감시 (0078)", () => {
  const clean = async () => {
    await svc!.from("cron_runs").delete().in("job", ["rates", "market_health", "t0078"]);
    await svc!.from("ops_outbox").delete().like("code", "watch:%");
  };
  const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const add = async (job: string, h: number) => {
    const { error } = await svc!.from("cron_runs").insert({ job, ok: true, detail: {}, created_at: ago(h) });
    if (error) throw error;
  };
  const watch = async () => {
    const { data, error } = await svc!.rpc("cron_watch");
    if (error) throw error;
    return (data as string[]).filter((c) => c.startsWith("watch:stale:"));
  };
  beforeAll(clean);
  afterAll(clean);

  it("환율이 26시간 넘게 안 돌면 알리고, 두 번 불러도 알림은 하나다", async () => {
    await add("rates", 27); await add("market_health", 1);
    expect(await watch()).toEqual(["watch:stale:rates"]);
    await watch();
    expect((await svc!.from("ops_outbox").select("type").eq("code", "watch:stale:rates")).data).toEqual([{ type: "cron.failed" }]);
  });
  it("다시 돌면 조용하다", async () => {
    await add("rates", 1);
    expect(await watch()).toEqual([]);
  });
  it("cron_latest 는 자주 도는 작업이 많아도 드문 작업의 마지막 기록을 준다", async () => {
    await svc!.from("cron_runs").insert(Array.from({ length: 350 }, () => ({ job: "t0078", ok: true, detail: {} })));
    const { data, error } = await svc!.rpc("cron_latest");
    expect(error).toBeNull();
    const jobs = (data as { job: string }[]).map((r) => r.job);
    expect(jobs).toContain("rates");
    expect(jobs.filter((j) => j === "t0078")).toHaveLength(1);
  });
});
