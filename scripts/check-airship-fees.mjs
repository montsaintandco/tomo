// 구매대행 2단계 요금 숫자가 에어쉽 레포와 같은지 대조한다(다르면 exit 1).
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
if (bad) { console.error(`FAIL ${bad}건 — 에어쉽 값과 다름`); process.exit(1); }
console.log("PASS 에어쉽과 같음");
