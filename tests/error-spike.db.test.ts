// 0077 오류 급증 알림 — 누적이 아니라 15분 창의 횟수로 세고, 삭제된 상품(「market gone」)은 뺀다. 임시 Supabase 에서만 돈다(db-guard).
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { config } from "dotenv";
config({ path: ".env.local" });

const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const svc = key ? createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, { auth: { persistSession: false } }) : null;
const D = "t0077";

describe.skipIf(!svc)("오류 급증 알림 (0077)", () => {
  const hit = async (message: string, digest = D) => {
    const { error } = await svc!.rpc("record_error_event", { p_source: "server", p_digest: digest, p_message: message, p_stack: null, p_path: null, p_user: null });
    if (error) throw error;
  };
  const spikes = async () => {
    const c = await svc!.rpc("ops_outbox_claim", { p_limit: 1 });
    if (c.error) throw c.error;
    const { data, error } = await svc!.from("ops_outbox").select("amount").eq("type", "errors.spike");
    if (error) throw error;
    return data.map((r) => r.amount);
  };
  const clean = async () => {
    await svc!.from("error_events").delete().eq("source", "server");
    await svc!.from("ops_outbox").delete().eq("type", "errors.spike");
  };
  beforeAll(clean);
  afterAll(clean);

  it("삭제된 상품은 여러 번이어도 알리지 않는다", async () => {
    for (let i = 0; i < 6; i++) await hit("market gone mercari: Mercari API 404", `${D}-gone`);
    expect(await spikes()).toEqual([]);
  });
  it("누적이 커도 이번 창에 1번이면 알리지 않고, 5번이면 알린다", async () => {
    await hit("boom");
    const u = await svc!.from("error_events").update({ count: 500, window_count: 500, window_at: new Date(Date.now() - 20 * 60_000).toISOString() }).eq("digest", D);
    expect(u.error).toBeNull();
    await hit("boom");
    expect((await svc!.from("error_events").select("count, window_count").eq("digest", D).single()).data).toEqual({ count: 501, window_count: 1 });
    expect(await spikes()).toEqual([]);
    for (let i = 0; i < 4; i++) await hit("boom");
    expect(await spikes()).toEqual([5]);
  });
});