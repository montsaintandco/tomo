import { SITE_URL } from "@/lib/site";
import { company } from "@/lib/company";
import { CUSTOMS_FREE_LIMIT, CUSTOMS_RATE_ABOVE, CUSTOMS_RATE_BELOW, PROXY_SHIPPING_ESTIMATE_JPY } from "@/lib/fees";
import { PURCHASE_FEE_JPY, REMIT_FEE_LOW_JPY, REMIT_FEE_HIGH_JPY, JP_REMIT_CUTOFF_JPY, jpAirFeeJpy } from "@/lib/proxy-fees";
import { t } from "@/lib/i18n";
import { getFeePromo, feeTextWithPromo } from "@/lib/fee-promo";
import { auctionEnabled } from "@/lib/auction";
import { marketBidEnabled } from "@/lib/market-bid";

// 자체 상품 경매 요약(기능이 켜졌을 때만). 규칙 정본: docs/aaa/14 A절, 화면 문구: lib/help-faq
const AUCTION_SECTION = `## Auctions (경매 / オークション)
- 판매자는 상품을 「바로 판매」 또는 「경매」(1·3·5·7일)로 올린다. 경매는 택배 거래만, 가격 제안 없음.
- 입찰: 상한가 입찰 한 가지. 상한까지 필요한 만큼만 자동으로 올라가고 상한가는 비공개. 같은 금액이면 먼저 넣은 사람이 1등. 입찰은 취소할 수 없고, 입찰 단계에서는 돈이 나가지 않는다.
- 마감 5분 안에 현재가가 오르면 마감이 5분 늦어난다.
- 낙찰 뒤 48시간 안에 결제(낙찰가 + 국제 거래면 국제 배송비). 미결제면 낙찰 취소·경고 1회, 90일 안 2회면 30일 입찰 제한, 3회면 입찰 정지.
- 수수료는 일반 판매와 같다(판매자 낙찰가의 10%). 결제 뒤 배송·정산은 일반 에스크로 거래와 같다.
- Seller-listed auctions: proxy (max) bidding only, 5-minute extension when the price rises in the last 5 minutes, payment within 48 hours after winning, unpaid wins get a strike (2 in 90 days = 30-day bid ban, 3 = bidding suspended), shipping only, bids cannot be cancelled, same 10% seller fee.
- 自社出品オークション: 上限額入札のみ、終了5分前以内の価格上昇で5分延長、落札後48時間以内に支払い、未払いは警告(90日以内2回で30日入札制限、3回で停止)、配送取引のみ、入札取消不可、手数料は通常と同じ。
${marketBidEnabled() ? "- 해외 마켓 경매: 메루카리 경매는 입찰 대행(아래 Mercari auction bidding), 야후옥션 경매는 구매대행하지 않는다(구경만)." : "- 해외 마켓(메루카리·야후옥션) 경매 상품은 구매대행하지 않는다(구경만)."}

`;

// 메루카리 경매 입찰 대행 요약(플래그가 켜졌을 때만). 규칙 정본: docs/aaa/15, 화면 문구: lib/help-faq MARKET_BID_FAQ
const MARKET_BID_SECTION = `## Mercari auction bidding (메루카리 경매 입찰 대행 / メルカリオークション入札代行)
- 한국 회원이 메루카리 경매 상품 화면에서 최대 입찰가(30,000엔까지)를 넣고 신청하면 TOMO 계정으로 대신 입찰한다. 입찰은 마감 직전(약 2분 전)에 넣고, 입찰이 아직 없는 상품은 신청을 받은 뒤 바로 첫 입찰을 넣는다. 일본 내 송료 포함(送料込み) 출품만, 마감 4일 전부터 마감 3시간 전까지, 진행 중 신청은 한 사람당 1건. 신청을 받지 않는 동안에는 상품 화면에 「지금은 입찰 신청을 받지 않아요」가 보인다.
- 신청 때는 카드 승인만 한다(청구 없음, 카드만). 낙찰되면 TOMO 가 메루카리에서 낙찰을 확인한 뒤 낙찰가 기준 실제 금액(상품가·국제 배송비·통관 예상)만 한 번 결제하고 최대 결제액을 넘지 않는다. 유찰·입찰 못 함·입찰 전 취소면 승인을 취소한다(청구 없음).
- 고객 취소는 입찰 준비가 끝나기 전(보통 신청 뒤 몇 분 안)이고 마감 30분 전까지다. 낙찰은 보장하지 않는다. 낙찰되면 일반 구매대행 주문으로 이어진다.
- Mercari auctions: Korean members set a max bid (up to 30,000 JPY) and TOMO bids on their behalf from its own account, shortly before the end (about 2 minutes before; listings with no bids yet get the first bid right after the request). Card authorization only at request; charged only after TOMO confirms the win on Mercari (never above the authorized maximum); authorization released if lost. Shipping-included listings only, requests from 4 days to 3 hours before the end, one open request per member, cancellable only until bid preparation completes (usually within minutes of the request) and no later than 30 minutes before the end, winning not guaranteed. While requests are paused the item page says so. Yahoo! Auctions: browse only.

`;
// llms.txt — AI 검색 엔진용 서비스 요약. 사실만, 화면(/guide·/help·/about)과 같은 수치·문장. 숫자는 lib/fees 상수, 사업자 정보는 env가 있을 때만
export const revalidate = 3600;   // 0072 수수료 0% 기간 문장이 fee_promo 를 따라가게(1시간)

const pct = (r: number) => `${Math.round(r * 100)}%`;

export async function GET() {
  const promo = await getFeePromo();
  const op = company.name
    ? `- 운영사 / 運営会社: ${company.name}${company.bizNo ? ` (사업자등록번호 ${company.bizNo})` : ""}${company.address ? `, ${company.address}` : ""}${company.email ? `, ${company.email}` : ""}\n- ${company.name}는 구매대행 서비스 에어쉽(AirShip, https://airship.click)도 운영한다.`
    : "";
  const body = `# TOMO (토모 / トモ)

> 한국과 일본을 잇는 중고거래 플랫폼. 한국 사용자는 메루카리·Yahoo!フリマ 상품을, 일본 사용자는 당근마켓·중고나라 상품을 구매대행으로 받고, 양국 사용자끼리 에스크로로 직거래한다.
> Korea–Japan cross-border secondhand marketplace: proxy purchasing from Mercari / Yahoo! Flea (for Korean buyers) and Daangn / Joongna (for Japanese buyers), plus escrow-protected direct trades between users.

## Service
- 운영 주소 / Site: ${SITE_URL}
${op}
- 결제 / Payment: Stripe. 구매대행은 주문 시 1회 결제, 직거래는 에스크로 결제.
- 언어 / Languages: 한국어(기본), 日本語(${SITE_URL}/?lang=ja)

## What TOMO does
- 구매대행(한국 고객 → 일본 마켓): 상품 링크를 붙여넣거나 검색 → 1차 결제(상품가) → TOMO가 현지 구매 → 일본 센터 검수·무게 측정 → 2차 결제(국제배송비·구매대행 수수료·송금 수수료) → 국제배송 → 국내 택배. 결제 후 약 10~18일.
- 일본에서 당근·중고나라 상품 사기: 거주 국가를 일본(JP)으로 두고 검색하거나 상품 주소를 붙여넣는다 → 엔화로 1회 결제 → 한국 센터 검수 → 일본으로 배송.
- 직거래: 양국 사용자가 올린 상품을 에스크로로 결제하고, 국제 거래는 팔린 뒤(결제 확인 뒤 판매자가 고른 「발송까지」 기간 안에) 판매자가 자기 나라 센터(한국 판매자 = 한국 센터, 일본 판매자 = 일본 센터)로 국내 택배를 보내고, 센터 검수를 거쳐 TOMO가 국제배송. 센터로 미리 보내는 위탁 판매는 없다. 여행 중 현지에서 직접 받는 "여행 직거래"도 가능.
- 채팅 자동번역: 한국어·일본어 대화가 서로의 언어로 전달된다.

## Fees
- 구매대행(한국 고객 → 일본 마켓, 2단계): 1차 = 상품 가격. 2차(일본 센터 입고 뒤) = 구매대행 수수료 상품당 ${PURCHASE_FEE_JPY}엔 + 송금 수수료 상품마다 ${REMIT_FEE_LOW_JPY}엔(상품 금액 ${JP_REMIT_CUTOFF_JPY.toLocaleString()}엔 이상 ${REMIT_FEE_HIGH_JPY}엔) + 국제배송비(실제 무게 구간 요금, 예 1kg ${(jpAirFeeJpy(1000) ?? 0).toLocaleString()}엔). 엔화 금액을 결제 시점 환율로 원화 결제. 2차 결제 뒤 발송.
- 구매대행(일본 고객 → 한국 마켓): 별도 대행 수수료 항목 없음. 결제 항목은 상품 가격, 국제 배송비, 통관·관세 세 가지(주문 시 1회).
- 현지 유통비: ${t("ko", "seo.fee.localShip")}
- 일본 고객 국제 배송비: 주문당 1회 약 ${PROXY_SHIPPING_ESTIMATE_JPY.toLocaleString()}엔.
- 일본 고객 통관·관세: 면세 한도(JPY ${CUSTOMS_FREE_LIMIT.JPY.toLocaleString()}) 이하면 상품가의 ${pct(CUSTOMS_RATE_BELOW)}, 초과 시 세금 + ${pct(CUSTOMS_RATE_ABOVE)}. 받을 때 추가 청구 없음.
- 한국 고객 일본 마켓 주문은 상품 합계가 KRW ${CUSTOMS_FREE_LIMIT.KRW.toLocaleString()} 이하일 때 바로 주문, 넘으면 결제 전 견적.
- 직거래: ${feeTextWithPromo("ko", promo)}
- 직거래 국제 배송비: 한국 → 일본은 판매자가 고른 포장 후 무게 구간 금액(예: 1kg 이하 9,260원, 부피무게 = 가로×세로×높이 cm ÷ 6000 중 큰 값), 일본 → 한국은 900엔. 센터 실측이 더 무거우면 차액은 판매자 정산에서 뺀다(구매자 추가 청구 없음).
- 통관 예치금: 한국 → 일본 직거래에서 상품가 16,666엔 이상이면 상품가의 10%를 결제에 포함하고, 실제 세금과 정산해 남으면 환불한다(모자라도 추가 청구 없음). 판매자 정산·수수료에는 넣지 않는다.
- 直接取引 (日本語): ${feeTextWithPromo("ja", promo)}
- 환율은 결제 시점 기준.

${auctionEnabled() ? AUCTION_SECTION : ""}${marketBidEnabled() ? MARKET_BID_SECTION : ""}## Shipping
- 결제 후 약 10~18일: 판매자 발송 4~7일, 센터 검수 1~2일, 국제배송·통관 4~7일.
- 검수 센터: 한국 센터(한국 상품), 일본 센터(일본 상품).

## Trust
- 에스크로: 구매자가 받고 확인하기 전까지 대금 보관. 판매처 취소 시 전액 환불.
- 센터 검수: 한국·일본 센터에서 파손·오배송·수량을 확인한 뒤 국제배송.

## Pages
- ${SITE_URL}/ — 홈 (양국 인기 상품)
- ${SITE_URL}/guide — 구매대행 안내 (비용·총액 예시·절차·FAQ)
- ${SITE_URL}/global — 해외 마켓 통합 검색
- ${SITE_URL}/categories — 카테고리
- ${SITE_URL}/about — 서비스·운영사 소개
- ${SITE_URL}/help — 고객센터 FAQ
- ${SITE_URL}/travel — 여행 직거래
- ${SITE_URL}/refund — 취소·환불 정책
- ${SITE_URL}/terms — 이용약관
- ${SITE_URL}/privacy — 개인정보처리방침
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=86400" } });
}
