// 이메일 가입 지역 제한 자료(signup_geo_nets) — 에어쉽 src/lib/signup-geo.ts·signup-geo.server.ts 이식(2026-12-07).
// 판정은 DB 훅 public.hook_signup_geo(supabase/migrations/0063). 갱신은 /api/cron/signup-geo(pg_cron 매주).
// CN·HK = APNIC 할당 목록, cloud = 클라우드·프록시 ASN 40개(에어쉽 CN_CLOUD_ASNS 와 같은 목록)의 RIPEstat 공지 대역.

/** 클라우드·데이터센터 ASN — 에어쉽 src/lib/cn-preview-guard.ts CN_CLOUD_ASNS 와 같게 둔다 */
export const SIGNUP_CLOUD_ASNS = "14618 16509 31898 45102 37963 132203 45090 14061 63949 20473 16276 24940 51167 12876 212238 9009 30058 62874 18779 203020 207990 204287 47007 27411 60781 16265 396356 11798 46261 50300 64249 201341 203061 394474 46635 36352 8100 208137 8075 396982".split(" ");

/** 막는 나라(Ren 2026-12-04 결정 범위) */
export const SIGNUP_GEO_COUNTRIES = ["CN", "HK"] as const;

/** IPv4 시작 주소 + 주소 개수(APNIC 형식, 2의 거듭제곱이 아니거나 경계가 안 맞을 수 있다) → CIDR 목록 */
export function v4RangeToCidrs(start: string, count: number): string[] {
  const p = start.split(".").map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255) || !(count > 0)) return [];
  let a = ((p[0] * 256 + p[1]) * 256 + p[2]) * 256 + p[3];
  let left = Math.min(count, 2 ** 32 - a);
  const out: string[] = [];
  while (left > 0) {
    let size = 1;
    while (size < 2 ** 32 && a % (size * 2) === 0 && size * 2 <= left) size *= 2;
    const ip = [a / 2 ** 24, a / 2 ** 16, a / 2 ** 8, a].map((x) => Math.floor(x) % 256).join(".");
    out.push(`${ip}/${32 - Math.log2(size)}`);
    a += size;
    left -= size;
  }
  return out;
}

/** delegated-apnic-latest 본문 → 나라별 CIDR. 형식: apnic|CN|ipv4|1.0.1.0|256|20110414|allocated */
export function parseApnic(text: string, countries: readonly string[] = SIGNUP_GEO_COUNTRIES): Record<string, string[]> {
  const out: Record<string, string[]> = Object.fromEntries(countries.map((c) => [c, []]));
  for (const line of text.split("\n")) {
    const [reg, cc, type, start, value, , status] = line.trim().split("|");
    if (reg !== "apnic" || !(cc in out) || !/^(allocated|assigned)$/.test(status ?? "")) continue;
    if (type === "ipv4") out[cc].push(...v4RangeToCidrs(start, Number(value)));
    else if (type === "ipv6" && /^[0-9a-f:]+$/i.test(start) && /^\d{1,3}$/.test(value)) out[cc].push(`${start}/${value}`);
  }
  return out;
}

/** 내려받기가 끊겨 목록이 짧으면 갈아 끼우지 않는다(2026-12 실측 CN 약 13,000·HK 약 3,600 대역) */
export const SIGNUP_GEO_MIN = { CN: 5000, HK: 1000 } as Record<string, number>;

const APNIC = "https://ftp.apnic.net/stats/apnic/delegated-apnic-latest";
const ripe = (asn: string) => `https://stat.ripe.net/data/announced-prefixes/data.json?resource=AS${asn}&sourceapp=tomo-signup-geo`;
type Rpc = { rpc: (f: string, a: object) => PromiseLike<{ data: unknown; error: { message: string } | null }> };

/** (kind, asn) 묶음마다 signup_geo_replace 로 갈아 끼운다. 내려받기가 실패한 묶음은 기존 자료를 그대로 둔다 */
export async function refreshSignupGeo(db: Rpc): Promise<{ ok: boolean; message: string }> {
  const put = async (kind: string, asn: number | null, nets: string[]) => {
    const { data, error } = await db.rpc("signup_geo_replace", { _kind: kind, _asn: asn, _nets: nets });
    if (error) throw new Error(`${kind}/${asn ?? "-"}: ${error.message}`);
    return Number(data) || 0;
  };
  const done: string[] = [];
  const fails: string[] = [];
  try {
    const r = await fetch(APNIC, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`APNIC ${r.status}`);
    const by = parseApnic(await r.text());
    for (const cc of SIGNUP_GEO_COUNTRIES) {
      if (by[cc].length < (SIGNUP_GEO_MIN[cc] ?? 1)) { fails.push(`${cc} 짧음 ${by[cc].length}`); continue; }
      done.push(`${cc} ${await put(cc, null, by[cc])}`);
    }
  } catch (e) {
    fails.push(e instanceof Error ? e.message : String(e));
  }
  const asns = [...SIGNUP_CLOUD_ASNS];
  let cloud = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let asn = asns.shift(); asn; asn = asns.shift()) {
      try {
        const r = await fetch(ripe(asn), { signal: AbortSignal.timeout(60_000) });
        if (!r.ok) throw new Error(`RIPEstat ${r.status}`);
        const j = (await r.json()) as { data?: { prefixes?: { prefix?: string }[] } };
        const nets = (j.data?.prefixes ?? []).map((p) => p.prefix ?? "").filter((p) => /^[0-9a-f.:]+\/\d{1,3}$/i.test(p));
        cloud += await put("cloud", Number(asn), nets); // 0개면 기존 유지
      } catch (e) {
        fails.push(`AS${asn} ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }));
  done.push(`cloud ${cloud}`);
  const message = `${done.join(", ")}${fails.length ? ` · 실패 ${fails.join("; ")}` : ""}`;
  console.log(new Date().toISOString(), "signup-geo", message);
  return { ok: fails.length === 0, message };
}