// 구매대행 2단계 요금·한국→일본 3PL 처리비 숫자가 에어쉽 레포와 같은지 대조한다(다르면 exit 1). 에어쉽 워킹트리가 dd7fbf86 이전이면 처리비를 못 읽는다.
// 실행: node scripts/check-airship-fees.mjs   (에어쉽 레포 위치: AIRSHIP_REPO 또는 ../airship-mint-delivery)
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const tomo = join(dirname(fileURLToPath(import.meta.url)), "..");
const air = process.env.AIRSHIP_REPO ?? join(tomo, "..", "airship-mint-delivery");
if (!existsSync(join(air, "src/lib/negotiation.ts"))) { console.error(`FAIL 에어쉽 레포를 못 찾음: ${air} (AIRSHIP_REPO 로 지정)`); process.exit(1); }

const read = (root, f) => readFileSync(join(root, f), "utf8");
const num = (src, re, what) => { const m = src.match(re); if (!m) throw new Error(`못 읽음: ${what}`); return Number(m[1]); };
const brackets = (src) => [...src.slice(src.indexOf("JP_EXPRESS_BRACKETS")).matchAll(/\[\s*(\d+)\s*,\s*(\d+)\s*\]/g)].map((m) => `${m[1]}:${m[2]}`).join(",");

const T = read(tomo, "lib/proxy-fees.ts");
const fx = read(tomo, "lib/fx-refresh.ts");
const N = read(air, "src/lib/negotiation.ts");
const M = read(air, "src/lib/money.ts");
const B = read(air, "src/lib/jp-express-brackets.ts");
const R = read(air, "src/lib/rate-markup.ts");

const pairs = [
  ["구매대행료(품목당 엔)", num(T, /PURCHASE_FEE_JPY = (\d+)/, "tomo PURCHASE_FEE_JPY"), num(N, /export const PURCHASE_FEE_JPY = (\d+)/, "airship PURCHASE_FEE_JPY")],
  ["구매대행료(money 기본값)", num(T, /PURCHASE_FEE_JPY = (\d+)/, "tomo"), num(M, /purchase_fee_jpy: (\d+)/, "airship money purchase_fee_jpy")],
  ["송금 경계(엔)", num(T, /JP_REMIT_CUTOFF_JPY = (\d+)/, "tomo cutoff"), num(N, /export const JP_REMIT_CUTOFF_JPY = (\d+)/, "airship JP_REMIT_CUTOFF_JPY")],
  ["송금 경계(money 기본값)", num(T, /JP_REMIT_CUTOFF_JPY = (\d+)/, "tomo cutoff"), num(M, /remit_cutoff_jpy: (\d+)/, "airship remit_cutoff_jpy")],
  ["송금 미만(엔)", num(T, /REMIT_FEE_LOW_JPY = (\d+)/, "tomo low"), num(M, /remit_fee_low_jpy: (\d+)/, "airship remit_fee_low_jpy")],
  ["송금 이상(엔)", num(T, /REMIT_FEE_HIGH_JPY = (\d+)/, "tomo high"), num(M, /remit_fee_high_jpy: (\d+)/, "airship remit_fee_high_jpy")],
  ["항공 가산(%)", num(T, /JP_AIR_MARKUP_PCT = (\d+)/, "tomo markup"), num(B, /JP_AIR_MARKUP_PCT = (\d+)/, "airship JP_AIR_MARKUP_PCT")],
  ["엔 환율 가산(proxy-fees)", num(T, /NEGO_FX_SPREAD_JPY = ([\d.]+)/, "tomo spread"), num(N, /export const NEGO_FX_SPREAD_JPY = ([\d.]+)/, "airship NEGO_FX_SPREAD_JPY")],
  ["엔 환율 가산(fx-refresh JPY_KRW)", num(fx, /FX_MARKUP = ([\d.]+)/, "tomo FX_MARKUP"), num(N, /export const NEGO_FX_SPREAD_JPY = ([\d.]+)/, "airship NEGO_FX_SPREAD_JPY")],
];
let bad = 0;
for (const [k, a, b] of pairs) { const ok = a === b; if (!ok) bad++; console.log(`${ok ? "ok  " : "FAIL"} ${k}: tomo ${a} / airship ${b}`); }
const tb = brackets(T), ab = brackets(B);
const bok = tb === ab && tb.length > 0;
if (!bok) bad++;
console.log(`${bok ? "ok  " : "FAIL"} 항공 구간표: tomo ${tb.split(",").length}구간 / airship ${ab.split(",").length}구간${bok ? "" : " (값이 다름)"}`);
// 올림 공식(customerPrice)이 같은 모양인지 — 본문 한 줄 대조
const cp = (s) => (s.match(/Math\.ceil\(\(cost \* \(100 \+ pct\)\) \/ \(100 \* step\)\) \* step/) ? "same" : "diff");
const cok = cp(T) === "same" && cp(R) === "same";
if (!cok) bad++;
console.log(`${cok ? "ok  " : "FAIL"} 고객가 올림 공식(customerPrice)`);
// 한국→일본 CarryToJ 3PL 처리비(0076 intl_ship_handling_krw) — 에어쉽 KR_CARRYTO_FEES 와 0057 구간 무게마다 같은지
const K = read(air, "src/lib/kr-carryto-brackets.ts");
const H = read(tomo, "supabase/migrations/0076_intl_ship_handling.sql");
const airTiers = (key) => { const m = K.match(new RegExp(`${key}: \\[(.*?)\\] as`)); if (!m) throw new Error(`못 읽음: airship ${key}`); return [...m[1].matchAll(/\[(\d+|Infinity), (\d+)\]/g)].map((x) => [Number(x[1]), Number(x[2])]); };
const tomoTiers = (key) => { const l = H.split("\n").find((s) => s.includes(`-- ${key}`)); if (!l) throw new Error(`못 읽음: tomo ${key}`); const t = [...l.matchAll(/p_kg <= ([\d.]+) then (\d+)/g)].map((x) => [Number(x[1]) * 1000, Number(x[2])]); return [...t, [Infinity, Number(l.match(/else (\d+)/)[1])]]; };
const at = (bs, g) => bs.find(([max]) => g <= max)[1];
const decl = (src, re, what) => num(src, re, what);
const airH = (g) => ["inbound", "packing", "outbound"].reduce((s, k) => s + at(airTiers(k), g), 0) + decl(K, /exportDecl: (\d+)/, "airship exportDecl");
const tomoH = (g) => ["inbound", "packing", "outbound"].reduce((s, k) => s + at(tomoTiers(k), g), 0) + decl(H, /\+ (\d+)\s+-- exportDecl/, "tomo exportDecl");
const kgs = [...read(tomo, "supabase/migrations/0057_shipping_centers.sql").matchAll(/\((\d+\.\d\d), \d+\)/g)].map((m) => Math.round(Number(m[1]) * 1000));
const hbad = kgs.filter((g) => airH(g) !== tomoH(g));
if (!kgs.length || hbad.length) bad++;
console.log(`${kgs.length && !hbad.length ? "ok  " : "FAIL"} 3PL 처리비: ${kgs.length}구간 대조${hbad.length ? ` (다름: ${hbad.map((g) => `${g / 1000}kg tomo ${tomoH(g)} / airship ${airH(g)}`).join(", ")})` : ` (3kg ${tomoH(3000)} · 5kg ${tomoH(5000)} · 6kg ${tomoH(6000)} · 10kg ${tomoH(10000)} · 17kg ${tomoH(17000)})`}`);
if (bad) { console.error(`FAIL ${bad}건 — 에어쉽 값과 다름`); process.exit(1); }
console.log("PASS 에어쉽과 같음");
