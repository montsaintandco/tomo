// 일본 마켓 구매대행 2단계 요금(Ren 12/08 「요금 ㄱ」) — 에어쉽과 같은 숫자. 고객 한국(원화) 주문만, proxy_orders.fee_model = 'v2'.
//   1차(주문 때): 상품가(+ 판매자가 받는 일본 국내 배송비) — DB create_proxy_order
//   2차(일본 센터 입고·무게 측정 뒤): 구매대행료 품목당 + 송금 수수료 판매처 묶음당 + 국제배송비(무게 구간 × 가산, 10엔 올림)
// 숫자는 전부 에어쉽 레포에서 옮겼다. 바꾸려면 에어쉽을 먼저 바꾸고 여기를 맞춘다 — scripts/check-airship-fees.mjs 가 두 레포를 대조한다.
// 고객 화면에는 최종 금액(고객가)만 낸다. 원가·가산율·환율 가산 숫자는 어떤 문구에도 넣지 않는다.

/** 품목당 구매대행료(엔). 출처: airship src/lib/negotiation.ts PURCHASE_FEE_JPY (= src/lib/money.ts MONEY_DEFAULTS.purchase_fee_jpy) */
export const PURCHASE_FEE_JPY = 300;
/** 송금 수수료(엔) — 판매처 묶음 합계가 경계 미만이면 LOW, 이상이면 HIGH. 출처: airship src/lib/negotiation.ts JP_REMIT_CUTOFF_JPY·jpRemitFeeJpy (money.ts remit_fee_low_jpy·remit_fee_high_jpy) */
export const JP_REMIT_CUTOFF_JPY = 25000;
export const REMIT_FEE_LOW_JPY = 180;
export const REMIT_FEE_HIGH_JPY = 250;
export function jpRemitFeeJpy(amount: number): number {
  return amount < JP_REMIT_CUTOFF_JPY ? REMIT_FEE_LOW_JPY : REMIT_FEE_HIGH_JPY;
}
/** 엔→원 결제 환율 가산. TOMO JPY_KRW(lib/fx-refresh.ts FX_MARKUP)가 이미 이 값으로 가산돼 있다. 출처: airship src/lib/negotiation.ts NEGO_FX_SPREAD_JPY */
export const NEGO_FX_SPREAD_JPY = 0.06;

/** 일본 항공(특송) 가산율(%). 출처: airship src/lib/jp-express-brackets.ts JP_AIR_MARKUP_PCT */
export const JP_AIR_MARKUP_PCT = 10;
/** 원가 → 고객가, step 단위 올림. 출처: airship src/lib/rate-markup.ts customerPrice */
export function customerPrice(cost: number, markupPct: number | undefined, step = 10): number {
  const pct = Number(markupPct) || 0;
  if (pct <= 0) return cost;
  return Math.ceil((cost * (100 + pct)) / (100 * step)) * step;
}
/** [무게 상한(g), 원가(엔)] — 출처: airship src/lib/jp-express-brackets.ts JP_EXPRESS_BRACKETS(재팬비즈 특송 한국, 2026-11-26) */
export const JP_EXPRESS_BRACKETS: [number, number][] = [
  [300, 995], [500, 1107], [800, 1362], [900, 1413], [1000, 1524], [1250, 1624], [1500, 1711], [1750, 1911],
  [2000, 2298], [2500, 2685], [3000, 2872], [3500, 3059], [4000, 3446], [4500, 3733], [5000, 4020], [5500, 4407],
  [6000, 4594], [6500, 4881], [7000, 5168], [7500, 5455], [8000, 5742], [8500, 6029], [9000, 6316], [9500, 6603],
  [10000, 6890], [11000, 7364], [12000, 7838], [13000, 8312], [14000, 8886], [15000, 9460], [16000, 10084], [17000, 10858],
  [18000, 11732], [19000, 12506], [20000, 13080], [21000, 13654], [22000, 14228], [23000, 14802], [24000, 15376], [25000, 15950],
  [26000, 16524], [27000, 17098], [28000, 17672], [29000, 18246], [30000, 18820], [31000, 19394], [32000, 19968], [33000, 20542],
  [34000, 21116], [35000, 21690], [36000, 22264], [37000, 22838], [38000, 23412], [39000, 23986], [40000, 24560], [41000, 25134],
  [42000, 25708], [43000, 26282], [44000, 26856], [45000, 27430], [46000, 28004], [47000, 28578], [48000, 29152], [49000, 29726],
  [50000, 30300], [51000, 30874], [52000, 31448], [53000, 32022], [54000, 32596], [55000, 33170], [56000, 33744], [57000, 34318],
  [58000, 34892], [59000, 35466], [60000, 36040], [61000, 36614], [62000, 37188], [63000, 37762], [64000, 38336], [65000, 38910],
  [66000, 39484], [67000, 40058], [68000, 40632], [69000, 41206], [70000, 41780], [71000, 42354], [72000, 42928], [73000, 43502],
  [74000, 44076], [75000, 44650], [76000, 45224], [77000, 45798], [78000, 46372], [79000, 46946], [80000, 47520], [81000, 48094],
  [82000, 48668], [83000, 49242], [84000, 49816], [85000, 50390], [86000, 50964], [87000, 51538], [88000, 52112], [89000, 52686],
  [90000, 53260], [91000, 53834], [92000, 54408], [93000, 54982], [94000, 55556], [95000, 56130], [96000, 56704], [97000, 57278],
  [98000, 57852], [99000, 58426], [100000, 59000], [105000, 61870], [110000, 64740], [115000, 67610], [120000, 70480], [125000, 73350],
  [130000, 76220], [135000, 79090], [140000, 81960], [145000, 84830], [150000, 87700], [155000, 90570], [160000, 93440], [165000, 96310],
  [170000, 99180], [175000, 102050], [180000, 104920], [185000, 107790], [190000, 110660], [195000, 113530], [200000, 116400], [205000, 119270],
  [210000, 122140], [215000, 125010], [220000, 127880], [225000, 130750], [230000, 133620], [235000, 136490], [240000, 139360], [245000, 142230],
  [250000, 145100], [255000, 147970], [260000, 150840], [265000, 153710], [270000, 156580], [275000, 159450], [280000, 162320], [285000, 165190],
  [290000, 168060], [295000, 170930], [300000, 173800], [305000, 176670], [310000, 179540], [315000, 182410], [320000, 185280], [325000, 188150],
  [330000, 191020], [335000, 193890], [340000, 196760], [345000, 199630], [350000, 202500], [355000, 205370], [360000, 208240], [365000, 211110],
  [370000, 213980], [375000, 216850], [380000, 219720], [385000, 222590], [390000, 225460], [395000, 228330], [400000, 231200],
];
/** 무게(g) → 고객 국제배송비(엔). 표 밖(0 이하·400kg 초과)이면 null. 출처: airship jpAirFeeJpy */
export function jpAirFeeJpy(grams: number): number | null {
  if (!(grams > 0)) return null;
  const hit = JP_EXPRESS_BRACKETS.find(([maxG]) => grams <= maxG);
  return hit ? customerPrice(hit[1], JP_AIR_MARKUP_PCT) : null;
}

// 판매처 묶음 규칙(airship src/lib/jp-fee.ts jpFees 의 flea 규칙): 플리마켓(메루카리·야후 플리마·야후옥션)은 상품마다 한 묶음,
// 그 밖의 쇼핑몰은 같은 판매처끼리 한 묶음. TOMO 의 지금 마켓은 전부 플리마켓이라 송금 수수료는 상품마다 붙는다.
export const FLEA_SOURCES = ["mercari", "yahoo_flea", "yahoo_auction"] as const;
export type SettleItem = { price: number; source?: string | null; seller?: string | null };
export type SettleFees = { purchase: number; remit: number; ship: number | null; total: number | null; items: number; groups: number };

/** 2차 결제 금액(엔) — 어드민 미리 채움용. ship/total 은 무게가 표 밖이면 null(직접 입력) */
export function proxySettleFees(items: SettleItem[], grams: number): SettleFees {
  const groups = new Map<string, number>();
  items.forEach((i, idx) => {
    const flea = !i.source || (FLEA_SOURCES as readonly string[]).includes(i.source);
    const key = !flea && i.seller?.trim() ? `${i.source}|${i.seller.trim()}` : `#${idx}`;
    groups.set(key, (groups.get(key) ?? 0) + (Number(i.price) || 0));
  });
  const purchase = items.length * PURCHASE_FEE_JPY;
  const remit = [...groups.values()].reduce((s, a) => s + jpRemitFeeJpy(a), 0);
  const ship = jpAirFeeJpy(grams);
  return { purchase, remit, ship, total: ship == null ? null : purchase + remit + ship, items: items.length, groups: groups.size };
}

/** 2차 결제 원화 = 엔 합계 × 결제 시점 JPY_KRW(이미 가산 포함), 원 단위 반올림. lib/stripe krwAmount 와 같은 계산 */
export const settleKrw = (totalJpy: number, jpyKrw: number): number => Math.round(totalJpy * jpyKrw);
