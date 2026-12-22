// 외부 마켓 공통 타입 — 소스별 파서가 이 형태로 정규화해 반환
export type MarketSource = "mercari" | "yahoo_auction" | "yahoo_flea" | "daangn" | "joongna";

// 공통 검색 필터 (메루카리 필터 참조) — 가격은 소스 통화. 소스가 지원하면 서버에서, 아니면 결과를 받은 뒤 거른다
export type SearchFilters = {
  min?: number; max?: number;
  sort?: "rec" | "new" | "price_asc" | "price_desc";
  cond?: "new" | "used";
  sold?: boolean; // true = 판매완료 포함
  catIds?: number[]; // 메루카리 categoryId(OR). 다른 소스는 무시한다(lib/categories.ts)
  krCat?: number;    // 중고나라 categorySeq·당근 category_id(소스별로 search.ts 가 골라 넣는다)
};

export type MarketItem = {
  source: MarketSource;
  sourceId: string;
  url: string;          // 원 사이트 상품 URL
  title: string;        // 원문 제목 (일본 소스는 ja)
  titleTranslated?: string; // 뷰어 언어 번역 제목 (홈 인기 섹션에서 채움, 실패 시 없음)
  price: number;        // 원 통화 정수. 즉시구매가 있으면 그 값, 없으면 경매 현재가
  currency: "KRW" | "JPY";
  thumb: string;
  soldOut: boolean;
  // 경매 물건은 즉시 확정가가 아니므로 UI에서 구분 표시 (구매대행 견적 기준이 달라짐)
  auction?: boolean;    // true = 입찰 진행형 (price는 현재가, 낙찰가 미확정)
  // 05-roadmap P: 목록·상세 공통 선택 필드(소스가 주면 채운다)
  shippingIncluded?: boolean; // 판매자 배송비 부담(送料込み)
  likes?: number;
  condition?: string;
  sellerRating?: string; // 원본 마켓의 판매자 평가 요약 ("좋아요 115 · 100%", "★4.8" 등)
  sellerSales?: number;
  shipFrom?: string;
  unbuyable?: string;   // 살 수 없는 출품 사유(専用·取り置き 등). 있으면 구매 버튼을 막는다
};

// 경매 진행 정보(M0, docs/aaa/15). 상세에서만 채운다. price = 지금 표시 가격(입찰 0건이면 시작가), endsAt = 마켓이 준 마감(ISO)
export type MarketAuctionInfo = {
  price: number; bids: number; startPrice: number; endsAt: string | null;
  state: string;   // 원본 상태값(메루카리 STATE_NO_BID·STATE_ONGOING 등)
  open: boolean;   // 입찰을 받는 중(판매 중 + 진행 상태)
};

// 옵션(메루카리 Shops variants, 2026-12-04 실측). name = 원문 라벨(displayName + size), price = 그 옵션 가격(마켓이 옵션별 가격을 안 주면 상품 가격).
// external_items.variants(jsonb, 0062)에도 같은 모양으로 저장한다 — DB 의 주문 금액·재고 판정(cart_line_price)이 이 칸을 읽는다
export type MarketVariant = { id: string; name: string; price: number; stock: number; sold: boolean };

export type MarketItemDetail = MarketItem & {
  auctionInfo?: MarketAuctionInfo;
  variants?: MarketVariant[]; // 둘 이상일 때만 채운다(고를 옵션). 하나짜리·옵션 없는 상품은 비운다
  description: string;
  images: string[];
  sellerName: string;
  condition: string;    // 상품 상태 표기 (소스 원문) — 상세에서는 필수
  extra: Record<string, string>; // 배송부담·지역 등 소스별 부가정보 (표시용)
  // 원본 페이지가 주는 맥락 — 있으면 상세에 그대로 보여준다 (당근·중고나라·메루카리 공통 형태)
  region?: string;      // 거래 동네
  category?: string;    // 원본 카테고리 경로
  postedAt?: string;    // ISO 게시(끌올) 시각
  sellerTemp?: number;  // 매너온도 등 판매자 신뢰 지표 (소스 단위 그대로)
  counts?: { views?: number; favorites?: number; chats?: number; bids?: number };
  tradeTags?: string[]; // 직거래·택배·새상품·안전결제 같은 원본 라벨
  // sellerRating 은 MarketItem 의 선택 필드를 쓴다
  sellerUrl?: string;    // 원본 마켓 판매자 페이지 (다른 상품 더 보기 링크)
  sellerItems?: MarketItem[]; // 판매자의 다른 판매중 상품 (최대 8)
};

export const SOURCE_LABEL: Record<MarketSource, string> = {
  mercari: "메루카리",
  yahoo_auction: "야후옥션",
  yahoo_flea: "야후 플리마",
  daangn: "당근마켓",
  joongna: "중고나라",
};

// 실파싱 가능 소스. 일본은 API/마크업, 한국은 JSON-LD(당근)·카드 마크업(중고나라)
// 야후옥션은 잠정 중단(2026-09-07): 입찰형 경매는 정액 중고거래인 TOMO와 성격이 달라 제외. 재개하려면 배열에 "yahoo_auction" 추가
export const LIVE_SOURCES: MarketSource[] = ["mercari", "yahoo_flea", "daangn", "joongna"];
// 키워드 검색·추천에 쓰는 소스. 당근은 2026-12-22 부터 검색 요청에만 확인 절차(WAF)를 걸어 뺐다(Ren 승인). 상세·주소 붙여넣기·결제 전 확인은 그대로 된다.
// 되살리기: 점검이 market_health:daangn_search:recovered 를 알리면 filter 를 지운다
export const SEARCH_SOURCES: MarketSource[] = LIVE_SOURCES.filter((s) => s !== "daangn");

// 소스별 취급 통화 — 검색어 번역 방향과 대행 견적 통화를 정한다
export const SOURCE_CURRENCY: Record<MarketSource, "KRW" | "JPY"> = {
  mercari: "JPY", yahoo_auction: "JPY", yahoo_flea: "JPY", daangn: "KRW", joongna: "KRW",
};

// 상세를 열 수 있는 번호 형식 — 목록(검색·홈·비슷한 상품)은 이 형식인 것만 내보낸다(search.ts·trending.ts·home/data.ts 가 visibleItems 로 거른다).
// 「목록엔 나가는데 상세는 못 읽는」 번호(2026-12-03 메루카리 Shops)를 구조로 막는 자리. 새 형식을 읽게 되면 여기와 파서를 같이 고친다
export const DETAIL_ID: Record<MarketSource, RegExp> = {
  mercari: /^(?:m\d+|[A-Za-z0-9]{16,32})$/, // 일반 m+숫자 · Shops 영숫자 22자
  yahoo_auction: /^[a-z]\d+$/i,
  yahoo_flea: /^[a-z]\d{6,}$/i,
  daangn: /^[a-z0-9]{1,64}$/i,
  joongna: /^\d{1,20}$/,
};
export const detailIdOk = (source: MarketSource, id: string) => !!DETAIL_ID[source]?.test(id);

/** 목록에서 상세를 못 여는 항목을 뺀다 — 목록과 상세가 어긋나는 사고(2026-12-03 Shops)의 안전망 */
export const visibleItems = <T extends { source: MarketSource; sourceId: string }>(items: T[]): T[] => items.filter((i) => detailIdOk(i.source, i.sourceId));
