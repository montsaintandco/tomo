// 마켓 파서 건강 점검(2026-12-04, docs/aaa/index 12/03 플리마 차단 사고의 재발 방지).
// 소스마다 「검색 MIN_RESULTS 건 이상 → 그중 1건 상세 파싱 성공 → 필수 칸(제목·가격·사진)」을 본다.
// 운영 서버에서 돌아야 IP 차단(429·403)까지 잡힌다 — 부르는 곳은 health-run.ts(6시간마다, 마켓 호출 약 12번).
// 이 파일의 summarizeHealth 는 서버 전용 import 가 없어 어드민 화면·운영 API 가 같이 쓴다.
import type { MarketItem, MarketItemDetail, MarketSource } from "./types";

export type HealthReason = "ok" | "blocked" | "empty" | "missing_fields" | "gone" | "timeout" | "format" | "error" | "skipped";
export type HealthResult = {
  check: string;          // 예 mercari_search, mercari_shops_detail
  source: MarketSource;
  ok: boolean;
  reason: HealthReason;
  n?: number;             // 검색 건수
  id?: string;            // 상세를 읽은 상품 번호
  ms: number;
  msg?: string;           // 실패 단서(오류 문구 앞 160자)
  hidden?: boolean;       // LIVE_SOURCES 밖(야후옥션) — 기록만, 알림 없음
};

export const MIN_RESULTS = 5;

export const REASON_LABEL: Record<HealthReason, string> = {
  ok: "정상", blocked: "차단(429·403)", empty: "결과 부족", missing_fields: "필수 칸 누락", gone: "상세 없음(400·404)",
  timeout: "시간 초과", format: "형식 변경", error: "오류", skipped: "건너뜀",
};

/** 오류 문구 → 사유. 차단을 먼저 본다(차단 화면이 404·403·500 으로 오기도 한다 —
 * 2026-12-04 운영 점검에서 야후옥션 상세가 500 + 「Yahoo! JAPAN - ご覧になろうとしているページは現在表示できません。」(플리마 429 와 같은 차단 화면)) */
export function classify(msg: string): HealthReason {
  if (/InvisibleItemException/.test(msg)) return "gone"; // 메루카리 삭제 상품(403 으로 온다)
  if (/\b(429|403)\b|차단|現在表示できません|Access Denied|Too Many Requests/i.test(msg)) return "blocked";
  if (/ 40[04]\b|찾을 수 없어요|잘못된 상품 번호/.test(msg)) return "gone";
  if (/timeout|timed out|aborted/i.test(msg)) return "timeout";
  if (/형식 변경|추출 실패|Unexpected token|JSON/i.test(msg)) return "format";
  return "error";
}

/** 비어 있는 필수 칸 이름 — 제목·가격(>0)·사진 */
export function missingFields(it: MarketItem | MarketItemDetail): string[] {
  const imgs = "images" in it ? it.images : [];
  return [
    !it.title?.trim() && "title",
    !(Number(it.price) > 0) && "price",
    !(it.thumb || imgs?.length) && "image",
  ].filter((x): x is string => !!x);
}

const errMsg = (e: unknown) => {
  const cause = e instanceof Error ? (e.cause as { code?: string; message?: string } | undefined) : undefined;
  return ((e instanceof Error ? e.message : String(e)) + (cause ? ` (${cause.code ?? cause.message ?? ""})` : "")).slice(0, 160);
};

export type HealthPair = {
  prefix: string; source: MarketSource; hidden?: boolean;
  search: () => Promise<MarketItem[]>;
  detail: (id: string) => Promise<MarketItemDetail>;
  searchOff?: boolean;   // 검색에서 뺀 소스(types.ts SEARCH_SOURCES) — 검색 실패는 기록만, 상세 실패는 그대로 알린다
  sampleIds?: string[];  // 검색이 안 될 때 상세를 볼 고정 표본
  pick?: (it: MarketItem) => boolean; // 상세 표본 고르기(기본: 상세를 열 수 있는 번호·판매 중)
};

/** 한 소스: 검색 → 1건 상세. 마켓 부담을 줄이려고 차례로 부른다(호출부도 소스를 차례로 돈다) */
export async function checkPair(p: HealthPair, idOk: (s: MarketSource, id: string) => boolean): Promise<HealthResult[]> {
  const base = { source: p.source, ...(p.hidden ? { hidden: true } : {}) };
  let t = Date.now();
  const sBase = { ...base, ...(p.searchOff ? { hidden: true } : {}) };
  let items: MarketItem[] = [];
  let failed: HealthResult | null = null;
  try {
    items = await p.search();
  } catch (e) {
    const msg = errMsg(e);
    failed = { ...sBase, check: `${p.prefix}_search`, ok: false, reason: classify(msg), ms: Date.now() - t, msg };
    if (!p.sampleIds?.length) return [failed, { ...base, check: `${p.prefix}_detail`, ok: false, reason: "skipped", ms: 0, msg: "검색 실패" }];
  }
  const n = items.length;
  const firstMissing = items[0] ? missingFields(items[0]) : [];
  const search: HealthResult = failed ?? (n < MIN_RESULTS
    ? { ...sBase, check: `${p.prefix}_search`, ok: false, reason: "empty", n, ms: Date.now() - t, msg: `${n}건(기준 ${MIN_RESULTS}건)` }
    : firstMissing.length ? { ...sBase, check: `${p.prefix}_search`, ok: false, reason: "missing_fields", n, ms: Date.now() - t, msg: firstMissing.join(",") }
    : { ...sBase, check: `${p.prefix}_search`, ok: true, reason: "ok", n, ms: Date.now() - t });
  const samples: { sourceId: string }[] = !n && p.sampleIds ? p.sampleIds.map((sourceId) => ({ sourceId })) : items.filter((it) => idOk(it.source, it.sourceId) && !it.soldOut && (p.pick?.(it) ?? true)).slice(0, 2);
  // 검색 결과가 있는데 상세를 열 수 있는 번호가 하나도 없으면 목록↔상세 어긋남(번호 형식 변경)이다
  if (!samples.length) return [search, n
    ? { ...base, check: `${p.prefix}_detail`, ok: false, reason: "format", ms: 0, msg: "상세를 열 수 있는 번호 없음" }
    : { ...base, check: `${p.prefix}_detail`, ok: false, reason: "skipped", ms: 0, msg: "검색 0건" }];
  // 첫 상품이 「없음」이면 다음 상품으로 한 번 더 본다 — 검색 직후 팔리거나 지워진 상품 하나로 알림이 나갔다(2026-12-08~22 9건).
  // 둘 다 「없음」이면 파서·번호 형식 문제다(Shops 400 사고) — 실패로 센다
  let detail!: HealthResult;
  for (const { sourceId: id } of samples) {
    t = Date.now();
    try {
      const miss = missingFields(await p.detail(id));
      detail = { ...base, check: `${p.prefix}_detail`, ok: !miss.length, reason: miss.length ? "missing_fields" : "ok", id, ms: Date.now() - t, ...(miss.length ? { msg: miss.join(",") } : {}) };
    } catch (e) {
      const msg = errMsg(e);
      detail = { ...base, check: `${p.prefix}_detail`, ok: false, reason: classify(msg), id, ms: Date.now() - t, msg };
    }
    if (detail.reason !== "gone") break;
  }
  return [search, detail];
}

export type HealthRow = { ok: boolean; created_at: string; detail: { results?: HealthResult[] } | null };
export type HealthState = { check: string; source: MarketSource; ok: boolean; reason: HealthReason; at: string; lastOkAt: string | null; msg?: string; hidden?: boolean; n?: number };

/** 최근 점검 기록(새것부터) → 점검 항목별 마지막 결과·마지막 성공 시각 */
export function summarizeHealth(rows: HealthRow[]): { checkedAt: string | null; checks: HealthState[]; down: string[] } {
  const latest = rows.find((r) => r.detail?.results?.length);
  if (!latest) return { checkedAt: null, checks: [], down: [] };
  const checks = latest.detail!.results!.map((r): HealthState => {
    const lastOk = r.ok ? latest.created_at : rows.find((x) => x.detail?.results?.some((y) => y.check === r.check && y.ok))?.created_at ?? null;
    return { check: r.check, source: r.source, ok: r.ok, reason: r.reason, at: latest.created_at, lastOkAt: lastOk, ...(r.msg ? { msg: r.msg } : {}), ...(r.hidden ? { hidden: true } : {}), ...(r.n != null ? { n: r.n } : {}) };
  });
  return { checkedAt: latest.created_at, checks, down: checks.filter((c) => !c.ok && !c.hidden && c.reason !== "skipped").map((c) => `${c.check}:${c.reason}`) };
}
