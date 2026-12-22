// 마켓 건강 점검 실행·기록·알림(서버 전용). 규칙은 HANDOFF.md 「마켓 파서 건강 점검」.
// · 기록: cron_runs(job=market_health, detail.results). ok=점검 자체가 돌았는지 — 소스 실패는 detail 과 알림으로 본다
// · 알림: LIVE 소스의 실패(차단·0건·필수 칸 누락·형식 변경 등, 건너뜀 제외)마다 ops_emit('cron.failed', code=market_health:<점검>:<사유>).
//   dedupe 키에 6시간 칸 번호를 넣어 같은 점검·같은 사유는 6시간에 한 번만 간다. cron.failed 는 에어쉽이 이미 받는 종류라 DB·에어쉽 변경이 없다.
// · 주기: /api/cron/ops-outbox(pg_cron 1분, 0043)가 after() 로 maybeRunMarketHealth 를 부른다 — 마지막 기록이 6시간 지났을 때만 돈다(하루 4번).
import type { SupabaseClient } from "@supabase/supabase-js";
import { mercariSearch, mercariItem, mercariShopsSample, isShopsId } from "./mercari";
import { yahooFleaSearch, yahooFleaItem } from "./yahoo-flea";
import { yahooAuctionSearch, yahooAuctionItem } from "./yahoo-auction";
import { daangnSearch, daangnItem } from "./daangn";
import { joongnaSearch, joongnaItem } from "./joongna";
import { LIVE_SOURCES, SEARCH_SOURCES, detailIdOk } from "./types";
import { checkPair, type HealthPair, type HealthResult } from "./health";

export const HEALTH_JOB = "market_health";
export const HEALTH_EVERY_MS = 6 * 3600_000;

const hidden = (s: HealthPair["source"]) => !LIVE_SOURCES.includes(s);

// 검색이 막힌 동안 당근 상세를 볼 상품(2026-12-22 확인). 셋 다 지워지면 daangn_detail:gone 이 온다 — 살아 있는 번호로 바꾼다
const DAANGN_SAMPLES = ["1jsgj9evvq9k", "o9nauympxxyt", "hzbcemshxowc"];

const PAIRS: Omit<HealthPair, "hidden">[] = [
  { prefix: "mercari", source: "mercari", search: () => mercariSearch("ポケモンカード"), detail: mercariItem, pick: (it) => !isShopsId(it.sourceId) },
  { prefix: "mercari_shops", source: "mercari", search: () => mercariShopsSample("Tシャツ"), detail: mercariItem, pick: (it) => isShopsId(it.sourceId) },
  { prefix: "yahoo_flea", source: "yahoo_flea", search: () => yahooFleaSearch("ポケモンカード"), detail: yahooFleaItem },
  { prefix: "yahoo_auction", source: "yahoo_auction", search: () => yahooAuctionSearch("ポケモンカード"), detail: yahooAuctionItem },
  { prefix: "daangn", source: "daangn", search: () => daangnSearch("아이폰"), detail: daangnItem, searchOff: !SEARCH_SOURCES.includes("daangn"), sampleIds: DAANGN_SAMPLES },
  { prefix: "joongna", source: "joongna", search: () => joongnaSearch("아이폰"), detail: joongnaItem },
];
export const HEALTH_PAIRS: HealthPair[] = PAIRS.map((p) => ({ ...p, hidden: hidden(p.source) || undefined }));

export async function runMarketHealth(pairs = HEALTH_PAIRS): Promise<HealthResult[]> {
  const out: HealthResult[] = [];
  for (const p of pairs) out.push(...(await checkPair(p, detailIdOk)));
  return out;
}

/** 알림 대상: 보이는 소스의 실패(건너뜀 제외) */
export const alertsOf = (results: HealthResult[]) => results.filter((r) => !r.ok && !r.hidden && r.reason !== "skipped");
/** 검색에서 뺀 소스의 검색이 다시 된다 — SEARCH_SOURCES 에 되돌릴 때가 됐다 */
export const recoveredOf = (results: HealthResult[]) =>
  results.filter((r) => r.ok && r.check.endsWith("_search") && LIVE_SOURCES.includes(r.source) && !SEARCH_SOURCES.includes(r.source));

export async function runAndRecord(admin: SupabaseClient, by: string, now = Date.now()): Promise<{ id: number | null; results: HealthResult[]; alerted: string[] }> {
  let results: HealthResult[];
  try {
    results = await runMarketHealth();
  } catch (e) {
    // 점검 코드 자체가 깨졌다 — ok=false 행이 0043 트리거로 cron.failed(market_health) 알림이 된다
    await admin.from("cron_runs").insert({ job: HEALTH_JOB, ok: false, detail: { by, error: String(e instanceof Error ? e.message : e).slice(0, 300) } });
    throw e;
  }
  const bad = alertsOf(results);
  const { data } = await admin.from("cron_runs").insert({ job: HEALTH_JOB, ok: true, detail: { by, results, down: bad.length } }).select("id").single();
  const id = (data as { id: number } | null)?.id ?? null;
  const slot = Math.floor(now / HEALTH_EVERY_MS);
  const alerted: string[] = [];
  const back = recoveredOf(results).map((r) => ({ check: r.check, reason: "recovered", slot: `d${Math.floor(slot / 4)}` })); // 하루 한 번
  for (const b of [...bad.map((x) => ({ check: x.check, reason: x.reason as string, slot: String(slot) })), ...back]) {
    const code = `${HEALTH_JOB}:${b.check}:${b.reason}`;
    const { error } = await admin.rpc("ops_emit", {
      p_type: "cron.failed", p_dedupe: `market:${b.check}:${b.reason}:${b.slot}`, p_code: code, p_amount: null, p_currency: null,
      p_path: "/admin/errors", p_target_type: "cron_run", p_target_id: id == null ? null : String(id),
    });
    if (!error) alerted.push(code);
  }
  return { id, results, alerted };
}

let running = false;
/** 마지막 기록이 6시간 지났을 때만 한 번 돈다(같은 프로세스에서 겹쳐 돌지 않게) */
export async function maybeRunMarketHealth(admin: SupabaseClient): Promise<void> {
  if (running) return;
  running = true;
  try {
    const { data } = await admin.from("cron_runs").select("created_at").eq("job", HEALTH_JOB).order("created_at", { ascending: false }).limit(1).maybeSingle();
    const last = data ? new Date((data as { created_at: string }).created_at).getTime() : 0;
    if (Date.now() - last < HEALTH_EVERY_MS) return;
    await runAndRecord(admin, "cron").catch((e) => console.error("[market-health]", e));
  } finally {
    running = false;
  }
}
