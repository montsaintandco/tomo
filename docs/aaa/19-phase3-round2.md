# 19. 솔루션 3단계 2차(어려운 묶음) — 설계

작성 2026-12-03. 설계만 담는다. 코드·DB 는 고치지 않았다.
기준: 에어쉽 `origin/migrate-vercel`. 읽는 동안 원격이 `23a98701` → `04ae49d6` 으로 움직였다. 모든 값은 `git show`·`git grep` 으로 파일에서 읽었다.
**운영 DB 의 실제 값·함수 정의·`cron.job`·Vault·Stripe 는 읽지 않았다.** 그 항목은 전부 「확인 못 함」이다(맨 아래 목록).
배경: 13번 로드맵 3단계, 18번 고정값 목록(1차 결과 포함), 에어쉽 `docs/new-site-deploy.md`.

## 0. 추천 요약

2차는 「에어쉽 돈 경로를 가장 적게 건드리는 순서」로 한다. 먼저 **기준선**(운영 DB 정의·값 스냅샷, 수동 검사 36개를 CI 에 넣기)과 **로컬 리허설 장치**(마이그레이션 전부 재생 + 금지 문자열 검사)를 만든다. 그 다음 돈과 무관한 묶음(도메인 호출, AI·메일·문구, 기능 스위치, 약관 본문, 거래처 목록, Stripe 가격 id)을 옮긴다. 돈 규칙 13쌍은 **5쌍만 옮기고 8쌍은 건드리지 않는다.** 옮기는 것도 「행이 없으면 지금 값」으로 만들고 에어쉽 DB 에는 행을 넣지 않아서, 에어쉽·요루의 계산 경로가 같은 숫자를 내는 것을 전후 표본 비교로 증명한다. 환율 가산 값과 멤버 회비는 맨 마지막 별도 트랙이고 Ren 이 따로 승인할 때만 한다. 그 전까지 외부 고객사 사이트는 멤버십·경매·협상을 기능 스위치로 끈 채 시작한다. 입찰 워커 계정 분리는 3차로 미룬다.

원칙 4가지

| # | 원칙 | 이유 |
|---|---|---|
| 1 | 설정이 없으면 지금 값. 에어쉽·요루 DB 에는 돈 설정 행을 넣지 않는다 | 「1원도 안 바뀜」을 「행 0건 + 같은 리터럴」로 증명할 수 있다 |
| 2 | 외부 고객사 배포(`DEFAULT_SITE_KEY` 가 `airship` 이 아님)는 필수 설정이 비면 그 기능을 닫는다. 에어쉽 값으로 메우지 않는다 | 남의 요금·남의 주소·남의 이름으로 나가는 사고를 막는다(13번 4.1 「시작 검사」) |
| 3 | 적용된 마이그레이션은 고치지 않는다. 새 마이그레이션으로 함수만 교체한다. 교체 전 운영 정의를 `pg_get_functiondef` 로 읽어 파일과 같은지 먼저 본다 | 파일과 운영이 다르면 「최소 변경」이 다른 변경을 덮는다 |
| 4 | 한 트랙 = 한 가지 종류의 변경. 돈 트랙과 문구 트랙을 한 배포에 섞지 않는다 | 사고가 나면 어느 변경인지 바로 가려진다 |

## A. 돈 규칙 13쌍의 정본

### A.1 쌍별 사실과 판정

「같음」은 저장소 파일끼리 비교한 결과다. 운영 DB 값과의 일치는 확인 못 했다.

| # | 규칙 | TS 쪽 | SQL 쪽(파일의 최신 정의) | 같음 | 실제 청구를 정하는 쪽 | 고객사별 | 판정 |
|---|---|---|---|---|---|---|---|
| 1 | 웰컴 바우처 ₩3,000 | `negotiation.ts` `WELCOME_VOUCHER_KRW = 3000`(가입 혜택 문구·FAQ) | `grant_welcome_voucher()` 와 가입 보상 함수의 리터럴 `3000`(`20261203150000` 2곳, `20261203120000`), 잠금 키 `hashtextextended(…, 3000)`, 통계 `20261105290000` 의 `delta_krw = 3000` 판별 | 같음 | SQL(트리거가 지급) | 다름 | **옮김(묶음 2)** |
| 2 | 멤버 회비 ¥3,900 | `NEGO_SUB_PRICE_JPY = 3900`(서버가 원화 계산, Stripe 가격 금액) | `_membership_check_amount` 의 `_price constant 3900`, `pay_membership_voucher`·`request_membership_bank` 의 insert 리터럴 `3900`(`20261019180000`) | 같음 | 바우처·계좌 = TS 가 계산하고 SQL 이 ±₩1 로 다시 확인(둘이 다르면 결제 실패, 과청구 아님). 카드 = Stripe 가격 | 다름 | **미룸(묶음 5, 별도 승인)** |
| 3 | 연장 창 14일 | `membership-pay.ts` `MEMBERSHIP_RENEW_WINDOW_DAYS = 14`(미리보기) | `_membership_eligible` `interval '14 days'`(`20261009230000`) | 같음 | SQL | 같아도 됨 | **안 건드림** |
| 4 | 계좌 회비 보류 7일 | `MEMBERSHIP_BANK_HOLD_DAYS = 7`(안내) | `request_membership_bank` `interval '7 days'`(`20261019180000:144`) | 같음 | SQL | 같아도 됨 | **안 건드림** |
| 5 | 협상 보증금 10% | `NEGO_DEPOSIT_RATE = 0.1`(화면 예상액) | `_negreq_deposit_calc` 의 `_bid_deposit_krw(new.price_jpy, 10)`(`20261015170000`). 경매 보증금은 등급표 칸 `deposit_pct`(이미 DB) | 같음 | SQL(트리거) | 다름 | **옮김(묶음 2)** |
| 6 | 엔 환율 가산 6% | `NEGO_FX_SPREAD_JPY = 0.06`, 위안 `NEGO_FX_SPREAD = 0.06`. 화면·`payable.server.ts`·`checkout-pricing.ts`·어드민 정산이 본다 | **SQL 에 숫자가 없다.** `/api/fx-rate` 가 가산한 값을 `fx_rates.krw_per_unit` 에 적고, SQL(보증금·낙찰가·회비 ±3% 대조)이 그 표를 읽는다. 옛 주석 `×1.03` 은 주석뿐이다 | 쌍 아님(TS 단일 + 파생 저장값) | TS(서버) | 다름(마진) | **미룸(묶음 5, 별도 승인)** |
| 7 | 바우처 보너스 3% | `voucher-bonus.ts` `LEGACY_CHARGE_BONUS_RATE = 0.03`(회수 한도 안내) | `_voucher_charge_bonus`(`20261013120100`), `request_voucher_refund`(`20261127180000:309`) 의 `_rate numeric := 0.03` | 같음 | SQL | 해당 없음(10/13 폐지, 옛 지급분 회수용) | **안 건드림** |
| 8 | 고정 수수료 ¥485 | `SERVICE_FEE_JPY = 300 + 185`. 일본은 `PURCHASE_FEE_JPY 300` + 송금 `jpRemitFeeJpy` 180/250, 협상 3.5%/2%. 어드민 2차 정산 폼·`cn-fee.ts` 가 자동으로 채운다 | **계산하는 SQL 이 없다.** `20260915220000` 은 칸 설명 주석뿐이다 | 쌍 아님(TS 단일) | TS + 직원이 저장한 정산 금액(주문 행에 남는다) | 다름 | **옮김(묶음 3)** |
| 9 | 박스 가산 ¥299·무료 보관 30일 | `ops-settings.ts` `DEFAULT_WAREHOUSE`(DB 를 못 읽을 때만) | 시드 `ops_settings.warehouse`(`20260919250000:34`), SQL 기본 30(`20260919270000`, `20261202150000:32`) | 같음 | DB 행(`loadOps`: DB 칸 > 코드 기본) | 다름 | **안 건드림**(이미 설정. 새 DB 는 화면에서 수정) |
| 10 | 로토스 발송자 | `DEFAULT_LOTOS_SENDER`(S & T, 富里, `agencySite` airship.click) | 시드 `20260919250000:34-40` | 같음 | DB 행 | 다름 | **코드 안 건드림 + 시작 검사**(값이 시드 그대로면 송장 양식 내보내기를 닫는다) |
| 11 | 지연 기준 | `admin-aging.ts` `DEFAULT_AGING`(10개 값) | `_aging_threshold` 기본값(`20261015090000:98`), 설정 `ops_settings.aging_thresholds` | 같음(10개 대조) | SQL(`_admin_late_rows`) | 같아도 됨 | **안 건드림** |
| 12 | JP 항공 구간표 | `jp-express-brackets.ts` 175구간(11/26 갱신: 300g ¥995, 500g ¥1,107, 800g ¥1,362, 900g ¥1,413 …) | 시드 `shipping_rate_settings` `JP:air`(`20260728140000:17`): 300g ¥990, 500g ¥1,100, 800g ¥1,350, 900g ¥1,400 … 이후 `JP:air` 를 고친 마이그레이션은 없다 | **다름(파일 기준)** | DB 행 > 코드 기본. 단 `jp-topic-cost.ts`·`mall-guide.ts` 는 TS 표를 직접 쓴다(예상비 표시) | 다름(운송사 계약) | **에어쉽 안 건드림. 먼저 운영 행을 읽어 대조**(A.5) |
| 13 | 관세율 9행 | `import-tax.ts` `DEFAULT_DUTY_CATEGORIES` 9행(DB 실패 시) | 시드 `hs_duty_rates` 9행(`20260626120000`). 화장품 0.065 는 대조했다. 나머지 8행은 행 수만 셌다 | 행 수 같음 | DB 행(계산기 화면) | 공통 | **안 건드림** |

읽을 때 주의할 점
- 6번과 8번은 「TS ↔ SQL 쌍」이 아니다. TS 한 곳이 정본이고 SQL 은 저장된 결과만 읽는다. 18번 목록의 「쌍 13」 가운데 이 둘은 분류가 달랐다.
- 12번은 13쌍 중 유일하게 파일끼리 값이 다르다. 운영 DB 행이 어느 쪽인지에 따라 지금 고객 견적 화면과 예상비 화면의 금액이 다를 수 있다. 추측이다. 운영 행을 읽기 전에는 판정하지 않는다.
- 대조 검사는 이미 있다(`voucher-bonus.check.ts`, `negotiation-deposit.check.ts`, `membership-pay.check.ts`, `admin-aging.check.ts` 등 마이그레이션 파일을 읽는 검사 36개). 그런데 `package.json` 에 검사 스크립트가 없고 CI(`server-image.yml`)는 `npm run build` 만 돌린다. 지금은 손으로 돌릴 때만 잡힌다.

### A.2 정본을 어디에 둘까 — 대안 비교

| 대안 | 내용 | 좋은 점 | 사고 가능성 |
|---|---|---|---|
| 가. DB 설정 1곳 | `ops_settings` 에 키 `money` 한 행(jsonb). SQL 함수는 작은 읽기 함수로 값을 읽고, 서버 TS 는 요청마다 읽는다. 화면에는 공개해도 되는 값만 서버가 골라 내려 준다 | 트리거(웰컴·보증금)도 같은 값을 본다. 배포와 DB 가 어긋날 수 없다. 변경 기록이 남는다(`zz_cfg_log`) | 읽기 함수가 틀리면 모든 사이트가 같이 틀린다 → 「행 없음 = 지금 리터럴」과 전후 표본 비교로 막는다 |
| 나. TS 상수가 정본, SQL 은 인자로 받기 | 서버가 금액·요율을 RPC 인자로 넘긴다 | SQL 수정이 작다 | 트리거는 인자를 못 받는다(웰컴·보증금 불가). 인자를 믿는 SQL 은 지금의 「DB 가 다시 확인」 방어를 잃는다 |
| 다. 배포 env | 배포마다 env 로 값 지정 | TS 만 고치면 된다 | SQL 리터럴은 그대로 남는다. 배포 env 와 DB 가 다른 값이 될 수 있다(회비: TS 4,900 / SQL 3,900 → 결제 전부 실패) |

**추천: 가.** 새 표를 만들지 않고 `ops_settings` 를 쓴다(관리자 전용 RLS·어드민 화면·변경 기록이 이미 있다). 「나」와 「다」는 지금 있는 이중 확인을 약하게 만든다.

읽기 규칙
- SQL: `public._money_num(_key text, _default numeric)` 한 개. 값이 없거나 숫자가 아니거나 허용 범위 밖이면 `_default`(지금 리터럴). `_aging_threshold` 와 같은 방식이다.
- 서버 TS: 돈 계산 경로는 캐시 없이 요청마다 한 번 읽는다. 화면 표시용만 60초 캐시(지금 `sites` 캐시와 같다).
- 고객 화면: 설정 표를 직접 읽지 못한다(`ops_settings` 는 관리자 전용). 공개해도 되는 값(웰컴 금액, 수수료, 보증금 요율)만 서버가 고른 「공개 요금」 응답에 싣는다. 환율 가산 값은 이 응답에 넣지 않는다.

### A.3 값이 바뀌는 순간(진행 중 결제)

| 경로 | 지금 있는 방어 | 설정화 뒤 |
|---|---|---|
| 멤버십 바우처·계좌 | 화면이 본 금액과 서버 계산이 다르면 409(`expect_mismatch`). 계좌 신청은 신청 시점 금액이 행에 남는다 | 그대로 쓴다. 값 변경 직후 열려 있던 확인 창은 409 로 다시 묻는다 |
| 협상 보증금 | 신청 행에 `deposit_krw` 가 남는다 | 이미 신청한 건은 안 바뀐다 |
| 구매대행 1차·2차 | `payable_krw`·`settlement_payable_krw` 가 저장 시점 값이다(`negotiation.ts` 주석) | 이미 스탬프된 금액은 안 바뀐다. 새 견적부터 새 값 |
| 웰컴 바우처 | 가입 시 1회 지급 | 변경 뒤 가입자부터 새 값 |
| 카드 구독 | Stripe 가격이 금액을 정한다 | 회비 설정과 Stripe 가격이 다르면 결제창을 열지 않는다(E) |

운영 규칙: 돈 설정은 어드민에서 한 번에 한 값만 바꾼다. 바꾼 직후 그 값을 쓰는 화면에서 시험 견적 1건으로 확인한다. 「적용 시작 시각」 예약 기능은 만들지 않는다(쓸 일이 생기면 그때 만든다).

### A.4 고객 화면에 내면 안 되는 값

- 지금 사실: `/api/fx-rate` 는 고시환율만 돌려준다. 가산 값 `0.06` 은 클라이언트 번들 상수에 들어 있다. `estimate.tsx:297` 은 `est.note` 문구에 `{spread}`(= 「6%」)를 넣어 화면에 보여 준다. FAQ 는 숫자 노출을 검사로 막는다(`faq.check.ts`). 견적 계산기 화면만 예외로 숫자를 낸다.
- 설정화 방식: 서버가 「결제 환율」(가산 포함) 하나만 내려 준다. 가산 값 자체는 응답 칸으로 내지 않는다. 클라이언트 번들의 상수는 없앤다.
- 한계: 고시환율은 공개 정보라 결제 환율과 나누면 누구나 계산할 수 있다. 목표는 「설정 응답·`__SITE__`·번들에 숫자 칸으로 나가지 않는다」까지다.
- 검사: 시험 사이트 설정에서 SSR HTML·`__SITE__`·공개 요금 응답에 가산 숫자·키 이름(`spread`)이 0건인지 본다(G 검사에 포함).
- 견적 계산기의 「6%」 문구를 계속 낼지는 Ren 결정이다(I-9).

### A.5 묶음 순서와 「금액 불변」 증명

| 묶음 | 대상 | 변경 | 증명 방법 | 되돌리기 |
|---|---|---|---|---|
| 0 | 13쌍 전부 | 변경 없음. 운영 DB 에서 13쌍 함수 정의·`ops_settings`·`shipping_rate_settings`·`hs_duty_rates` 를 읽어 파일과 대조한다. 수동 검사 36개를 CI 에 넣는다 | 대조표(쌍마다 파일 값 / 운영 값 / 같음) | 해당 없음 |
| 1 | 9·10·11·12·13 | 코드 변경 없음. 새 배포 절차서에 「요금표·창고·발송자·센터 주소 필수」를 넣고 시작 검사로 닫는다 | 에어쉽은 바뀐 파일이 없다 | 해당 없음 |
| 2 | 1 웰컴, 5 보증금 | 새 마이그레이션이 두 함수를 「리터럴 → `_money_num(키, 리터럴)`」로 교체한다. 통계의 `delta_krw = 3000` 판별은 `source = 'welcome'`(이미 있는 칸) 기준으로 바꿀지 따로 판단한다 | ① 롤백 리허설(`BEGIN … ROLLBACK`): 교체 전후로 같은 시험 가입·같은 시험 신청을 넣어 지급액·`deposit_krw` 가 같다 ② 운영 최근 협상 신청 표본 50건의 `price_jpy`·당시 환율로 다시 계산해 저장된 `deposit_krw` 와 같다 ③ `ops_settings` 에 `money` 행이 없다 | 옛 함수 정의를 다시 실행(교체 전 `pg_get_functiondef` 결과를 down 파일로 둔다) |
| 3 | 8 수수료 | TS 상수 → 서버가 읽는 수수료 설정(일본 품목 ¥300, 송금 ¥180/¥250·경계 ¥25,000, 중국 8%, 한국 ₩3,000, 협상 3.5%/2%). 기본값 = 지금 상수 | ① 운영 최근 주문 표본(센터별 30건, 멤버·비멤버·`FEE_AT_SETTLEMENT_SINCE` 전후 포함)의 입력을 전후 빌드의 계산 함수에 넣어 결과가 같다 ② 1차 때 쓴 전후 HTML 비교(요금 안내·FAQ·약관·llms.txt·견적 화면) 차이 0 ③ `stripe-payment.check` 파라미터 동일 | 설정 행을 지운다(기본값 = 지금 값). 코드는 이전 커밋으로 |
| 4 | — | 묶음 2·3 을 시험 사이트에서 다른 값으로 넣고 한 바퀴 돈다(G) | 시험 사이트 금액이 설정대로 나온다. 에어쉽 금액은 그대로다 | — |
| 5 | 2 회비, 6 환율 가산 | **Ren 별도 승인 뒤에만.** 회비는 SQL 3곳 + TS + Stripe 가격을 같이 옮긴다. 환율 가산은 서버가 결제 환율을 내려 주는 구조로 바꾼다 | 화면 표시액 = 하한 스탬프 = 카드 청구액 = `fx_rates` 값이 전후 같다(같은 고시환율 입력으로 4곳 비교). 회비 원화가 전후 같다 | 설정 행 삭제 + 코드 되돌리기. Stripe 가격은 건드리지 않는다 |

「건드리지 않는 것이 낫다」 판정 근거

| 쌍 | 근거 |
|---|---|
| 3·4(14일·7일) | 고객사마다 달라야 할 이유가 약하다. 옮기면 멤버십 SQL 을 한 번 더 교체해야 한다. 검사가 이미 두 값을 대조한다 |
| 7(3%) | 폐지된 규칙의 회수 계산이다. 새 DB 에는 옛 보너스가 없어 회수액이 0 이다 |
| 9·10·11·13 | 이미 DB 가 정본이다. TS 값은 DB 를 못 읽을 때의 화면 기본값이다 |
| 12 | 에어쉽은 DB 행이 정본이라 코드를 바꿀 이유가 없다. 파일끼리 다른 것은 「운영 행 확인 → 필요하면 요금표 화면에서 맞춤」으로 푼다. 설정화 문제가 아니다 |
| 2·6(이번에는) | 화면·하한·카드·`fx_rates`·Stripe 가 한 번에 같이 움직여야 한다. 실패하면 과청구나 결제 실패다. 외부 고객사가 실제로 다른 값을 요구하기 전에는 얻는 것이 없다 |

2·6 을 미루는 동안 외부 고객사 사이트: 멤버십·협상·경매는 꺼 둔다(C.4 기능 스위치). 구매대행·배송대행 견적은 에어쉽과 같은 가산 값으로 계산된다. 이 점을 개설 안내에 적는다. 다른 값을 원하는 고객사가 나오면 묶음 5 를 한다.

## B. DB 트리거·크론의 도메인 호출

### B.1 호출 목록(파일 기준)

| 이름 | 종류 | 정의(최신 파일) | 부르는 주소 | 비밀 |
|---|---|---|---|---|
| `_app_push_on_notification` | 트리거(`notifications` insert) | `20260927010200` | `https://airship.click/api/app/v1/push/dispatch` | `integration_secrets(push).dispatch_secret` → 헤더 `x-push-secret`. 없으면 호출 안 함 |
| `_wp_enqueue`(← `_wp_orders_after`, `_wp_shipments_after`) | 트리거(`orders` insert·update, `shipments` update) | `20261002090000` | `https://airship.click/api/web-push-dispatch` | `integration_secrets(web_push).dispatch_secret`. 없으면 호출 안 함 |
| `_wp_inquiry_after` | 트리거(`inquiries` insert) | `20261001230000`(이후 재정의 파일 없음) | 같은 주소(함수 안에 직접) | 같은 비밀 |
| `voucher_charge_pending_alert` | pg_cron `*/2` | `20261024180000` | 같은 주소 + 본문 링크 `https://airship.click/admin/vouchers` | 같은 비밀 + 텔레그램 |
| IndexNow | pg_cron | `20261116150000` | `https://airship.click/api/cron/indexnow` | Vault `airship_cron_secret` → `Authorization: Bearer` |
| `clarity-1d`, `clarity-3d` | pg_cron | `20261202190000` | `https://airship.click/api/cron/clarity?days=…` | Vault `airship_cron_secret` |
| `security-logs` | pg_cron `*/10` | `20261203150000` | `https://airship.click/api/cron/security-logs` | Vault `airship_cron_secret` |
| 수동 등록 크론 14개 | pg_cron(마이그레이션 밖, `docs/setup-*-cron.sql`) | alimtalk, card-holds, customs-cron, indexnow, keyword-alerts(run·judge·digest 2종), lotos-cron, morning-brief, negotiation/track, news-ingest, site-bids, topup-holds, unpaid | 전부 `https://airship.click/…` | 파일 안 비밀 방식은 확인 못 함 |
| `seo_indexnow_daily_yoru` | pg_cron(`docs/sites.md` 에 이름만) | 확인 못 함 | `https://yoru.help/api/cron/indexnow`(추정) | 확인 못 함 |
| `negotiation-track.yml` | GitHub Actions, 수동 실행 전용 | `.github/workflows` | `https://airship-mint-delivery.vercel.app/api/negotiation/track` | 저장소 비밀 `CRON_SECRET` |

- `net.http_post` 를 쓰는 파일은 위 외에 `20260925223000`·`20260925224500`(텔레그램 주문 알림)이 있다. 이 두 파일에는 `airship.click` 문자열이 없다. 부르는 주소는 확인 못 함.
- 18번은 「pg_cron 25개 이상」이라고 적었다. 실제 등록된 작업 목록은 운영 `cron.job` 을 읽어야 확정된다.

### B.2 도메인을 어디서 읽을까

| 대안 | 내용 | 판정 |
|---|---|---|
| 가. `ops_settings` 키 `app` 의 `base_url` | 읽기 함수 `public.app_base_url()` 한 개. 행이 없으면 `null` | **추천** — 있는 표·어드민 화면·변경 기록을 쓴다 |
| 나. Vault 비밀 `app_base_url` | 크론은 이미 Vault 를 읽는다 | 비밀이 아닌 값이라 어드민에서 안 보인다. 틀려도 알아채기 어렵다 |
| 다. DB 설정 변수(`alter database … set app.base_url`) | `current_setting` 으로 읽는다 | 관리형 DB 에서 권한이 걸릴 수 있고 대시보드에 안 보인다(확인 못 함) |

핵심 규칙 2가지

1. **주소가 없으면 호출하지 않는다.** 기본값으로 `airship.click` 을 쓰지 않는다. 새 고객사 DB 가 설정을 빠뜨리면 조용히 멈출 뿐, 고객사 주문 알림 본문이 에어쉽 서버로 가지 않는다.
2. **에어쉽 운영 DB 에만 지금 주소를 심는다.** 새 마이그레이션 안에서 「이 DB 에 이미 푸시 비밀이 있을 때만」 `base_url = 'https://airship.click'` 행을 넣는다. 새 DB 는 마이그레이션 재생 시점에 비밀이 없어 행이 생기지 않는다.

크론은 함수가 아니라 `cron.job.command` 글이다. 작업마다 주소를 고치지 않고 **호출 함수 한 개**로 모은다.
- `public.cron_call(_path text, _timeout_ms int default null)`: `app_base_url()` + Vault 비밀로 `net.http_post` 를 부른다. 주소나 비밀이 없으면 아무것도 안 한다.
- 각 작업의 명령은 `select public.cron_call('/api/cron/unpaid')` 꼴이 된다.
- Vault 비밀 이름은 `airship_cron_secret` 을 그대로 둔다. 이름을 바꾸면 운영 비밀을 다시 넣어야 하고 그 사이 크론이 전부 401 이 된다. 새 DB 도 같은 이름으로 넣는다(이름은 고객에게 안 보인다).

### B.3 교체 절차(적용된 마이그레이션은 그대로)

1. 운영 DB 에서 읽는다(읽기 전용): 위 5개 함수의 `pg_get_functiondef`, `cron.job` 전체(`jobname`, `schedule`, `command`, `active`).
2. 파일 정의와 글자 단위로 대조한다. 다르면 멈추고 운영 정의를 기준으로 삼는다.
3. 새 마이그레이션 한 개: ① `app_base_url()`·`cron_call()` 생성 ② 조건부 `base_url` 행 ③ 함수 5개를 「주소 리터럴 → `app_base_url() || '/…'`」 한 줄만 바꿔 교체(나머지 본문은 운영 정의 그대로) ④ 크론은 같은 이름으로 `cron.schedule` 다시 등록(일정·시간 제한·본문은 1번에서 읽은 값 그대로).
4. `20261019180000` 처럼 「교체 대상이 예상한 정의가 아니면 예외로 멈춘다」 검사를 마이그레이션 앞에 넣는다.

### B.4 전후 동작 불변 증명

| 검사 | 방법 |
|---|---|
| 같은 주소를 부른다 | 리허설 DB(G1)에서 교체 전후로 같은 시험 행을 넣고 `net.http_request_queue` 의 `url`·`headers`·`body` 를 비교한다. 이 방식은 `docs/sql/20261002090000_admin_web_push_orders.rollback-test.sql` 이 이미 쓴다 |
| 크론 명령이 같은 요청을 만든다 | 교체 전 `command` 에서 뽑은 (주소, 헤더 키, 본문, 시간 제한) 표와 교체 후 `cron_call` 이 만드는 요청을 작업마다 대조한다 |
| 운영 적용 직후 | `select public.app_base_url()` = `https://airship.click`. 10분 안에 `cron.job_run_details` 에 실패가 없다. 시험 주문 알림 1건이 온다 |
| 되돌리기 | 1번에서 읽은 함수 정의와 크론 명령을 down 파일로 둔다. 다시 실행하면 원래대로다 |

### B.5 외부 스케줄러 주소

- `negotiation-track.yml` 은 수동 실행 전용이고 `vercel.app` 주소를 부른다. 정기 실행은 pg_cron 하나라고 파일에 적혀 있다.
- 18번은 「`docs/sites.md` 는 Vercel 기준이나 운영은 Coolify」라고 적었다. `vercel.app` 주소가 지금도 같은 운영 서버로 가는지 확인 못 했다.
- 추천: 주소를 저장소 변수(`vars.APP_BASE_URL`)로 바꾼다. Ren 이 `vercel.app` 배포가 살아 있는지 알려 주면, 죽었으면 `airship.click` 으로 맞춘다. 살아 있으면 두 배포가 같은 DB 를 보는지 먼저 확인한다(같은 크론 주소를 두 서버가 받으면 이중 실행이다).
- `sites` 시드의 에어쉽 도메인 목록에도 `airship-mint-delivery.vercel.app` 이 있다. 같이 판단한다.

## C. 브랜드·AI·문구

### C.1 AI 상담원 이름·프롬프트

고정된 곳(확인): `support-ai.server.ts:30`(에어리/Airy/エアリー), `:206-235`(「AirShip(에어쉽, airship.click) … 운영사는 몽상앤코」), `ai/cs-draft.ts:123,126`, `ai/cs-triage.ts:45`, `ai/customs-notice.ts:108`, `ai/decision-advice.ts:17,22,98`, `ai/seller-msg.ts:101`, `ai/guard.ts:41,124-126`(거절 문구의 AirShip).

설계
- 사이트 설정 칸 `sites.config.ai`: `persona.{ko,en,ja}`(상담원 이름), `character`(캐릭터 소개 한 문단, 없으면 캐릭터 문단을 뺀다), `serviceLine`(「무엇을 하는 서비스인가」 한 문장).
- 읽기 함수 한 개 `aiBrand()` 가 사이트 이름·영문 이름·대표 도메인·운영사 이름(`company().name`)·위 칸을 묶어 준다. 프롬프트 6개 파일은 문자열 대신 이 값을 끼운다.
- 기본값 = 지금 문자열. 에어쉽은 설정을 넣지 않는다.
- 프롬프트 안의 수수료·센터 안내(`KNOWLEDGE_VARS`)는 묶음 3 의 수수료 설정과 `ops_settings.center_addresses` 를 읽는다. 센터가 없는 고객사에게 「치바 센터」를 말하지 않게 한다.

불변 증명: 에어쉽 호스트에서 6개 프롬프트를 전후 빌드로 만들어 해시가 같다(언어 3종). `guard.check.ts`·`cs-draft.check.ts` 가 통과한다.

요루: 지금 요루 상담창의 프롬프트가 「AirShip 의 에어리」로 답하는지 확인 못 했다(화면 문구는 `mall-copy` 가 「루나」로 바꾸지만 프롬프트는 고정 문자열이다). 2차는 요루를 그대로 둔다. 바꿀지는 Ren 결정이다(I-8).

### C.2 이름 치환 규칙(`mall-copy.ts`)의 약점과 대안

약점(코드로 확인)

| # | 약점 | 예 |
|---|---|---|
| 1 | 조사 7종만 안다. 「에어쉽이」 뒤가 더 이어지면 잘못 바꾼다 | 「에어쉽이라면」 → 받침 없는 이름이면 「○○가라면」 |
| 2 | 「에어리」·「승무원」·✈ 를 문장 전체에서 바꾼다 | 「에어리어」 → 「상담원어」, 일반 낱말 「승무원」 → 「컨시어지」 |
| 3 | 사전(`t()`)을 거치는 문구만 바뀐다 | 서버가 만드는 메일·알림·AI 답변·블로그 본문·약관 본문은 그대로 |
| 4 | 새 문구에 이름이 들어가도 아무 검사가 없다 | 조용히 통과 |
| 5 | 영어·일본어는 `AirShip`·`エアシップ` 만 바꾼다. 회사·도메인은 안 바꾼다 | `help@airship.click` |

| 대안 | 내용 | 에어쉽 화면 | 판정 |
|---|---|---|---|
| 가. 사전 전체를 자리표시자로 | `ko/en/ja.json` 의 이름을 `{brand}` 로 바꾸고 조사 도우미를 쓴다 | 에어쉽 경로도 바뀐다 → 전 키 전후 비교가 필요하다(약 450줄) | 깔끔하지만 에어쉽 화면을 건드린다 |
| 나. 키 덮어쓰기 + 치환은 예비 + 검사로 누락 차단 | `copyKo` 를 `copy.{ko,en,ja}` 로 넓힌다. 외부 고객사는 이름이 든 키를 자기 문구로 덮는다. 덮지 않은 키는 지금 치환을 거친다. G 검사가 「렌더한 전 키에 금지 문자열 0건」을 강제한다 | 안 바뀐다(`isMall()` 일 때만 이 파일을 거친다) | **추천** |
| 다. 고객사별 사전 파일 통째 | 고객사마다 json 3개 | 안 바뀐다 | 문구가 추가될 때마다 고객사 파일이 뒤처진다 |

「나」의 보강: 치환 규칙 2번(에어리·승무원·✈)은 외부 고객사 프리셋에서 끈다. 그 낱말이 든 키는 검사에서 실패하게 두고 덮어쓰기로 푼다. 전역 치환이 엉뚱한 낱말을 바꾸는 것보다 검사 실패가 안전하다.

### C.3 약관·환불·개인정보 본문

사실: `terms.tsx` 164줄, `refund.tsx` 133줄, `privacy.tsx` 119줄. 회사 칸(`BIZ`)은 이미 설정에서 읽는다(1차). 요금·기한 숫자는 본문에 글로 박혀 있다(`terms.tsx:80` 「일본 품목당 ¥300, 중국 8%, 한국 ₩3,000 … ¥180·¥250」, `:122` 14일, `refund.tsx:72` 14일). 돈 상수를 읽는 곳은 0곳이다.

| 대안 | 내용 | 사고 가능성 |
|---|---|---|
| 가. 변수 + 공용 본문 | 회사·수수료·기한을 변수로 끼우고 본문 구조는 모든 고객사가 같다 | 고객사 운영 방식이 에어쉽과 다르면 본문이 실제와 어긋난다. 에어쉽 본문을 고칠 때마다 전 고객사 약관이 바뀐다 |
| 나. 고객사가 통째 본문 | DB 표 `site_documents(kind, lang, body_md, updated_label)`. 고객사가 자기 본문을 넣는다 | 수수료 설정을 바꾸고 본문을 안 고치면 안내와 청구가 어긋난다 → 수수료 변경 시 어드민 경고로 줄인다 |
| 다. 혼합 | 「나」가 정본. 「가」의 변수 본문은 개설할 때 초안을 만들어 주는 용도로만 쓴다(운영 중 자동 치환 없음) | 「나」와 같다 |

**추천: 다.** 규칙은 3개다.
1. 외부 고객사 배포는 `site_documents` 에 약관·환불·개인정보 본문이 없으면 그 페이지·가입·결제를 닫는다. 에어쉽 본문을 대신 보여 주지 않는다.
2. 에어쉽·요루는 행이 없다 → 지금 tsx 를 그대로 그린다. 화면이 안 바뀐다.
3. 수수료 설정(묶음 3)을 바꾸면 어드민에 「약관·요금 안내 본문을 확인하세요」를 띄운다.

본문 내용이 맞는지 판단하는 일은 이 설계 범위가 아니다.

### C.4 콘텐츠·기능 켜기/끄기

- 새 프리셋 `tenant`(외부 고객사) + `sites.config.features`. 지금 프리셋은 `airship`·`luxury` 둘이다. `features` 칸이 이미 있는지는 확인 못 했다(`brand.ts` 에서 `preset` 만 봤다).

| 스위치 | `airship` 프리셋 | `tenant` 기본 | 꺼졌을 때 |
|---|---|---|---|
| `blog`(글 약 50편·RSS) | 켜짐 | **꺼짐** | 경로 404. sitemap·rss·푸터·내부 링크에서 뺀다 |
| `faq`(`faq-ko.ts`) | 켜짐 | 꺼짐(자기 FAQ 를 넣으면 켠다) | 같다 |
| `jaContent`(`/ja/korea` 주제·特商法 일본어) | 켜짐 | 꺼짐 | 같다 |
| `brandLanding`·주제 랜딩 | 켜짐 | 꺼짐 | 같다 |
| `llmsTxt` | 켜짐 | 꺼짐 | 404 |
| `membership` | 켜짐 | 꺼짐(묶음 5 전까지 고정) | 가입 화면·결제 API 를 닫는다. 안내 문구에서 「멤버 무료」를 뺀다 |
| `negotiation`·`auction` | 켜짐 | 꺼짐(F) | 신청 화면·API 를 닫는다 |
| `bankSms`(입금 문자 자동 매칭) | 켜짐 | 꺼짐(D) | 수동 입금 확인만 |

- 끄는 것은 화면만 숨기는 것이 아니다. 서버 경로(API)도 같이 닫는다.
- `luxury` 프리셋(요루)은 지금 동작 그대로 둔다. 요루에서 블로그 경로가 지금 열려 있는지는 확인 못 했다.
- 불변 증명: 에어쉽·요루 호스트의 sitemap·rss·robots·홈·푸터 HTML 이 전후 같다(1차의 22경로 비교를 다시 쓴다).

### C.5 남은 문구

| 항목 | 지금 | 바꿀 방향 | 에어쉽 결과 |
|---|---|---|---|
| locale json 이름 문구(약 150줄 × 3) | 사전에 「에어쉽」「AirShip」 | C.2 「나」(덮어쓰기 + 검사) | 그대로 |
| `llms.txt`(`llms-txt.ts:36-122`) | 서비스 소개·센터 위치·회사·메일이 글로 고정 | `tenant` 는 꺼짐. 에어쉽 본문은 그대로 | 그대로 |
| 수신거부 주소(`campaign-mail.ts:20`) | `https://airship.click/api/unsubscribe` | 받는 회원의 사이트 대표 주소로 만든다. 크론은 요청 밖에서 돌기 때문에 회원의 `brand` 로 사이트를 고른다 | 같은 문자열 |
| 미결제 안내 메일(`unpaid-mail.ts:14,27,44`) | `SITE` 상수, 제목 「[AirShip] …」, 「에어쉽입니다」 | 사이트 이름·대표 주소로 | 같은 문자열 |
| 온보딩 메일 기본 제목·본문(`onboarding-mail.ts:14-52`) | 「AirShip 첫 주문…」, `airship.click` 링크 6개, utm 은 `airship.click` 에만 | 사이트 이름·주소로. utm 대상 = 그 사이트 도메인 | 같은 문자열 |
| 特商法 제목·설명·요금 문구(`ja/tokushoho.ts:19,21,43`) | 「AirShip（エアシップ）」 | 사이트 영문 이름 + `company.ja.nameReading` | 같은 문자열 |
| 멤버십 포털 제목(`membership-billing.server.ts`) | 「AirShip 멤버십」, 메타 `airship` | E 에서 같이 | 같은 문자열 |

요루 회원에게 가는 메일의 `airship.click` 링크는 지금 동작이다. 2차 기본은 「요루 그대로」다(I-8).

## D. 거래처·내부 로직

| 항목 | 지금(확인) | 방향 | 없을 때 | 에어쉽 |
|---|---|---|---|---|
| 3PL 출고 통관 알림톡 대상 | `alimtalk-events.ts:55` 에 JW UUID 한 개가 코드에 있다 | `ops_settings` 키 `partners` 의 `outbound_alimtalk_customer_ids` 배열 | 빈 목록 = 아무에게도 안 보냄 | 새 마이그레이션이 「그 UUID 의 회원 행이 있을 때만」 지금 값을 넣는다. 보내는 대상이 전후 같다(`outbound-alimtalk.check`) |
| 내부 거래처 알림 제외 | 이미 DB: `integration_secrets(web_push).credentials.mute_user_ids` | 그대로 | 없으면 아무도 제외 안 함 | 그대로 |
| `20261002090000` 의 계정 조회 블록 | mellowdazzle·pjw8203 이 정확히 2건이 아니면 **예외로 멈춘다** | 새 DB 에서는 이 마이그레이션이 실패할 것으로 보인다(추정, 실측 안 함). G1 리허설로 확정한다. 확정되면 새 DB 용 「적용 전 준비 SQL」 또는 절차서 단계로 푼다. 적용된 파일은 고치지 않는다 | — | 영향 없음 |
| `OWN_APPS = {"airship","yoru"}`(`connected/money.ts:16`) | 연결 사이트 결제를 에어쉽에서 환불하지 못하게 막는 판정 | **안 건드림.** 외부 고객사는 자기 Stripe 계정을 쓴다. 이 값을 잘못 옮기면 환불 차단 판정이 바뀐다 | — | 그대로 |
| 브리지 사용자 UUID(`connected/types.ts:101`, SQL `20261128100000:70`) | TOMO 연결용 | **안 건드림.** 새 DB 에는 그 사용자가 없어 꺼진 상태다 | — | 그대로 |
| 입금 문자 파서(`bank-sms.ts`) | 우리은행 문자 형식 기준(`우리`·`WOORI` 토큰) | 기능 스위치 `bankSms`. 은행별 파서 설정화는 3차 | 꺼짐 = 수동 확인 | 그대로 |
| 입금자 매칭 기준(`AdminSettings.tsx:158`) | 확인 못 함 | R0 에서 읽고 판단 | — | — |
| 관리자·거래처 계정 시드(`20261127160000`, `20261002090000`) | 적용된 마이그레이션 | 고치지 않는다. 새 DB 절차서에서 관리자 계정을 새로 만든다 | — | 그대로 |
| 창고 기본값이 S&T | A 표 10번 | 시작 검사 | 송장 양식 닫힘 | 그대로 |

## E. 멤버십 Stripe 상품·가격

사실(코드): `membershipPrice()` 는 lookup key `airship_member_monthly_jpy_2900` 로 활성 가격을 찾는다. 금액(¥3,900)·통화가 맞으면 그 가격을 쓴다. 안 맞거나 없으면 `prices.create` 를 `product_data: { name: "AirShip 멤버십 (월)" }` 로 불러 **상품까지 새로 만든다.** 12/02 에 결제창이 열릴 때 실제로 새 상품이 생겼다(18번 27 결과). 운영 Stripe 의 지금 상태(가격 `…2Z6D96`, 상품 `prod_VjookN7i2XnTYm`, 구독 0건)는 문서 기록이고 직접 읽지 않았다.

| 대안 | 내용 | 사고 가능성 |
|---|---|---|
| 가. 상품만 재사용 | 금액이 안 맞을 때 lookup key 가 가리키던 가격의 `product` 를 넘겨 가격만 새로 만든다 | 여전히 결제창이 열리는 순간 코드가 Stripe 에 가격을 만든다. 금액 설정을 잘못 넣으면 잘못된 가격이 바로 생긴다 |
| 나. 상품 id 를 설정에 | `integration_secrets(stripe).membership_product_id` | 「가」와 같다 |
| 다. 가격 id 를 설정에 + 대조 | `integration_secrets(stripe).membership_price_id`. 코드는 가격을 만들지 않는다. 그 가격의 금액·통화·주기가 회비와 다르면 결제창을 열지 않고 관리자에게 알린다 | 설정을 빠뜨리면 카드 가입이 닫힌다(돈 사고는 아니다) |

**추천: 다, 단계적으로.**
1. 설정에 `membership_price_id` 가 있으면 그 가격만 쓴다. 없으면 지금 경로(lookup key)로 간다. 지금 경로에는 「가」의 한 줄(상품 재사용)만 더한다.
2. 에어쉽 운영에는 지금 가격 id 를 설정에 넣는다. 그 뒤로는 자동 생성 경로를 타지 않는다.
3. 외부 고객사 배포는 가격 id 가 없으면 카드 가입을 닫는다. lookup key 경로를 쓰지 않는다(「AirShip 멤버십」 상품이 고객사 계정에 생기지 않게).

lookup key 이름의 `2900`
- 이름을 바꾸려면 Stripe 에서 키를 옮기는 일과 코드 배포의 순서가 맞아야 한다. 어긋나는 사이에 결제창이 열리면 코드가 키를 못 찾아 새 상품·새 가격을 만든다.
- 안전한 절차는 3단계다: ① 코드가 새 키와 옛 키를 둘 다 찾게 배포한다 ② Stripe 에서 가격의 lookup key 를 새 이름(예 `member_monthly`)으로 바꾼다 ③ 다음 배포에서 옛 키를 뺀다.
- **추천: 이름을 바꾸지 않는다.** 가격 id 설정을 쓰면 lookup key 는 예비 경로로만 남는다. 틀린 이름은 보기에 나쁠 뿐이고, 바꾸는 절차에는 실제 위험이 있다. 구독이 0건이라 지금이 바꾸기 가장 쉬운 때이긴 하다. Ren 이 바꾸길 원하면 위 3단계로 한다(I-7).

불변 증명: 에어쉽에서 결제창을 만드는 호출의 `line_items[0].price` 가 전후 같은 가격 id 다(`stripe-checkout.check` 방식의 파라미터 비교). Stripe 대시보드의 상품·가격 수가 전후 같다. 시험은 시험 모드 키로 한다.

## F. 입찰 워커 계정 분리

**3차로 미룬다.** 2차에서 하는 것은 2가지뿐이다.
1. `auction`·`negotiation` 기능 스위치(C.4)가 `tenant` 에서 기본 꺼짐이다.
2. 꺼진 배포에서 입찰·협상 신청 화면과 API 가 닫히는지 G 리허설로 확인한다.

근거: 워커는 PC·크롬 프로필·야후 계정에 묶여 있다(`worker/src/config.ts`: `PROFILE_DIR`, `YAHOO_DISPLAY_NAME` 기본값 `ren`). 설정은 이미 env 라서 코드보다 「고객사 계정으로 누가 어느 PC 에서 돌리나」가 문제다. 13번 관문 7 은 「따로 띄우거나 그 기능을 끈다」이고, 끄는 쪽이 사고가 없다. 경매 대행을 원하는 고객사가 나오면 3차에서 다룬다.

## G. 검증 장치

### G.1 리허설 2단

| 단 | 무엇 | 비용 | 잡는 것 |
|---|---|---|---|
| G1 로컬 | 로컬 Postgres(Supabase 로컬 스택 또는 같은 확장이 든 도커 이미지: `pg_cron`·`pg_net`·Vault 필요)에 `supabase/migrations` 를 처음부터 전부 재생한다. 시험 사이트 설정을 넣는다. 로컬 빌드를 `DEFAULT_SITE_KEY=<시험 키>` 로 띄운다 | 0 | 재생이 멈추는 마이그레이션(D 표의 `20261002090000` 등), 시드가 남기는 에어쉽 값, 금지 문자열, B·A 의 전후 비교 |
| G2 실제 | 새 Supabase 프로젝트 + 새 배포 + 시험 도메인 + 시험 모드 Stripe 계정. 결제 → 구매 → 입고 → 발송 → 환불 한 바퀴 | 유료 조직이 필요할 수 있다 | Auth 허용 주소, 메일 발신 도메인, Turnstile, 웹훅, 실제 크론 호출, 13번 관문 1~12 |

- 무료 조직 한도: tokyobuy·kirapop·tomo 가 칸을 쓰고 있다고 들었다. 한도 수치와 유료 요금은 이번에 확인하지 않았다. G2 를 어디에 띄울지는 Ren 결정이다(I-5).
- 순서: G1 을 먼저 한다. G1 에서 재생이 끝까지 가고 금지 문자열이 0건이 된 뒤에 G2 를 연다. G1 없이 G2 로 가면 유료 프로젝트 위에서 마이그레이션 실패를 고치게 된다.

### G.2 금지 문자열 검사

시험 사이트 설정으로 띄운 서버에서 아래를 받아 검사한다.

| 대상 | 방법 |
|---|---|
| SSR HTML(본문 글·메타·JSON-LD·`__SITE__`) | 1차 때 쓴 22경로 + 가입·결제·마이페이지·견적·고객센터 |
| `rss`·`sitemap`·`robots`·`llms.txt` | 꺼진 것은 404 여야 한다 |
| 메일 렌더(캠페인·온보딩·미결제) | 렌더 함수 출력 |
| AI 프롬프트 6종 | 만든 문자열 |
| Stripe 결제창 파라미터 | `stripeBranding()` 출력, 상품 이름 |
| 사전 전 키(3언어) | `mallText` 를 거친 결과 |
| DB 시드 뒤 설정 표(`ops_settings`, `sites`, `payment_settings`) | G1 DB 에서 조회 |

금지 목록: `AirShip`, `에어쉽`, `에어십`, `エアシップ`, `몽상앤코`, `airship.click`, `yoru.help`, `에어리`, `Airy`, `エアリー`, 몽상앤코 사업자번호·통신판매번호·전화, `S & T`, `富里`, `mellowdazzle`, 그리고 `spread`·가산 숫자(A.4).

- 시험 사이트 설정일 때 **0건**이어야 통과다.
- 빌드된 JS 묶음은 대상에서 뺀다. 코드 기본값(`CODE_ROWS` 의 에어쉽 행, 기본 발송자 등)이 들어 있어 0건이 될 수 없다. 대신 「건수가 늘면 실패」하는 느슨한 검사만 둔다.
- 내부 식별자(로컬 저장 키 `airship.lang`, CSS 클래스, lookup key)는 고객 눈에 보이는 글이 아니다. 허용 목록에 적어 둔다.

### G.3 CI

지금 CI 는 빌드만 한다. 넣을 것 3가지.
1. 수동 검사 36개(`src/lib/**/*.check.ts`)를 한 명령으로 묶어 CI 에서 돌린다. TS ↔ SQL 대조가 여기 들어 있다.
2. 금지 문자열 검사(G1 DB 없이 돌 수 있는 부분: SSR HTML·메일·프롬프트·사전).
3. 에어쉽·요루 전후 HTML 비교(1차 증명 방식)를 스크립트로 남겨 2차 트랙마다 다시 돌린다.

## H. 구현 트랙

트랙 하나는 standard 작업 한 세션 크기다. 순서대로 한다. 같은 표시(∥)는 서로 파일이 안 겹쳐 나란히 할 수 있다.

| # | 트랙 | 소유 파일 | DB 마이그레이션 | 완료 기준 | 불변 증명 | 되돌리기 |
|---|---|---|---|---|---|---|
| R0 | 기준선(읽기 전용) | 새 `docs/baseline/*`, `package.json`(검사 명령), CI 파일 | 없음 | 운영 함수 정의·`cron.job`·설정 표 스냅샷과 파일 대조표. 검사 36개가 CI 에서 돈다. A 표 12번(항공 요금표) 운영 값 판정 | 코드·DB 무변경 | — |
| R1 | 리허설 장치(G1) + 금지 문자열 검사 | 새 `scripts/rehearsal/*`, 새 검사 파일 | 없음 | 마이그레이션 전부 재생 결과표(멈춘 곳·푼 방법). 시험 사이트에서 금지 문자열 건수 목록(아직 0 아님) | 운영 무변경 | — |
| R2 ∥ | 도메인 호출(B) | 새 마이그레이션 1개 + down 파일, `docs/setup-*-cron.sql`, `negotiation-track.yml` | 있음(함수 5개 교체, 크론 다시 등록, 조건부 주소 행) | 마이그레이션에 `airship.click` 리터럴이 새로 생기지 않는다. 새 DB 는 주소를 넣기 전까지 호출 0건 | B.4 | down 파일 실행 |
| R3 ∥ | AI·메일·特商法 문구(C.1, C.5) | `support-ai.server.ts`, `ai/*.ts` 6개, `brand.ts`(`aiBrand`), `campaign-mail.ts`, `unpaid-mail.ts`, `onboarding-mail.ts`, `ja/tokushoho.ts` | 없음 | 시험 사이트에서 프롬프트·메일 금지 문자열 0건 | 에어쉽·요루 프롬프트 해시·메일 렌더 전후 같음 | 커밋 되돌리기 |
| R4 | 기능 스위치 + `tenant` 프리셋 + 시작 검사(C.4, A 묶음 1) | `brand.ts`, 경로 파일(블로그·FAQ·JA·llms·멤버십·협상·경매), `mall-seo.ts`, sitemap·rss, 서버 경로 가드 | 없음(설정은 `sites.config`) | `tenant` 에서 꺼진 경로가 화면·API 모두 404. 필수 설정이 비면 결제·송장이 닫히고 어드민에 「설정 미완료」 | 에어쉽·요루 22경로 + sitemap·rss 전후 같음 | 커밋 되돌리기 |
| R5 ∥ | 사전 덮어쓰기 3언어(C.2) | `mall-copy.ts`, `i18n.tsx`, `brand.ts` | 없음 | 시험 사이트 사전 전 키 금지 문자열 0건(덮어쓰기 목록 포함) | 에어쉽은 이 경로를 안 탄다. 요루 화면 전후 같음 | 커밋 되돌리기 |
| R6 ∥ | 약관 본문(C.3) | `terms.tsx`·`refund.tsx`·`privacy.tsx`, `LegalPage.tsx`, 새 어드민 편집 화면 | 있음(표 `site_documents`) | `tenant` 에서 본문이 없으면 닫힘, 넣으면 그 본문이 나온다 | 에어쉽·요루 약관 3쪽 HTML 전후 같음 | 표는 남겨도 무해. 코드 되돌리기 |
| R7 ∥ | 거래처 목록(D) | `alimtalk-events.ts`, 그 값을 쓰는 크론 | 있음(조건부 값 삽입) | 코드에 UUID 가 없다 | `outbound-alimtalk.check` + 운영 최근 출고 표본의 알림 대상 전후 같음 | 설정 행 삭제 + 코드 되돌리기 |
| R8 | Stripe 가격 id(E) | `membership-billing.server.ts`, `integration-secrets` 화면 | 없음(설정 값 1칸, 운영은 화면에서 넣는다) | 가격 id 가 있으면 코드가 Stripe 에 아무것도 만들지 않는다 | 결제창 파라미터의 가격 id 전후 같음. 상품·가격 수 불변 | 설정 칸 삭제(지금 경로로 돌아간다) |
| R9 | 돈 묶음 2(웰컴·보증금) | 새 마이그레이션 1개 + down, `negotiation.ts`(화면 값 읽기) | 있음(`_money_num`, 함수 2~3개 교체) | 시험 사이트에서 다른 값이 적용된다 | A.5 묶음 2 | down 파일 |
| R10 | 돈 묶음 3(수수료) | `negotiation.ts`, `jp-fee.ts`, `cn-fee.ts`, `checkout-pricing.ts`, `payable.server.ts`, 요금 안내·FAQ·견적 화면, 프롬프트의 수수료 값 | 없음 또는 설정 시드 없음 | 시험 사이트에서 다른 수수료가 화면·청구·안내에 같이 나온다 | A.5 묶음 3 | 설정 행 삭제 + 코드 되돌리기 |
| R11 | 실제 시험 사이트(G2) | 절차서 `docs/new-site-deploy.md` 갱신 | 새 프로젝트에 전부 적용 | 절차서만 보고 한 바퀴. 금지 문자열 0건. 13번 관문 증거 | 에어쉽 무관 | 시험 프로젝트 삭제 |
| R12 | 돈 묶음 5(회비·환율 가산) | 멤버십 SQL 3함수, `fx-rate.ts`, `useKrwPerJpy`, `payable.server.ts`, 어드민 정산 | 있음 | — | A.5 묶음 5 | **Ren 별도 승인 뒤에만 시작** |

순서: R0 → R1 → (R2 ∥ R3) → R4 → (R5 ∥ R6 ∥ R7) → R8 → R9 → R10 → R11 → (R12). 돈 트랙(R9·R10·R12)은 하나씩 배포하고 하루 지켜본 뒤 다음으로 간다.

다른 세션과의 충돌

| 세션 | 겹치는 곳 | 주의 |
|---|---|---|
| 보안 담당 | `ai/guard.ts`(12/03 상담창 방어), `20261203150000` 보안 알림 크론, `integration-secrets` | R3 가 `guard.ts` 문구를 건드린다. R2 가 `security-logs` 크론을 다시 등록한다. 시작 전에 그 세션의 열린 변경을 묻는다 |
| CS·주문 루틴 | 코드는 안 겹친다. 알림(웹 푸시·텔레그램·알림톡)에 기댄다 | R2·R7 배포 직후 알림이 끊기면 루틴이 「새 건 없음」으로 오판한다. 배포 시각을 루틴 메모에 남기고 시험 알림 1건으로 확인한다 |
| 키라팝 ↔ 에어쉽 동기화 루틴 | 공용 파일이 양쪽으로 옮겨진다(커밋 제목의 `(kirapop …)`). `negotiation.ts`, `ops-settings.ts`, 워커, 어드민 통계 | 2차 변경은 키라팝으로 옮기지 않는다(키라팝은 연결·시험 대상이 아니다). 동기화 루틴에 「R 트랙 커밋 제외」를 알린다. 반대 방향으로 들어오는 변경이 R 트랙 파일을 덮지 않는지 병합 때 본다 |
| 병렬 PC 작업 | 같은 브랜치 `migrate-vercel` | 이번 조사 중에도 원격이 움직였다. 트랙 시작과 마이그레이션 번호를 정하기 직전에 `git fetch` 한다 |
| 운영 마이그레이션 | 두 세션이 같은 마이그레이션을 각각 적용한 일이 있었다(10/15) | 적용은 한 세션만 한다. 적용 전후로 `schema_migrations` 를 본다 |

## I. Ren 이 정할 것

답이 없으면 기본값대로 한다.

| # | 정할 것 | 기본값 |
|---|---|---|
| 1 | 고객사가 바꿀 수 있는 돈 규칙은 어디까지인가 | 2차에서는 웰컴 바우처·협상 보증금 요율·구매대행 수수료·송금 수수료까지. 창고 요금·요금표는 지금도 바꿀 수 있다. 환율 가산 값과 멤버 회비는 에어쉽과 같은 값으로 고정 |
| 2 | 환율 가산 값·멤버 회비 설정화(R12)를 언제 하나 | 하지 않는다. 다른 값을 원하는 고객사가 나오면 그때 따로 승인받는다. 그동안 고객사 사이트는 멤버십을 끈다 |
| 3 | 약관·환불·개인정보 본문 방식 | 고객사가 자기 본문을 통째로 넣는다. 본문이 없으면 그 사이트의 가입·결제를 닫는다. 개설할 때 초안은 만들어 준다 |
| 4 | 고객사 사이트에 블로그·FAQ·일본어 콘텐츠를 줄까 | 주지 않는다(전부 꺼짐). 고객사가 자기 FAQ 를 넣으면 FAQ 만 켠다 |
| 5 | 실제 시험 사이트를 어디에 띄울까 | 먼저 로컬 리허설(비용 0)로 끝까지 간다. 그 뒤 유료 조직에 시험 프로젝트 1개를 만들고 한 바퀴 돈 다음 지운다. 비용은 그때 확인해서 알린다 |
| 6 | 2차를 어디까지 하고 첫 고객사 모집을 시작할까 | R0~R11 을 끝내고 시험 사이트에서 결제 → 환불 한 바퀴가 돈 뒤. R12 는 모집 조건이 아니다 |
| 7 | 멤버십 Stripe 가격 이름표(`…_2900`)를 바꿀까 | 바꾸지 않는다. 가격 id 를 설정에 넣어 코드가 새 상품을 만들지 않게만 한다 |
| 8 | 요루도 이번에 같이 바꿀까(상담원 프롬프트·메일 속 링크) | 바꾸지 않는다. 요루는 지금 그대로 두고 새 사이트만 자기 이름·주소로 나간다 |
| 9 | 견적 계산기의 「6%」 안내 문구를 계속 보여 줄까 | 지금 그대로 둔다(2차는 화면을 안 바꾼다). 빼려면 따로 지시 |
| 10 | 외부 고객사에 경매·협상 대행을 줄까 | 주지 않는다(꺼짐). 워커 계정 분리는 3차 |
| 11 | `vercel.app` 주소 배포가 아직 살아 있나 | 답을 받을 때까지 GitHub 수동 작업의 주소는 그대로 둔다 |

## 확인 못 한 것

| # | 항목 | 왜 필요한가 | 어느 트랙에서 푸나 |
|---|---|---|---|
| 1 | 운영 DB 의 13쌍 함수 정의가 파일과 같은지 | 「최소 변경 교체」의 전제 | R0 |
| 2 | 운영 `shipping_rate_settings` `JP:air` 행이 TS 표(¥995…)와 시드(¥990…) 중 어느 쪽인지 | 지금 견적 화면과 예상비 화면이 다른 금액을 내는지 | R0(가장 먼저) |
| 3 | 운영 `ops_settings`·`hs_duty_rates`·`sites`·`payment_settings` 실제 값 | 시드와 다르면 기본값 판단이 달라진다 | R0 |
| 4 | 운영 `cron.job` 전체 목록·명령, `docs/setup-*-cron.sql` 안의 비밀 방식, `seo_indexnow_daily_yoru` 정의 | B 의 교체 대상 확정 | R0 |
| 5 | Vault 비밀 목록 | `cron_call` 설계 | R0 |
| 6 | 텔레그램 주문 알림 트리거(`20260925223000`·`224500`)가 부르는 주소 | 도메인 호출 목록 누락 여부 | R0 |
| 7 | 새 DB 에서 마이그레이션 전부 재생이 끝까지 가는지(`20261002090000` 의 예외 블록은 멈출 것으로 보인다) | 「새 DB = 순서대로 적용」 절차가 지금 성립하는지 | R1 |
| 8 | Stripe 운영 상태(가격·상품·구독 수) | E 의 전제. 문서 기록만 봤다 | R8 시작 전 |
| 9 | `sites.config` 에 `features` 칸이 이미 있는지, `luxury` 프리셋에서 블로그·FAQ 경로가 열려 있는지 | C.4 범위 | R4 시작 전 |
| 10 | 요루 상담창이 지금 어떤 이름으로 답하는지 | I-8 판단 | R3 시작 전 |
| 11 | `AdminSettings.tsx:158` 입금자 매칭 기준, `order-shipping.ts`·`jp-sea-brackets.ts`·`kr-carryto-brackets.ts`·`cn-fee.ts`·`jp-fee.ts` 본문 | 수수료 묶음의 소유 파일 확정 | R10 시작 전 |
| 12 | `vercel.app` 배포 생존 여부, 운영이 Coolify 인지 | B.5 | Ren 답(I-11) |
| 13 | Supabase 무료 조직 한도 수치·유료 요금 | G2 비용 | R11 전 |
| 14 | 관세율 9행의 행별 값 대조(화장품 1행만 봤다) | A 표 13번 「같음」 확정 | R0 |
| 15 | 알림톡 템플릿 본문·Auth 허용 주소·storage 버킷 정책 | 18번에서 넘어온 미확인 | R11 |

## R0 결과 (2026-12-03)

에어쉽 커밋 `601142fb`(기준선·검사 CI)·`e226440f`(「6%」 숨김), `migrate-vercel`. 운영 DB 는 select 만 했다.

### 기준선(에어쉽 `docs/baseline/2026-12-03/`)

| 파일 | 내용 |
|---|---|
| `README.md` | 조회 방법, 아래 답, 외부 호출 표 |
| `functions.sql` | 13쌍·외부 호출·텔레그램 관련 함수 30개 정의 + md5 + 레포 마지막 정의 파일 + 본문 일치 |
| `functions-md5.tsv` | public 함수 563개 md5 |
| `settings.json` | `ops_settings` 20키, 요금표 3행, 관세율 9행, `payment_settings`(칸 존재만), `sites`, 워커 설정, 브리지 |
| `jp-air-brackets.json` | 일본 항공 요금표 175구간 + 코드·시드 대조 |
| `cron.md` | `cron.job` 41개 |

### 「확인 못 한 것」 답

| # | 답 |
|---|---|
| 1 | 30개 중 27개는 운영 본문 = 레포 마지막 정의. 다른 3개는 나중 마이그레이션이 원문을 동적으로 고친 결과다(`_voucher_charge_bonus` 적용 시각, `request_voucher_refund` 의 `_rate_guard` 줄(보안 담당 `20261203103000`), `voucher_charge_pending_alert` 공백). 돈 숫자는 파일과 같다 |
| 2 | 운영 `JP:air` = TS 표(`jp-express-brackets.ts`)와 175구간 전부 같다. 시드(`20260728140000`)와는 175구간 전부 다르다(1kg ¥1,450 → ¥1,524). A 표 12번 「다름」은 시드만의 문제다. 견적 화면과 예상비 화면 금액은 같다 |
| 3 | `settings.json`. 창고 ¥299·30일, 지연 기준 5단계, 계좌 칸 전부 채워짐 |
| 4 | 크론 41개. 외부 호출 19개(airship.click 18, yoru.help 1). `seo_indexnow_daily_yoru` = 매일 00:25 UTC `yoru.help/api/cron/indexnow`, 비밀 `airship_cron_secret`. `docs/setup-*cron.sql`·마이그레이션의 작업 이름은 전부 운영에 있다 |
| 5 | Vault 이름 2개: `airship_cron_secret`(크론 전부), `cron_secret`(2026-09-10, 크론에서 안 씀) |
| 6 | 텔레그램 트리거(`_tg_send`)는 `api.telegram.org` 만 부른다. 토큰·chat_id 는 `integration_secrets(telegram)` |
| 9 | `sites.config` 에 `features` 칸 없음. `airship` = `{}`, `jpmall` = `email`·`stripe`·`naverVerification` |
| 12 | 운영 DB 함수·크론에 `vercel.app` 0건. 남은 곳은 `negotiation-track.yml`(수동 전용)과 `sites.airship.domains` |
| 14 | 관세율 9행 전부 `import-tax.ts` 기본값과 같다 |

### 새 DB 시드 보존(R0-2)

- 새 마이그레이션은 만들지 않았다. 운영 값 = 코드 기본값이라 문서 절차로 충분하다.
- 에어쉽 `docs/new-site-deploy.md` 2절에 「`JP:air` 덮어쓰기」 절차와 확인 조회를 넣었다.

### 검사 CI(R0-3)

- `npm run check`(`scripts/run-checks.mjs`): `src/**/*.check.ts`·`scripts/*.check.mjs` 등 259개. 제외 4개(이유는 파일 주석).
- `.github/workflows/checks.yml`: 배포(`server-image`)와 별도. 막지 않는다.
- 새 검사 `money-pairs.check.ts`: 웰컴 3000·보증금 10%·수수료 485·회비 3900 의 TS ↔ 최신 SQL.
- 결과(로컬·Actions 같음): 259개 중 258 통과, 1 실패(`support-ai`, 코드 결함).

| 검사 | 판정 | 처리 |
|---|---|---|
| payment-methods(2건) | 낡음 | 게이트 변수 이름(`payKind`)·간편결제 원화(10/29) 반영 |
| estimate-quote | 낡음 | 무게별 운임 표의 `calcRate` 허용(b051c08d) |
| llms-txt | 낡음 | `isMall()` 조건 반영 |
| jp-detail-display | 낡음 | 기본 정보 없는 일시 장애 = noindex(aa29e345) |
| localized-head(2건) | 낡음 | 홈 브랜드 제목(48494dee), 홈 FAQPage 노드 |
| i18n-dictionaries | 낡음 | 하네스에 사이트 설정 모듈 |
| ui-strings(2건) | 낡음 | 요루 전용 메뉴 이름 허용, 하네스 `window.location` |
| voucher-wording | 낡음 | 나중 재정의 함수·어드민 「통관 예치금」 허용 |
| auction-tobe, product-detail-ux | 낡음 | 총액 줄 위치(11/15), 셀러 칸 셀러 전용(adbb7307) |
| korea-topics, kr-musinsa-retry, shopping-ux, ForwardingApplyForm | 낡음 | 비교 페이지 공개, 무신사 서명 주소, 모듈 대역 추가 |
| auction-stage | 통과 | 이 PC 경로 문제는 러너(esbuild 묶음)에서 재현 안 됨 |
| admin-management, admin-operations | 낡음 | 2026-09 개편 일회성 가드라 CI 에서 뺌 |
| similar-items | 해당 없음 | 메루카리 실서버 호출이라 CI 에서 뺌 |
| **support-ai** | **코드 결함** | 고치지 않음(아래) |

### 「6%」 숨김

- 고객 화면 문구(ko/en/ja `est.note`)에는 이미 수치가 없었다. `estimate.tsx` 가 `{spread}` 변수로 「6%」를 넘기기만 했다.
- 변수 전달과 `NEGO_FX_SPREAD_PCT` 를 지웠다. 화면 표시는 그대로다. 계산은 안 바뀌었다(견적 6건 금액 고정 검사).
- 다른 노출: 고객 화면·FAQ·블로그·locale·llms.txt·콘텐츠에서 환율 가산 수치 0건(grep). 남은 곳은 어드민 정산 화면 내부 계산과 주석뿐이다.
- 번들의 상수 `0.06`(클라이언트 견적 계산)은 그대로다. 서버 계산으로 옮기는 일은 R12.

### Ren 이 알아야 할 것

- **AI 상담 지식에 변수가 채워지지 않은 문구가 있다.** `buildKnowledge` 가 요금 안내 문구의 `{cutoff}`·`{low}`·`{high}`·`{ex}`·`{exFee}`·`{date}`·`{kg}` 를 못 채운다(`KNOWLEDGE_VARS` 에 없음). 송금료 경계(¥25,000)·¥180/¥250 안내가 AI 에게 빈칸으로 간다. 돈 안내·고객 화면 결함이다. 고치지 않았다.
- 새 DB 를 만들면 일본 항공 요율이 7/28 옛 값으로 들어간다(175구간 전부 운영보다 낮다). 절차서대로 덮어써야 한다.

### R1 이 알아야 할 것

- 기준선 md5 표가 있다. R2(도메인 호출) 교체 전후로 `functions-md5.tsv` 와 비교하면 바뀐 함수가 바로 보인다.
- `request_voucher_refund` 는 보안 담당이 동적 교체한 상태다. 원문 대조는 파일이 아니라 운영 정의(`functions.sql`) 기준으로 한다.
- 검사 실패 1건(`support-ai`)이 남아 있어 `checks` 워크플로는 빨간색이다. 고치면 초록이 된다. 그 뒤에 배포 관문으로 올릴지 정한다(제안: 1주 초록 유지 뒤 `server-image` 의 `needs` 로).
- 리허설(G1)에서 시드 `JP:air` 를 덮어써야 운영과 같은 견적이 나온다.

## R1 결과 (2026-12-03)

에어쉽 커밋 `a0ca904e`(`migrate-vercel`). 운영 DB·설정은 읽지도 바꾸지도 않았다(리허설은 이 PC 의 로컬 Postgres). `npm run check` 259개 전부 통과.

### 로컬 DB 리허설(R1-1)

- 이 PC 에 Docker·psql·supabase CLI 가 없다. 관리자 권한 없이 휴대용 Postgres 17(npm `@embedded-postgres/windows-x64` 의 바이너리, 40MB)을 세션 임시 폴더에서 띄웠다.
- 장치: 에어쉽 `scripts/rehearsal/`(`replay.mjs`·Supabase 기본 요소 스텁·가짜 `pg_cron`·`pg_net`·사전 시드·post). 사용법은 `docs/new-site-deploy.md` 3-2절.
- 날것 재생(사전 준비 없음): 340개 중 310개 적용, 30개 실패.

| 멈춘 곳 | 원인 | 푼 방법 |
|---|---|---|
| `cron.schedule` 쓰는 9개(첫 `20260919100000`) | Supabase 가 켜 두는 `pg_cron`·`pg_net` 없음 | 스텁에서 두 확장을 먼저 켠다(새 프로젝트도 대시보드에서 먼저 켠다) |
| `20261002090000` | 예상대로 mellowdazzle·pjw8203 2계정과 `integration_secrets(web_push)` 행이 없음 | 사전 시드(가짜 계정 2·빈 행) → 끝난 뒤 정리 |
| `20261116150000` | 크론 `seo_indexnow_daily`(문서 SQL 로 등록) 없음 | 자리표시 작업 사전 시드 |
| 14개 파일(`ds_money`·멤버십 3개·`card_topup` 2개·경매 2개 등) | 그 시점 운영 본문 md5 를 단언하는 사전 점검 | 점검 전용 DO 블록만 빼고 다시 적용. 파일은 그대로 |
| 나머지 | 위의 연쇄 | 위로 해결 |

- 사전 준비 뒤: **335/340**. 남는 멈춤 5개(풀지 않음).

| 파일 | 이유 | 영향 |
|---|---|---|
| `20260925003500_ds_outbound` | 작업 블록 안에서 운영 본문 md5 확인 뒤 글자 치환. 레포 정의 18개가 그때 운영 본문과 다르다 | 드롭쉬핑 출고 가드 없음. `004000`·`004100` 연쇄 실패(`ds_*` 76개 없음) |
| `20261008110000_alimtalk_refund_all` | 같은 방식(`admin_refund_order`) | 전액 환불 알림톡 이벤트 이름이 옛 값 |
| `20261203103000_function_grants_rate_guard` | 같은 방식(30개 함수에 `_rate_guard` 삽입, 첫 멈춤 `redeem_coupon`) | 호출 한도·권한 회수 없음 |

- 시드 뒤 덮어쓰기: `JP:air` 175구간을 기준선 값으로(1kg ¥1,524 확인).
- 돈 규칙 대조(기준선 `functions-md5.tsv` 563개): 같음 415, 다름 70, 없음 78.
  - **운영 본문 일부가 CRLF 줄바꿈이다.** `_bid_deposit_krw` 는 글자가 같은데 md5 가 달랐다. 본문 줄바꿈만 CRLF 로 바꾸면 운영 md5 와 같다. 이렇게 맞는 함수가 31개다. 대조는 두 md5 를 다 본다.
  - 돈·외부호출 30개 중 다른 것은 R0 이 아는 3개뿐(`_voucher_charge_bonus`·`request_voucher_refund`·`voucher_charge_pending_alert`).
  - 다른 70개 중 50개는 위 3개 파일 몫이다. 20개는 원인을 조사하지 않았다. 돈 경로가 섞여 있다: `pay_order_upfront`·`voucher_cash_balance_of`·`voucher_my_balances`·`confirm_voucher_entry`·`admin_refund_shipment`·`admin_mark_shipments_paid`·`_cn_purchase_fee_guard`.
- 결론: **지금 「새 DB = 마이그레이션 순서대로」는 운영과 같은 DB 를 못 만든다.** 파일을 안 고치는 원칙 안에서는 남은 3개를 풀 수 없다.
- 새 DB 에 같이 들어가는 다른 사이트 흔적: `sites` 의 airship·jpmall 행, TOMO 연결 시스템 회원 1명(`20261128100000`), `ops_settings.lotos_sender`(富里·S & T), 에어쉽 주소를 부르는 크론 4개·함수 4개. 크론은 24개만 생긴다(운영 41개, 나머지는 `docs/setup-*-cron.sql`).

### 금지 문자열 현황(R1-2)

- 가짜 고객사 Testmall(`testmall.example`, 가짜 회사 정보, 프리셋 `airship` + `flagship:false`)을 서버 env `TEST_SITE_ROWS` 로 넣는 장치를 `brand.ts` 에 더했다. env 가 없으면 사이트 목록이 그대로다.
- 에어쉽·요루 33경로 전후 비교: 66개 중 64개 같음. 다른 2개는 홈(실시간 상품 피드)이고, 같은 빌드를 두 번 받아도 다르다(`/korea` 도 그렇다).
- 검사: 에어쉽 `scripts/forbidden-strings.mjs`. CI 는 `checks.yml` 의 `forbidden-strings` 작업(표시 전용).
- **고객 눈에 보이는 글 563건**(페이지 441 + 서버 글 122). 빌드 묶음 3,367건(느슨한 지표). 출처 파일 383개·1,976건.

| 문자열 | 건수 |
|---|---|
| AirShip | 294 |
| 에어쉽·에어십 | 108 |
| YORU·요루 | 72 |
| airship.click | 69 |
| 에어리 | 15 |
| 몽상앤코 | 4 |
| 富里 | 1 |

사업자번호·통신판매번호·대표명·회사 주소·전화·S & T·mellowdazzle·エアシップ 는 보이는 글에서 0건이다(빌드 묶음에는 있다). 허용 목록: `airship.lang`·프리셋 이름 등 내부 식별자.

페이지 흔적의 위치(로컬 HTML 분류, 근사):

| 위치 | 건수 | 내용 |
|---|---|---|
| `window.__SITES__` | 192 | 모든 페이지에 다른 사이트(에어쉽·요루) 이름·도메인 목록을 내보낸다 |
| `<head>` | 57 | 제목·설명의 「에어쉽(AirShip)」(사전 키) |
| SNS 링크 | 44 | 꼬리말 `@airship_kr` 유튜브·X 등 |
| JSON-LD | 36 | org schema·FAQPage |
| 블로그 | 81 | `/blog` 글 목록 본문·데이터 |
| 그 밖 본문 | 약 50 | FAQ·메루카리·약관 문구, rss 5, llms.txt 2 |

서버 글 122건: AI 상담 프롬프트 3언어 75, 메일 6종 38, 결제창 9(설정 없을 때의 상수 `AirShip`·`airship.click`).

### 트랙별 작업 목록 갱신(R1-3, 건수 많은 순)

| 트랙 | 이 트랙 몫(보이는 글) | 주요 출처 | 끝나면 |
|---|---|---|---|
| R4 기능 스위치·`tenant` 프리셋 | 약 320 | `__SITES__` 주입(`brand.ts allSites`·`__root`), SNS 기본값(프리셋), 블로그·rss·llms 끄기 | 563 → 약 240 |
| R3 AI·메일·결제창·org schema | 약 160 | `support-ai.server.ts`·`ai/guard.ts`·`ChatWidget.tsx`(에어리), `onboarding-mail.ts`·`unpaid-mail.ts`·`campaign-mail.ts`, `stripe-brand.ts` 상수, `org-schema.ts` | 서버 글 0, JSON-LD 0 |
| R5 사전 덮어쓰기 | 약 90 | `locales/ko·ja·en.json`(533건, 정적 최다), `mall-copy.ts`, 화면 문구 | `<head>`·본문 0 |
| R6 약관 본문 | 약 15 | `terms`·`refund`·`privacy` | 약관 3쪽 0 |
| R2 도메인 호출 | 화면 0 | 크론 4·함수 4(리허설 DB) | DB 의 `airship.click` 호출 0 |
| R7 거래처·R8 Stripe 가격 | 화면 0 | 알림톡 UUID, 가격 id | 변화 없음(코드 지표) |

- 추천 순서(사고 최소 기준): **R4 를 R2·R3 과 같이 앞으로.** `__SITES__` 가 고객사 방문자에게 다른 고객사·에어쉽 도메인을 보여 준다. 건수도 가장 크다. 그다음 R3 → R5 ∥ R6 → R2 → R7 → R8 → R9 → R10.
- R9·R10(돈) 전에 할 일: 원인 미조사 20개 함수(위)를 운영 정의와 대조한다. 새 DB 돈 함수가 운영과 다르면 「시험 사이트에서 다른 값」 증명이 무의미하다.

### Ren 이 정할 것

| # | 정할 것 | 추천 |
|---|---|---|
| 1 | 새 사이트 DB 시작점 | ⭐ 운영 스키마 스냅샷(함수·표·정책 정의, 데이터·비밀 없음)을 기준으로 쓰고, 그 뒤 마이그레이션만 재생. 지금 방식(전부 재생)은 함수 70개가 다르고 78개가 없다 |
| 2 | 고객사 페이지의 `__SITES__` 목록 | ⭐ 그 사이트 자기 행만 내보낸다(R4 에 넣음). 에어쉽·요루 출력은 그대로 |
| 3 | R4 를 앞당길까 | ⭐ 앞당긴다(R2·R3 과 나란히) |

## R4 결과 (2026-12-03)

에어쉽 커밋 `f0224147`(`migrate-vercel`). 운영 DB·`sites` 행은 바꾸지 않았다(스위치·프리셋은 코드 기본값). 절차서는 에어쉽 `docs/new-site-deploy.md` 3-4절.

### 스위치와 기본값

| 스위치 | 에어쉽 | 요루 | `tenant` | 꺼지면 |
|---|---|---|---|---|
| `blog` | 켜짐 | 켜짐 | 꺼짐 | `/blog`·`/blog/*`·`/rss.xml` 404, 푸터·「읽어 보면 좋은 글」 숨김 |
| `faq` | 켜짐 | 켜짐 | 꺼짐 | `/faq` 404, 푸터 링크 숨김 |
| `llmsTxt` | 켜짐 | 켜짐 | 꺼짐 | `/llms.txt` 404 |
| `membership` | 켜짐 | 켜짐 | 꺼짐 | 화면·`/api/membership/*`·`/api/stripe/membership` 404, 메뉴·카드·탭 숨김 |
| `auction` | 켜짐 | 켜짐 | 꺼짐 | `/auction/bids`·`/api/auction/my-live`·`seller-cancels`·`evidence` 404, 입찰 패널·창 숨김 |
| `negotiation` | 켜짐 | 켜짐 | 꺼짐 | `/negotiate`·`/api/negotiation-notify`·`/api/negotiation/track` 404, 협상 버튼·메뉴 숨김 |

- 요루: 코드로 확인했다. 블로그·FAQ·rss 경로는 열려 있고(푸터 링크만 숨김), llms.txt 는 요루용 본문, 멤버십·경매·협상 메뉴도 열려 있다. 그래서 전부 켜짐이다.
- 정본 `src/lib/site-features.ts`. 덮어쓰기는 `sites.config.features`. 에어쉽·요루는 칸이 없어 `__SITE__` 출력이 그대로다.
- 서버 가드는 `server.ts` 에서 라우터 전에 돈다. 결제 웹훅·크론·어드민은 닫지 않는다.
- 추천 보상·웰컴 바우처 표시·`bankSms`·`jpContent`·주제 랜딩 스위치는 만들지 않았다. `tenant` 는 `flagship:false` 라 이미 요루와 같은 「몰」 규칙을 탄다(사이트맵·색인은 포지션 페이지만, 푸터 카테고리·주제 숨김, org schema 는 자기 이름).

### `tenant` 프리셋

- 회사 정보·고객센터 메일 빈 값, SNS·카카오 없음(푸터·sameAs 에 안 나옴), 네이버 인증 없음, 스위치 전부 꺼짐.
- 그대로 물려받는 것: 상담원 그림(에어리)·공유 이미지·탭 아이콘. `icons` 칸을 넣으면 바뀐다.
- head 제목·설명·JSON-LD: 이미 `isMall()` 경로(사전 치환·몰 org schema)라 시험 사이트의 로그인·가입·장바구니·결제·요금·약관 일부 페이지에서 0건이다.

### `window.__SITES__`

- 용도(코드 확인): 브라우저에서는 어드민만 쓴다(「보는 사이트」 `admin-site.ts`, 주문 배지 `BrandTag.tsx`·`admin/route.tsx`). `siteForHost`·Turnstile 허용 도메인은 서버 캐시 목록을 쓴다. 에어쉽·요루가 브라우저에서 서로를 알아야 하는 기능은 어드민 사이트 전환뿐이다.
- 처리: `tenant` 사이트는 자기 행만 내보낸다. 에어쉽·요루는 전체 목록 그대로. 고객사 어드민은 자기 사이트만 보면 되므로 로그인 뒤 따로 받는 경로는 만들지 않았다.

### 시작 검사

- `tenant` 만 검사한다: 회사 정보 5칸(본사이트 사업자번호면 실패), `config.email`, `config.stripe.displayName`, env `RESEND_FROM`, env `DEFAULT_SITE_KEY` = 자기 키, 약관 본문(R6 전이라 항상 「없음」).
- 하나라도 빠지면 `/signup`·`/api/checkout/*`·`/api/orders/pay-upfront`·Stripe 결제창·충전·앱 결제·멤버십 API 를 503 으로 닫는다. 로그인·웹훅·환불·어드민은 열어 둔다.
- 표시: 서버 로그 `[site-setup]`(사이트마다 한 번), 어드민 홈 상태 띠 맨 앞 「사이트 설정 미완료 — 가입·결제 닫힘」, 브라우저 `window.__SITE_CLOSED__`.

### 금지 문자열(Testmall = `tenant`)

| | 전(R1 뒤 최신 코드) | 후 |
|---|---|---|
| 고객 눈에 보이는 글 | 557 | **170** |
| 페이지 | 435 | 48 |
| 서버 글 | 122 | 122 |
| 빌드 묶음(느슨한 지표) | 1,512 + 1,855 | 같음(늘지 않음) |

- R1 의 563 은 그 뒤 다른 커밋으로 557 이 됐다. 줄어든 것 387건(목표 약 320).
- 문자열별(후): AirShip 100, 에어쉽 30, airship.click 21, 에어리 15, 몽상앤코 3, 富里 1, 요루 0.

| 남은 출처 | 건수 | 트랙 |
|---|---|---|
| AI 상담 프롬프트 3언어 | 75 | R3 |
| 메일 6종 | 38 | R3 |
| 결제창(설정 없을 때 상수) | 9 | R3(또는 `config.stripe`) |
| `/mercari` 11, `/calculator` 6, `/tracking` 6, `/guide`·`/forwarding`·`/china`·`/korea` 각 3, `/support` 1 | 36 | R5(사전 문구) |
| `/terms` 5, `/refund` 4 | 9 | R6 |
| `/news` 2 | 2 | 로컬에 DB 가 없어 500 화면. 실제 원인은 시험 못 함 |
| `/about` 富里 1 | 1 | 센터 주소 코드 기본값(`center_addresses`) |

### 불변 증명

- 에어쉽·요루 33경로씩 66개를 바꾸기 전 빌드(`a0ca904e`)와 바꾼 뒤 빌드로 받아 비교했다(`compare-dumps.mjs`). 다른 것은 두 홈뿐이다. 홈의 차이는 SSR 시각 값(`at:`) 한 곳이고 길이·boot 스크립트·푸터가 같다.
- `npm run check` 261개 전부 통과(rebase 뒤). 새 검사 `site-features.check.ts`: `tenant` 에서 멤버십·경매·협상 API 8개가 404 `feature_off`, 가입·결제 6경로 503. 에어쉽·요루는 같은 경로가 전부 통과.
- GitHub Actions: `checks` #10 초록(자체 점검 261개 통과), `forbidden-strings` 171건(페이지 49 + 서버 글 122, 로컬보다 1건 많음 — CI 빌드와 rebase 뒤 코드 차이, 원인 미조사). `server-image` 는 #167(이 커밋)이 다음 푸시 때문에 취소됐고, 이 커밋을 포함한 #168(`ab544a1`) 이 초록이다.
- 운영(배포 뒤, `lang=` 없이): 운영 첫 화면 번들에 새 코드(`__SITE_CLOSED__`)가 들어 있다. `airship.click`·`yoru.help` 의 `/blog`·`/faq`·`/membership`·`/auction/bids`·`/negotiate`·`/llms.txt`·`/rss.xml`·`/signup` 은 배포 전과 같이 200, 바이트 수도 같다. `/api/membership/quote`·`/api/auction/my-live`·`/api/negotiation/track` 은 전과 같이 401(인증 필요 = 가드 통과).
- 빌드 서버 실측: `testmall.example` 에서 멤버십·경매·협상 API 404, `/api/checkout/pay`·`/signup` 503, `/blog`·`/llms.txt` 404. 같은 서버의 `airship.click`·`yoru.help` 는 가드를 지나 핸들러까지 간다(로컬 DB 없음이라 500·401).

### 보류한 것

- **브라우저가 Supabase 를 바로 부르는 돈 경로는 못 막았다.** 입찰(`create_auction_bid`·`raise_auction_bid`·`set_auction_bid_*`), 협상(`negotiation_requests` insert·`nego_deposit_hold`·`nego_deposit_bank_request`), 가입(`auth.signUp`). 화면 진입점만 숨겼다. 막으려면 DB 쪽 가드(마이그레이션)가 필요하다. 운영 DB 변경 금지라 하지 않았다. 새 고객사 DB 용 절차(가입 끄기, `revoke execute`, insert 정책 삭제)를 절차서 3-4에 적었다. 리허설로 검증하지 않았다.
- 요루 SNS·`__SITES__`·블로그는 그대로 뒀다(지금 동작).

### R3 이 알아야 할 것

- `tenant` 사이트는 `site().social` 이 빈 값이다. 메일의 카카오 링크(`kakaoChannelFriend()`)는 빈 칸이면 `/friend` 가 된다. 메일 본문을 바꿀 때 빈 칸이면 문단을 빼야 한다.
- 남은 서버 글 122건이 전부 R3 몫이다. 결제창 9건은 `config.stripe` 를 넣으면 사라지지만, 시작 검사가 `stripe.displayName` 을 필수로 보므로 R3 에서는 상수 기본값만 고치면 된다.
- `tenant` 는 `flagship:false` 라 `isMall()` 이 참이다. 요루용 분기(`preset === "luxury"`)와 섞지 말 것. `mall-copy.ts` 의 에어리 치환은 `luxury` 가 아니면 「상담원」이다.
- 금지 문자열 검사의 Testmall 은 이제 `tenant` 프리셋이다. 기준선은 170건.

## R3 결과 (2026-12-03)

에어쉽 커밋 `eb18216c`(서버 글 사이트화, 외부 고객사만 바뀜)·`e7cbdbaa`(요루 표기, 요루만 바뀜) — `migrate-vercel`. 운영 DB·`sites` 행은 바꾸지 않았다. 실제 AI 호출·메일 발송·결제 세션 생성은 하지 않았다. 정본 코드 `src/lib/site-text.ts`, 절차서 에어쉽 `docs/new-site-deploy.md` 3-5절.

### 설정화한 항목

| 글 | 바꾼 방식 | `tenant` 값 |
|---|---|---|
| AI 상담 프롬프트(채팅 3언어) | `textBrand()` + `siteText()`. 캐릭터 문장·✈·꺼진 기능 줄·링크를 조건으로 뺀다 | 이름·영문 이름·도메인·운영사 `company.name`·상담원 `config.ai.persona`(기본 상담원/Assistant/アシスタント)·서비스 한 줄 `config.ai.serviceLine`(없으면 `description`) |
| AI 지식(안내 문구·자동 답변) | 문구마다 `siteText`. 꺼진 기능 키(`guide.auction`·`member*`·`auc*`·`bid*`·`nego*`)·그 경로 답변 제외, 「이 사이트에서 제공하지 않아요」 한 줄. 캐시 키 = 사이트+언어 | 센터 안내 `config.ai.centers`(없으면 코드 문구) |
| AI 도움 고정부·주제 지식 | 서비스 문장 교체 + `siteText`. 경매 주제·경매 화면 문단 제외 | 같음 |
| 직원용 AI(답변 초안·분류·통관 안내·결정 요청·판매자 메시지·아침 요약) | 호출부에서 `siteText(프롬프트)`. 내보낸 상수는 그대로(검사가 읽는다) | 초안 인사 「안녕하세요, ○○입니다」 |
| 채팅 거절 고정 문구(`guard.ts`) | guard.ts 무변경, 호출부(`cleanAiText`·`api/support-ai`)에서 `siteText` | 영문 이름 |
| 메일 전부 | `sendEmail` → `mailOut`(utm 뒤 `siteText`). 링크·수신거부 주소·본문 브랜드·utm 도메인 | 사이트 주소·메일 |
| 메일 꼬리말 카카오 | `kakaoContact()` — 채널이 비면 「사이트 채팅으로」 | 문단 대신 채팅 문구 |
| 결제창(설정 빈 칸) | `tenantStripeDefaults` — 에어쉽 상수가 새지 않게 | 이름 = 사이트 이름, 아이콘 = `<주소><icons.apple 또는 /apple-touch-icon.png>`, 문의처 = 메일 |
| 수신거부 화면 | `lib/unsubscribe-page.ts` | 사이트 이름·`/profile`·메일 |
| `/ja/tokushoho` 제목·설명·회원 문구 | getter | 영문 이름, 멤버십 꺼지면 회원 문구 뺌 |

요금 숫자는 `fees-vars` 그대로다(고객사별 요금은 R9·R10).

### 에어쉽·요루 불변 증명

- 렌더 비교(일회성 스크립트, 바꾸기 전 `0b88ef2c` 와 뒤): 에어쉽·요루 각 42개 글이 바이트 동일. 결제창(브랜드·아이콘·태그·안내 3언어)·광고/온보딩 2종/미결제 3종 메일(원문과 보내는 최종본)·AI 상담 프롬프트 3언어 × (비로그인, 로그인+화면)·AI 도움·통관 안내 3언어·거절 문구 3언어·직원용 6종·org schema·特商法·llms.txt·수신거부 완료 화면. 수신거부 오류 화면은 옛 상수를 직접 재구성해 같음을 확인.
- 상시 검사 `site-text.check.ts`: 에어쉽·요루 AI 상담 프롬프트(지식·보안 규칙 제외)·AI 도움 고정부·메일 5종·수신거부 화면 sha256 고정, `siteText`·`mailOut` 무변경. `tenant` 는 같은 글 + 결제창·직원용 초안·통관·거절·特商法에 금지 문자열 0건.
- `npm run check` 263개 통과. GitHub Actions `checks` #14·`server-image` #171 초록.
- 66쪽 전후 HTML(`d2dd5d9c` 빌드 vs 최종 빌드, `compare-dumps.mjs`): 다른 것 4개. 두 홈은 SSR 시각(`at:`)만, 두 sitemap 은 홈 `<lastmod>` 2026-12-01 → 2026-12-03 만 다르다. lastmod 는 파일 커밋 날짜라 요루 커밋이 `routes/index.tsx`(티켓 그림)를 고친 결과다.

### 요루 전 → 후(별도 커밋 `e7cbdbaa`, Ren 「요루 표기 ㄱ」)

| 곳 | 전 | 후 |
|---|---|---|
| `/api/unsubscribe` 화면 제목 | 수신거부 - AirShip | 수신거부 - 요루 |
| 같은 화면 프로필 링크·오류 문의 메일 | `https://airship.click/profile`·`help@airship.click` | `https://yoru.help/profile`·`contact@yoru.help` |
| `/ja/tokushoho` 제목·설명(메타 포함) | AirShip（エアシップ） | YORU |
| 같은 쪽 代行手数料 줄 | AirShipメンバーは無料 | YORUメンバーは無料 |
| 블로그 글 publisher 로고(JSON-LD) | `https://yoru.help/favicon.png`(에어쉽 마크) | `https://yoru.help/yoru-apple-touch-icon.png` |
| 홈 웰컴 바우처 티켓 그림 로고 | `/favicon.png` | `/yoru-apple-touch-icon.png`(SSR 에 안 나오는 슬라이드라 HTML 비교에는 없음) |

- 회사 칸(몽상앤코)은 그대로. 요루 빌드 전후 비교에서 이 조각 외 차이 없음(조각만 바꾸면 전 = 후).
- llms.txt 문의 줄은 이미 `contact@yoru.help` 였다(바꿀 것 없음). 요약의 「같은 회사의 에어쉽과 같아요」는 사실 문장이라 두었다.
- 요루 AI 상담 프롬프트는 여전히 「AirShip 의 에어리」다(이 트랙 조건: 요루 출력 불변). 바꿀지는 I-8.

### 금지 문자열(Testmall = `tenant`)

| | 전(R4 뒤) | 후(로컬) | 후(CI #14) |
|---|---|---|---|
| 고객 눈에 보이는 글 | 170 | **48** | 50 |
| 서버 글(기존 범위: 결제창·메일 6종·AI 상담 3언어) | 122 | 0 | 0 |
| 서버 글(새로 센 것: AI 도움 3·통관 3·거절 3·직원용 5·수신거부·特商法) | 43 | 0 | 0 |
| 페이지 | 48 | 48 | 50 |

| 남은 출처 | 건수 | 트랙 |
|---|---|---|
| `/mercari` 11, `/calculator` 6, `/tracking` 6, `/guide`·`/forwarding`·`/china`·`/korea` 각 3, `/support` 1 | 36 | R5(사전 문구) |
| `/terms` 5, `/refund` 4 | 9 | R6 |
| `/news` 2 | 2 | 로컬 DB 없음 500 화면(원인 미시험) |
| `/about` 富里 1 | 1 | 센터 주소 기본값(`center_addresses`) |
| CI 만: `/` 요루 1, `/estimate` 에어쉽 1 | 2 | 원인 미조사(로컬 0) |

### 운영 확인(배포 뒤, `lang=` 없이, `/api/support-ai` 는 부르지 않음)

- airship.click: `/`·`/pricing`·`/guide`·`/fees`·`/mercari`·`/support`·`/terms`·`/ja/tokushoho`·`/llms.txt`·블로그 글 200. `/ja/tokushoho` 제목 「…｜AirShip（エアシップ）」, 블로그 publisher 로고 `/favicon.png`, 수신거부 화면 「AirShip」·`airship.click/profile` — 전과 같다. 배포 전환 중 `/pricing`·`/guide` 502 가 한 번씩 났고 곧바로 3회 연속 200.
- yoru.help: 수신거부 「요루」·`yoru.help/profile`, `/ja/tokushoho` 「…｜YORU」·「YORUメンバーは無料」(AirShip 0건), 블로그 publisher 로고 `yoru-apple-touch-icon.png`. `/`·`/guide`·`/fees`·`/terms`·`/llms.txt` 200.

### 보류한 것

- 센터 안내를 `ops_settings.center_addresses` 에서 읽는 것(C.1 설계). 대신 글 칸 `config.ai.centers` 를 만들었다. DB 를 읽게 하면 프롬프트 생성이 비동기가 된다.
- `guard.ts`(보안 담당 파일): 거절 문구는 호출부에서 바꿨다. 답변 링크 허용 도메인 `ALLOWED_LINK_HOSTS` 에 고객사 도메인이 없어 고객사 채팅 답변의 자기 도메인 링크는 지워진다(프롬프트가 상대 경로만 쓰게 해서 영향은 작다).
- 안내 문구 본문 안의 「멤버 무료」 같은 섞인 언급은 지우지 못했다(줄째 빼면 수수료 안내가 사라진다). 「이 사이트에서 제공하지 않아요」 줄로 막았다. 문구 정리는 R10.
- 기본 상담원 이름이 「상담원」이라 「AI 상담원 '상담원'」처럼 어색하다. 고객사가 `config.ai.persona` 를 넣으면 풀린다.
- 아이콘 칸이 없는 고객사는 결제창 아이콘·블로그 로고·티켓 그림이 에어쉽 마크 파일(`/apple-touch-icon.png`·`/favicon.png`)이다. 개설 때 `icons` 필수(R11 절차).
- 어드민 알림 템플릿 편집 화면의 기본 문구는 에어쉽 글이다. 보낼 때 `siteText` 가 바꾼다(미리보기 `renderOnboarding` 도 바꿈).

### R5·R6 이 알아야 할 것

- `siteText` 는 `mall-copy.ts` 의 `mallRename`(에어쉽·AirShip·에어리·승무원·✈ 치환)을 그대로 쓴다. R5 가 C.2 「나」로 `tenant` 의 에어리·승무원 치환을 끄면 서버 글이 영향받는다. `site-text.check` 가 금지 문자열로 잡는다. 끌 거면 `siteText` 에 그 치환을 옮긴다.
- AI 지식은 locale json 을 직접 읽는다(`support-ai.server.ts DICTS`). R5 의 `copy.{ko,en,ja}` 덮어쓰기를 AI 지식도 따르게 하려면 `lookup` 에서 같은 덮어쓰기를 읽어야 한다.
- 화면 챗봇 이름: 프롬프트 기본은 상담원/Assistant/アシスタント. 화면은 mall-copy 가 ko 만 「상담원」으로 바꾸고 en·ja 사전의 「Airy」「エアリー」는 남는다. R5 가 `config.ai.persona` 와 맞춘다.
- R6: 수신거부 화면은 `lib/unsubscribe-page.ts`, 特商法 행은 `content/ja/tokushoho.ts` getter. 약관 3쪽 문구는 손대지 않았다.

## R5 결과 (2026-12-03)

에어쉽 커밋 `9cb3ceab`(`migrate-vercel`). 운영 DB·`sites` 행은 바꾸지 않았다(코드 기본값만). `worker/`·`ai/guard.ts` 무변경. 절차서 에어쉽 `docs/new-site-deploy.md` 3-6절.

### 덮어쓰기 구조(C.2 「나」)

| 단계 | 내용 | 에어쉽 | 요루 | `tenant` |
|---|---|---|---|---|
| 1. 키 덮어쓰기 | `sites.config.copy.{ko,en,ja}`(ko 는 옛 `copyKo` 도). 변수 `{name}`·`{nameEn}`·`{domain}`·`{email}`·`{persona}` 를 `t()` 보간 전에 채운다 | 안 거침 | `copyKo` 그대로(같은 결과) | 기본 경로 |
| 2. 치환(예비) | 이름·영문 이름(조사 포함) | 안 거침 | 그대로 | 그대로 |
| 3. 치환(tenant 만) | `airship.click`·`help@airship.click`·몽상앤코·モンサンエンコ(→`company.ja.nameReading`)·에어리/Airy/エアリー(→`config.ai.persona` 3언어, 기본 상담원/Assistant/アシスタント)·「AirShip（エアシップ）」→영문 이름 1회 | — | — | 새로 |

- 한 함수(`mall-copy.ts rename`)를 화면 사전·라우트 문구(`siteCopy`·`pageCopy`)·서버 글(`siteText` → `mallRename`)이 같이 쓴다. AI 지식 `lookup` 은 `tenant` 일 때 `copyOverride` 를 먼저 읽는다(R3 메모).
- 화면 챗봇 이름: en 「Airy」·ja 「エアリー」가 `config.ai.persona` 로 바뀐다(프롬프트와 같은 값).
- 설계와 다른 점: 치환 규칙 2번(승무원→컨시어지·✈ 제거)은 `tenant` 에서도 **켜 두었다.** 끄면 `siteText`(서버 글)가 같이 바뀌고, 「승무원」(비행선 캐릭터)이 고객사 화면에 그대로 나온다. 「에어리어」 같은 오치환은 사전에서 0건을 확인했다(전 키 검사가 통과).
- 검사 `site-copy.check.ts`(새): `tenant` 로 사전 3언어 전 키를 화면 경로로 돌려 금지 문자열 **0건**, 덮어쓰기 3언어·변수 5종, AI 지식이 덮어쓴 값을 읽음, 에어쉽·요루 `siteCopy`·`pageCopy` 무변경·요루 `copyKo` 결과 = R5 전 식.
- 일회 실측(빌드 서버, `tenant`): `/en`·`/ja` 각 12쪽(홈·요금·가이드·계산기·배송조회·고객센터·회사 소개·장바구니·로그인·견적·메루카리 검색·개인정보)에 이름·주소·회사 흔적 0건(상담원 그림 파일명 `airy-avatar` 만 — 검사 기준상 제외).

### 36건 처리 표

| 경로 | 건수 | 출처(확인) | 판단 | 처리 |
|---|---|---|---|---|
| `/mercari` | 11 | 라우트에 박힌 keywords 1·FAQ JSON-LD 2·본문 3, 공용 `ServiceLanding` 「지금 에어쉽에서 시작하세요」1, CSS 클래스 4 | 메루카리 **가격협상** 안내 화면 = 협상 기능 | `negotiation` 스위치로 `/mercari` 만 404(상품 화면 `/mercari/search`·`/item` 은 그대로). 문구도 `siteCopy` 로 감쌌다(켠 고객사용). 「AirShip 멤버 2%」 같은 멤버 언급은 이름만 바뀐다(R10) |
| `/calculator` | 6 | head 상수 4(`CALC_HEAD_KO`·keywords), CSS 1, 설명 중복 1 | 일반 도구 — 그대로 내도 된다 | `pageCopy`(키 `seo.calculator.*` 덮어쓰기 → 없으면 치환)·keywords `siteCopy` |
| `/tracking` | 6 | 같은 구조 | 일반 도구 | 같음 |
| `/guide` | 3 | keywords 1, CSS 2 | 일반 안내 | keywords `siteCopy`. 센터 카드는 꺼진 센터를 뺀다 |
| `/forwarding` | 3 | JSON-LD 이름 1, 센터 사진 파일명 2 | 중국 배송대행(후이저우 센터) — 에어쉽 운영 | `centers.cn` 스위치(tenant 기본 꺼짐) → 404. 이름 `siteCopy` |
| `/china` | 3 | keywords 2, JSON-LD 이름 1 | 중국 센터 | `centers.cn` → 404 + `siteCopy` |
| `/korea` | 3 | keywords 2, JSON-LD 이름 1 | 한국 센터 | `centers.kr` → 404(`/korea/*`·`/kr/*`·`/api/kr/*`) + `siteCopy` |
| `/support` | 1 | head 제목 「… - AirShip」(설명 기본값도) | 일반 | `siteCopy` |

- CSS 클래스(`airship-hero-wash`·`rise`·`arc`, 8건)는 고객 눈에 안 보이는 식별자라 검사 허용 목록에 넣었다(`lift`·`pulse` 도). 이름을 바꾸면 에어쉽 HTML 이 바뀐다.
- 센터 스위치 `features.centers.{cn,kr}`: 에어쉽·요루 켜짐(= 지금), `tenant` 기본 꺼짐. 일본은 스위치를 만들지 않았다(홈·검색·장바구니 자체라 끄는 칸이 사고만 만든다). 숨는 곳: 헤더 탭(`tenant` 는 켠 센터 탭만 — 기본은 지금처럼 일본 탭만), 하단 탭 배송대행, 가이드 센터 카드, 회사 소개 서비스·센터 카드, 일본어 푸터 「韓国購入代行」, AI 답변 링크(`linkOn`).
- 덤으로 고친 R4 누락: 홈 기본 배너의 멤버십·협상·경매 장이 꺼진 사이트에서도 404 링크로 나가던 것을 뺐다.

### 기타 5건 원인

| 건 | 원인(확인) | 처리 |
|---|---|---|
| `/news` 2 | 500 은 로컬에 DB 가 없어서다(에어쉽·요루도 로컬 500). 2건은 500 과 무관하게 `lib/news-head.ts` 의 「| 에어쉽(AirShip)」 고정 제목(title·og:title) | 소식은 본사이트가 모아 쓰는 글이라 `/news/*` 를 `blog` 스위치에 묶었다(tenant 404). 제목·Article 작성자도 `siteCopy` |
| `/about` 富里 1 | `lib/mailbox.ts CENTER_ADDRESS`(코드 기본 일본 센터 주소) | `tenant` 는 자기 DB `ops_settings.center_addresses` 에 **저장된** 값만(코드 기본값 미사용, `useSavedCenterAddresses`), 없으면 주소 줄 숨김. 중국 주소 문구도 같다 |
| CI `/estimate` 에어쉽 1 | CI 빌드는 `VITE_SUPABASE_*` 가 있어 `/estimate` loader(`getHubReads`)가 블로그 글 목록을 SSR 데이터에 싣는다(화면 `ReadingList` 는 블로그 꺼짐이라 안 그리지만 데이터는 남음). 글 설명 「에어쉽 멤버십은 …」 | `getHubReads` 가 블로그 꺼진 사이트에 빈 목록. `/calculator`·`/pccc-check`·`/seller` 도 같이 막힘 |
| CI `/` 요루 1 | 같은 조건으로 재현한 빌드에서는 0건. 홈 SSR 에 메루카리 **실시간 상품 제목** 46건이 실린다. 정규식 `ヨル` 이 상품 제목(예 SPY×FAMILY 「ヨル」)에 걸린 것으로 판단(추정 — 그때 데이터는 남아 있지 않다) | 코드 문구가 아니라 처리 없음. 절차서 3-6 에 「데이터에 따라 0~n건」으로 적었다 |
| 영어 「air shipping」 | 사전 4키(항공 배송 뜻)를 `air\s?ship` 이 이름으로 셌다(페이지 0건, 새 전 키 검사에서 발견) | 검사 정규식 `air\s?ship(?!ping)` |

### 금지 문자열(Testmall = `tenant`)

| | 전(R3 뒤) | 후(로컬) | 후(CI 조건 재현: `VITE_SUPABASE_*` 넣은 빌드) |
|---|---|---|---|
| 고객 눈에 보이는 글 | 48 | **9** | 9 |
| 서버 글 | 0 | 0 | 0 |
| 남은 것 | — | `/terms` 5, `/refund` 4(R6) | 같음 |

- 줄어든 39건 = 코드 처리 31 + 검사 허용 목록(CSS 클래스) 8. 원인 불명 0.
- 빌드 묶음(느슨한 지표): 공개 1,535→1,493, 서버 1,885→1,857. 항목별로는 `エアシップ`·`몽상앤코` 칸이 1~2건 늘었다 — `mall-copy.ts` 치환 정규식 글자다.

### 에어쉽·요루 불변 증명

- 66쪽 전후 HTML(`602afcd3` 빌드 vs 최종 빌드, `compare-dumps.mjs`): 다른 것 2개 — 두 홈의 SSR 시각(`at:`) 한 곳뿐. 길이 같음. sitemap 은 이번에 같다.
- `site-text.check` 해시(에어쉽·요루 프롬프트·메일·수신거부) 그대로 통과 — `siteText` 를 `mallRename` 한 곳으로 합쳤어도 `tenant` 외에는 그대로.
- `npm run check` 264개 전부 통과(rebase 뒤 재실행). `localized-head.check` 는 head 시험 장치에 `mall-copy` 실모듈을 넣고, 푸터 정규식이 `linkOn("/korea") &&` 를 허용하게 고쳤다(에어쉽 결과 같음).
- 바꾼 화면 코드(헤더·하단 탭·푸터·가이드·회사 소개·홈 배너)는 `linkOn` 이 에어쉽·요루에서 항상 참이라 같은 배열이 나온다.

### 운영 확인(배포 뒤, `lang=` 없이)

- GitHub Actions: `checks` #16 초록(자체 점검 264개 통과), `forbidden-strings` **9건**(로컬과 같다, 페이지 9 = `/terms` 5·`/refund` 4, 서버 글 0, `/` 0·`/estimate` 0). `server-image` #173 초록.
- 운영 첫 화면 번들(`/assets/index-BulTXADB.js`)에 새 코드(`centers.cn`)가 들어 있다(airship.click·yoru.help 둘 다).
- 13쪽 × 2사이트(`/`·`/calculator`·`/tracking`·`/mercari`·`/china`·`/korea`·`/forwarding`·`/support`·`/guide`·`/about`·`/news`·`/estimate`·`/terms`)를 배포 전후로 받았다. 전부 200, 제목·「에어쉽/AirShip」 개수·「요루/YORU」 개수가 전과 같다. 바이트 수도 같다 — 홈 2개(실시간 상품)와 요루 `/korea`(-1,739바이트, 3회 다시 받아도 같은 값)만 다르다. `/korea` loader 는 실시간 한국 상품 줄(`getKrRails`)·배너를 싣고, 로컬 같은 조건 비교(데이터 없음)에서는 요루 `/korea` 가 전후 같았다. 그래서 데이터 차이로 판단했다(추정, 전 본문은 저장하지 않았다). 502 는 없었다.
### 보류한 것

- **센터 사진 파일명** `images/airship-shenzhen-center.webp`: cn 을 켠 고객사의 `/forwarding` 에 2건 남는다(사진도 에어쉽 센터). 파일 복사·교체는 그 고객사가 cn 을 켤 때.
- **에어쉽 사실 문구**(이름이 없어 검사가 못 잡음): 회사 소개 「일본 치바 센터·나리타 공항 근처」, 「일본·중국·한국에 있는 센터」, 가이드 센터 설명, 협상 안내의 「AirShip 멤버 2%」(멤버십 꺼짐인데 이름만 바뀜). 고객사가 `copy` 로 덮어야 한다(절차서 3-6 목록).
- `/seller`(3PL) 의 배송대행 카드 링크, `/china` 하위가 아닌 곳의 중국 언급 링크(콘텐츠 깔때기 등)는 손대지 않았다 — 눌러도 404.
- 요루: en·ja 상담원 이름 「Airy」·「エアリー」, `/calculator`·`/tracking` 등 라우트에 박힌 「에어쉽」은 그대로다(이 트랙 조건: 요루 출력 불변). 바꿀지는 I-8.
- 판매자 배송지 주소(`PURCHASE_CENTER_ADDRESS` 어드민 기본값)는 그대로 — 새 DB 는 설정 화면에서 넣는다.

### R6 이 알아야 할 것

- 남은 9건은 전부 약관 2쪽이다: `/terms` 5(head 제목·설명 2쌍 + 본문 「AirShip 멤버는 무료」 1), `/refund` 4(head 제목·설명 2쌍). head 는 `siteCopy`/`pageCopy` 로 바로 0건이 되지만, 본문은 C.3 대로 `site_documents`(운영 DB 새 표)가 정본이다. 본문이 없으면 `tenant` 는 그 페이지를 닫는다(에어쉽 본문 대체 금지).
- `/privacy` 는 지금 0건이지만 본문은 에어쉽 것이다(회사 칸만 설정). 같은 표로 옮긴다.
- 키 덮어쓰기(`copy`)는 약관 본문에 쓰지 말 것 — 사전 키가 아니고, 본문 내용 책임은 고객사 표에 둔다.
- 시작 검사 `siteSetupIssues` 의 `legal` 항목(지금 항상 「없음」)을 `site_documents` 3종 존재로 바꾸면 가입·결제가 열린다.
- 홈 SSR 의 실시간 상품 제목 때문에 CI 의 「YORU·요루」가 0~n건 흔들릴 수 있다. 0건 강제(`--strict`)를 켜기 전에 홈 상품 영역을 검사에서 빼는 규칙이 필요하다.
## R6 결과 (2026-12-03)

에어쉽 커밋 `ae4a6edc`(`migrate-vercel`). 운영 DB 에 새 표 `site_documents` 를 만들었다(추가만, 행 0건). `sites` 행·기존 표·함수·정책은 바꾸지 않았다. `worker/`·`ai/guard.ts` 무변경. 절차서 에어쉽 `docs/new-site-deploy.md` 3-7절.

### 표 `site_documents`(마이그레이션 `20261204090000`, 되돌리기 `.down.sql`)

| 칸 | 내용 |
|---|---|
| `site_key` | `sites(key)` 참조 |
| `kind` | `terms`·`privacy`·`refund`·`tokushoho` |
| `lang` | ko·en·ja |
| `title`·`body` | 제목·마크다운 본문(빈 값 불가, 본문 20만 자까지) |
| `version`·`effective_at`·`published` | 버전·시행일·게시 여부. 고유 (사이트, 종류, 언어, 버전) |
| `published_at`·`updated_by`·`updated_at` | 처음 게시 시각·고친 사람·시각(트리거가 넣는다) |

- 현재 게시본 = 게시됐고 시행일이 지난 것 중 가장 큰 버전. 조회 인덱스 `site_documents_current_idx`(게시본만).
- 한 번 게시한 버전은 본문·제목·시행일·버전을 고칠 수 없고 지울 수 없다(트리거 `_site_documents_guard`). 게시 내리기만 된다.
- RLS: 게시본은 anon·authenticated 읽기. 초안 읽기·쓰기는 `has_role admin`. anon 쓰기는 권한 오류.
- 特商法(`tokushoho`)은 종류에 넣었다. `tenant` 의 `/ja/tokushoho` 표는 에어쉽 한국 구매대행 요금·연락처를 쓰므로 고객사 본문으로 바꾼다. 가입·결제 필수 문서는 아니다.

### 화면

| 경로 | 에어쉽·요루 | `tenant` 게시본 있음 | `tenant` 게시본 없음 |
|---|---|---|---|
| `/terms`·`/privacy`·`/refund` | 코드 본문(그대로) | 요청 언어 게시본, 없으면 ko 게시본 + 한국어면 사업자 정보 표 | 「준비 중」(200, noindex) |
| `/ja/tokushoho` | 코드 표(그대로) | 일본어 게시본 | 「준비 중」 |

- 렌더 `lib/doc-markdown.ts`(서버 전용): 원시 HTML 은 글자로, 링크는 `https:`·`mailto:`·`tel:`·사이트 안 경로만, 그림은 대체 글자만. 본문에 `copy`·치환을 하지 않는다. head 제목·설명은 `siteCopy`.
- 서버(`server.ts`)는 `tenant` 요청일 때만 그 사이트 게시본을 1분 캐시에 싣는다. 에어쉽·요루는 DB 를 더 읽지 않는다. 못 읽으면 지난 캐시, 처음부터 못 읽으면 닫힘.
- 가입·결제 동의 문구: 결제 화면(`CheckoutSections`·`PaySummary`·`BuyNowSheet`)이 `/terms`·`/refund` 를 가리킨다. 그래서 `tenant` 는 게시본을 가리킨다. 가입 화면에는 약관 링크·동의 기록이 없다.
- 동의 기록: `shipments.terms_agreed`(참거짓)와 `auction_terms_consents.terms_v`(경매 전용 번호)만 있다. 약관 버전을 동의 기록에 묶는 구조는 없다(보고만).

### 시작 검사·어드민·서식

- `siteSetupIssues` 의 `legal` = ko 약관·개인정보·환불 게시본 3종. 단위 검사(`site-features.check`): 2종·다른 언어·시행일 전·게시 전이면 닫힘, 3종 + 다른 필수 설정이면 가입·결제 6경로 열림, 필수 설정 하나 빠지면 닫힘, 에어쉽·요루는 대상 아님.
- 어드민 `/admin/site-documents`(메뉴 콘텐츠 › 약관·정책 문서, 메뉴 권한 관례): 사이트 선택(`tenant` 만 편집, 에어쉽·요루는 「이 사이트는 코드 본문을 씁니다」), 종류·언어·제목·본문·시행일, 미리보기(서버 함수, 화면과 같은 변환), 초안 저장·저장하고 게시·게시 내리기·「이 본문으로 새 버전」, 필수 문서 상태 띠. `{{`·`[선택` 이 남으면 게시를 막는다.
- 초안 서식 `docs/templates/`: `terms-template.md`·`refund-template.md`·`privacy-template.md`·`README.md`. 회사·수수료·기한·센터·수탁자 등은 `{{…}}` 빈칸. 가격협상·경매·멤버십·바우처·배송대행·앱·사진 검색·분석 도구는 `[선택: …]` 블록. 사이트에 자동 적용되지 않는다. 금지 문자열 0건.

### 금지 문자열(Testmall = `tenant`)

| | 전(R5 뒤) | 후(로컬) | 후(CI `checks` #19) |
|---|---|---|---|
| 고객 눈에 보이는 글 | 9(`/terms` 5·`/refund` 4) | **0** | **0** |
| 초안 서식 | — | 0 | 0 |

- Testmall 문서 4종은 env `TEST_SITE_DOCUMENTS`(`scripts/forbidden/testmall-documents.json`)로만 준다. 운영 DB 에 Testmall 행을 넣지 않았다. 원시 `<script>` 를 넣어 글자로 나오는 것도 확인했다.
- 검사 대상에 `/ja/tokushoho` 를 더했다(34쪽).
- 홈 실시간 상품 제외 규칙(`stripLiveFeed`): `/` 에서 상품 상세로 가는 카드 링크(`…/mercari|auction/item/…`)와 SSR 데이터의 상품 제목 칸(`name`·`nameKo`·`title`·`titleKo`)을 빼고 센다. 홈의 문구·`__SITE__`·JSON-LD 는 그대로 센다.
- 엄격 모드: `checks.yml` 의 `forbidden-strings` 가 `--strict` 로 돈다. 1건이라도 있으면 그 작업만 실패 표시(작업 단위 `continue-on-error`). 배포 `server-image` 는 별도 워크플로라 막지 않는다. #19 는 0건이라 초록.

### 에어쉽·요루 불변 증명

- 34쪽 × 2사이트 전후 HTML(`9ce9f7b7` 빌드 vs 최종 빌드, `compare-dumps.mjs`): 다른 것은 두 홈(SSR 시각 `at:`)과 약관 4쪽(`/terms`·`/privacy`·`/refund`·`/ja/tokushoho`)이다. 약관 4쪽의 차이는 새 공용 묶음 파일(`SiteDocumentPage-*.js`) 미리받기 줄 1개와 라우터 미리받기 목록 1칸뿐이다. 그 둘을 빼면 바이트가 같다(head·본문·`__SITE__` 동일).
- 미리받기 줄을 없애려고 `LegalPage.tsx` 재수출을 시험했다. Rollup 이 순환 묶음 경고를 내고 줄도 안 없어져 되돌렸다. 미리보기를 서버 함수로 돌려 `/blog` 의 `marked` 묶음 분리는 없앴다.
- `npm run check` 266개 전부 통과(rebase 뒤). `site-text.check`·`site-copy.check` 그대로 통과. 새 검사 `site-documents.check`(XSS 16가지·정상 마크다운·게시본 고르기·시험 env·라우트 분기).
- GitHub Actions: `checks` #19·`server-image` #176 초록.

### 운영 적용·확인

- 되돌림 리허설(운영, 대시보드): 마이그레이션 전체를 DO 블록에 넣고 예외로 되돌렸다. 결과 `REHEARSAL_OK anon_sees=1 draft_deleted=1 edit-blocked delete-blocked dup-blocked fk-blocked`. 뒤에 표·함수 0개 확인.
- 로컬 리허설: `scripts/rehearsal/replay.mjs` 재생 345개 중 340개 적용(실패 5개는 R1 이 아는 것 그대로). 새 파일 충돌 없음. `supabase/tests/site_documents.rollback-test.sql` 14개 통과(관리자 쓰기·회원/익명 거절·게시본 고정·중복·제약).
- 운영 적용(대시보드, `begin … commit`): 성공. 표 행 0, RLS 켜짐, 정책 5개, 권한 anon SELECT·authenticated SELECT/INSERT/UPDATE/DELETE, 트리거 1개. 익명 REST 읽기 `[]` 200, 익명 쓰기 401(권한 오류).
- `supabase_migrations.schema_migrations` 에는 기록하지 않았다. 마지막 기록이 `20261121100000` 이고 12월 마이그레이션은 아무것도 기록돼 있지 않다(지금 관례).
- 운영 화면(배포 뒤, `lang=` 없이 curl): airship.click·yoru.help 의 `/terms`·`/privacy`·`/refund`·`/ja/tokushoho` 8쪽 전부 200. 배포 전과 비교해 자산 해시·미리받기 줄·Cloudflare 메일 가림 값을 빼면 같다. 보이는 글자는 8쪽 모두 같다.
- 어드민 `/admin/site-documents` 운영에서 열림(저장 안 함). 사이트 목록은 에어쉽·요루뿐이라 「코드 본문」 안내만 나온다.

### 보류한 것

- `tenant` 사이트의 실제 편집·게시 흐름(어드민 화면에서 저장→게시→화면 반영)은 운영에 `tenant` 사이트가 없어 브라우저로 돌려 보지 못했다. DB 규칙은 로컬·운영 리허설로, 화면 렌더는 Testmall env 로만 확인했다.
- 약관 버전을 동의 기록에 묶는 것(가입 동의 기록 자체가 없음).
- 사이트별 기본 언어 칸이 없어 기본 언어는 전역 ko 다.
- 수수료 설정을 바꾸면 「약관 본문 확인」 경고를 띄우는 것(C.3 규칙 3)은 R10 에서 한다.
- 어드민 안내 문구 「에어쉽 의」 띄어쓰기(사소, 다음 커밋 때).

### 남은 트랙이 알아야 할 것

- R2(도메인 호출): 이 트랙은 크론·함수를 건드리지 않았다. 새 표는 트리거 1개뿐이고 외부 호출이 없다.
- R7(거래처 목록)·R8(Stripe 가격 id): 겹치는 파일 없음. `server.ts` 의 사이트 처리 줄(`ensureSiteDocs`)만 바뀌었다.
- R9·R10(돈): 약관 본문의 수수료 숫자는 고객사 원문이라 자동으로 안 바뀐다. R10 이 수수료 설정을 만들면 C.3 규칙 3(어드민 경고)을 넣는다. `docs/templates` 의 `{{구매대행 수수료}}` 빈칸도 그 설정과 맞춰 안내한다.
- R11(실제 시험 사이트): `sites.preset` DB 제약이 `airship`·`luxury` 만 받아 `tenant` 행을 못 넣는다. 제약을 넓히는 마이그레이션이 먼저다. 새 DB 에 `20261204090000` 이 들어갔는지 보고, 3-7 절차로 문서 3종을 게시한다.
- 금지 문자열 검사가 엄격 모드다. 새 화면·문구에 이름이 들어가면 `forbidden-strings` 작업이 빨갛게 된다(배포는 안 막힌다).

## R8·R7 결과 (2026-12-03)

에어쉽 커밋 `32048a32`(코드)·`75360067`(절차서 3-8), `migrate-vercel`. 운영 DB 표·함수·정책은 바꾸지 않았다. 운영 설정 1칸(`integration_secrets(stripe).credentials.membership_price_id`)만 넣었다. `worker/`·`ai/guard.ts` 무변경.

### R8 멤버십 가격

| 경우 | 동작 |
|---|---|
| 설정 가격 id 있음(에어쉽 운영 지금) | `prices.retrieve` 만. 금액 ¥3,900·JPY·월 1회·활성이면 그 id. 하나라도 다르면 만들지 않고 503 `price_setting`(계좌이체·바우처 안내) + `_notify_admins`(같은 사유 30분 1번) |
| 설정 없음, 에어쉽·요루 | 지금 경로(lookup key). 금액이 달라 새로 만들 때 키가 가리키던 가격의 `product` 로 가격만 만든다. 키가 아무것도 안 가리킬 때만 상품까지 |
| 설정 없음, `tenant` | Stripe 호출 0건으로 닫힘. 그 전에 R4 스위치(`membership` 꺼짐)로 `/api/stripe/membership` 이 404 |

- 설정 칸: 연동 화면 카드 결제의 「멤버십 월회비 가격 id」, env 폴백 `STRIPE_MEMBERSHIP_PRICE_ID`. 저장 때 대조해 다르면 「확인 실패」.
- 시스템 상태: `/api/admin/health` 에 `membershipPrice`(Stripe 읽기 1회, 10분 캐시, 만들지 않음). 홈 아래 줄 「멤버십 카드 가격 ¥3,900 회비와 일치 · 설정 가격」. 다르면 항목(설정 가격이면 error, lookup 이면 warning).
- lookup key 이름은 그대로(결정 7).
- 운영 전 → 후: `membership_price_id` 없음 → `price_1UiLAdKrvmPnPbYCnP2Z6D96`(17:06 KST 어드민 저장, 연결 확인 통과). 결제창이 쓸 가격은 전(lookup 결과)과 같은 id. Stripe 활성 상품 1개(`prod_VjookN7i2XnTYm`)·가격 1개·구독 0건, 전후 같음. 결제창을 실제로 열지 않았다.
- 판단: 설정을 넣는 쪽이 사고가 적다. 넣지 않으면 정가가 바뀔 때 결제창이 열리는 순간 코드가 조용히 가격을 만든다. 넣으면 어긋날 때 카드 가입만 닫힌다(돈이 잘못 나가지 않음). 대신 정가 변경 순서(Stripe 가격 먼저 → 배포 때 칸 교체)가 필요하다(절차서 3-8). 되돌리기: `credentials - 'membership_price_id'`.

### R7 거래처·내부 목록

| 항목 | 위치 | 전 | 후 | 불변 증명 |
|---|---|---|---|---|
| 우리 결제 app 태그 | `connected/money.ts` | 상수 `OWN_APPS={airship,yoru}` | `ownApps()`: `tenant` 는 자기 키만, 그 밖 프리셋은 같은 두 값. `connectedSiteOfPayment(md, own=ownApps())` | 옛 함수와 표본 16개 판정 같음(에어쉽·요루). 운영 Stripe 최근 결제 8건 metadata 에 `app` 없음(→ 전후 모두 우리 결제), TOMO 시험 결제 `pi_3UgJtZ…` 의 `app=tomo:https://tomo.airship.click` → 전후 모두 `tomo`(읽기만) |
| 3PL 출고 통관 알림톡 대상 | `alimtalk-events.ts`·`alimtalk-recipient.server.ts`·`customs-cron.ts` | 코드 JW UUID 1개 | 에어쉽 배포는 같은 코드 기본값(DB 안 읽음). `tenant` 는 `ops_settings` 키 `partners`.`outbound_alimtalk_customer_ids`, 없으면 빈 목록 | `outbound-alimtalk.check`(원문 검사를 새 연결로 갱신) + `site-ops.check`: 에어쉽·요루는 DB 값과 상관없이 [JW], 크론 계획 전후 같음 |
| 입금 문자 은행 토큰 | `bank-sms.ts`·`bank-deposit-hook.ts` | 정규식 안 `우리·우리은행·WOORI` | `WOORI_BANK_TOKENS` 기본값. `tenant` 는 `ops_settings` 키 `bank_sms`.`bank_tokens`, 없으면 훅 503(자동 매칭 꺼짐) | 옛 파서와 표본 10건(이름 속 「우리」·대소문자·한 줄/여러 줄·「(주)에어쉽」) 결과 같음, 기존 `bank-sms.check`·`bank-deposit.check` 통과 |
| 내부 거래처 알림 제외 | `integration_secrets(web_push).mute_user_ids` | 이미 DB | 그대로 | — |
| 어드민 입력 예시 | `AdminSettings.tsx` | 「(주)에어쉽」·`paypal.me/airship`·`payments@airship.kr` | `tenant` 만 「(주)회사명」·`example.com` | 에어쉽·요루 예시 그대로 |
| 입금자명 정규화 | `depositorNorm` | 괄호 내용 제거 공통 규칙 | 그대로(사이트 무관) | — |
| 브리지 UUID·계정 시드 마이그레이션·창고 S&T | D 표 | — | 손대지 않음(설계대로) | — |

- 새 표·시드 대신 코드 기본값을 고른 근거: 에어쉽 배포는 DB 를 한 번도 더 읽지 않아 판정이 구조상 같다. 시드를 넣으면 운영 DB 변경·되돌림 리허설이 필요하고, 읽기 실패 때 기본값 분기가 하나 더 생긴다. `ops_settings` 키는 외부 고객사 DB 에서만 쓴다.
- 설계 H 표의 R7 완료 기준 「코드에 UUID 가 없다」는 이번 지시(에어쉽 값은 코드 기본값 유지)에 따라 지키지 않았다. JW UUID 는 서버 묶음에만 있고 브라우저로 안 나간다.

### 검증

- `npm run check` 268개 전부 통과(266 + 새 `site-ops.check`·`membership-price.check`). `membership-price.check`: 설정 가격 일치·불일치·보관·없음, lookup 일치·금액 다름(상품 재사용·동시 1건)·없음, `tenant` 호출 0건, 시스템 상태 읽기만.
- 34쪽 × 2사이트 전후(`ae4a6edc` 빌드 vs 새 빌드, `compare-dumps.mjs`): 다른 것은 두 홈뿐. 홈 차이는 SSR 시각 `at:` 한 곳(지우면 같음).
- 금지 문자열 엄격 모드 0건(로컬·CI `checks` #20). `server-image` #177 초록.
- 운영(배포 뒤, `lang=` 없이): airship.click·yoru.help `/membership` 200, 바이트 수 같고 정규화 HTML·보이는 글 같음. 입금 문자 훅·알림톡 경로는 부르지 않았다.
- 어드민: 연동 화면에 새 칸 표시, 저장 뒤 시스템 상태 「멤버십 카드 가격 ¥3,900 회비와 일치 · 설정 가격」.

### 보류한 것

- `tenant` 배포에서 `ops_settings` `partners`·`bank_sms` 를 넣고 실제 크론·훅을 돌리는 것은 실제 시험 사이트(R11)에서 한다. 단위 검사로만 확인했다.
- 운영 Stripe 의 옛 ¥2,900 가격은 보관 상태라 그대로 둔다.

### R2·R9·R10 이 알아야 할 것

- R2(트리거·크론 주소): 이번 트랙은 크론 주소·DB 함수를 건드리지 않았다. `customs-cron` 은 출고 알림톡 대상 목록을 요청 사이트 프리셋으로 정한다 — 크론이 `tenant` 도메인으로 불리면 `ops_settings partners` 를 읽는다. R2 가 크론 주소를 사이트별로 바꿀 때 이 점을 같이 본다. 입금 문자 훅도 같다(`tenant` 는 `bank_sms` 설정 필요).
- R9·R10(돈): 멤버십 회비 값(`NEGO_SUB_PRICE_JPY`)을 바꾸는 트랙(R12 포함)은 **Stripe 가격을 먼저 만들고 배포 때 `membership_price_id` 를 바꿔야 한다.** 안 바꾸면 카드 가입이 닫히고 시스템 상태에 「멤버십 카드 가격 확인 필요」가 뜬다. 결제창 생성 순서·파라미터는 이번에 바뀌지 않았다.
- `connectedSiteOfPayment` 는 두 번째 인자를 받는다. 돈 트랙이 이 판정을 새로 쓸 때 기본값(요청 사이트)을 쓰면 된다.
## R2 결과 (2026-12-04)

에어쉽 커밋 `c947ef79`(`migrate-vercel`). 운영 DB 함수 4개 교체·새 함수 2개·크론 20개 명령 교체·설정 행 1개. 화면·서버 코드는 안 바뀌었다(검사 파일 1개만). `worker/` 무변경.

### 호출 전수(2026-12-04 운영 다시 읽음)

| 종류 | 이름 | 부르는 주소 | 비밀 | 호출 조건 |
|---|---|---|---|---|
| 트리거 함수 | `_app_push_on_notification`(`notifications` insert) | `/api/app/v1/push/dispatch`, 본문 `{notification_id}`, 시간 제한 5초 | `integration_secrets(push).dispatch_secret` → `x-push-secret` | 링크가 `/admin/%` 아님·`worker_down/up` 아님·비밀 있음 |
| 트리거 함수 | `_wp_enqueue` ← `_wp_orders_after`(orders insert·update)·`_wp_shipments_after`(shipments update) | `/api/web-push-dispatch`, 15초 | `integration_secrets(web_push).dispatch_secret` | 비밀 있음·제외 회원 아님·`admin_push_log` 첫 기록 |
| 트리거 함수 | `_wp_inquiry_after`(`inquiries` insert) | `/api/web-push-dispatch`, 본문 `{kind:inquiry}`, 15초 | 같음 | 비밀 있음·첫 기록 |
| 크론 함수 | `voucher_charge_pending_alert`(크론 `*/2`) | `/api/web-push-dispatch` + 본문·텔레그램 속 링크 `/admin/vouchers` | 같음 + 텔레그램 | 입금 대기 충전 10분 경과·첫 기록 |
| 크론 명령 | 20개(에어쉽 19·요루 1): customs-cron·kw-alerts·kw-digest 2·kw-judge·lotos-cron·nego-track·news-ingest·alimtalk_outbox(대기 행 있을 때만)·card_holds·clarity 2·morning_brief·security-logs·seo_indexnow_daily·seo_indexnow_daily_yoru·**signup-geo(12/04 새로)**·site_bids·topup_holds·unpaid | 경로·시간 제한은 에어쉽 `docs/baseline/2026-12-04-r2/cron.md` | Vault `airship_cron_secret` → `Authorization: Bearer` | 일정대로 |

- 제3자 주소만 부르는 것(대상 아님): `_tg_send`(api.telegram.org). 그 밖에 `jp.mercari.com`·`auctions.yahoo.co.jp` 글자가 있는 함수 3개는 링크 글자일 뿐 호출이 없다. Supabase 웹훅 트리거 0개.
- 운영 정의는 기준선(12-03)과 같았다(4개 md5 그대로). 보안 담당이 바꾼 함수는 이 4개와 겹치지 않는다.

### 설정 방식

- `ops_settings` 키 `app_base` = `{"url": "<기본 주소>", "sites": {"<사이트 키>": "<주소>"}}`. 에어쉽 운영 = `{"url":"https://airship.click","sites":{"yoru":"https://yoru.help"}}`(요루 색인 크론 1개 때문에 `sites`).
- `public.app_base_url(_site text default null)`: STABLE, security definer, 행이 없거나 `http(s)://호스트` 모양이 아니면 null, 끝 `/` 제거. anon·authenticated 실행 권한 없음.
- 함수 4개: 「비밀 없으면 끝」 바로 뒤에 「주소 없으면 끝」 한 줄, 주소 리터럴 → `public.app_base_url() || '/api/…'`. 바우처 함수의 링크 변수는 `coalesce(app_base_url() || '/admin/vouchers', '/admin/vouchers')`(주소 없으면 상대 링크, 텔레그램 글은 그대로 나감), 웹푸시 조건에 `and app_base_url() is not null`.
- `public.cron_call(_path, _timeout_ms default 5000, _site default null)`: 크론 명령과 같은 요청(POST, `Content-Type`·`Authorization: Bearer <Vault>`, 본문 `{}`). 주소·비밀이 없으면 null(실행은 성공). 크론 20개는 `cron.alter_job` 으로 명령만 `select public.cron_call('/api/…', <ms>)`(주석·알림톡 `WHERE EXISTS` 그대로). jobid·이름·주기·켜짐 그대로. Vault 이름 그대로.
- 마이그레이션 `20261204130000_app_base_url_triggers`·`20261204130100_app_base_url_cron`(+ `.down.sql` = 운영 원문 바이트 그대로, CRLF 보존 `-text`). 마이그레이션에 서버 주소 글자 없음. 주소 값은 에어쉽 전용 `docs/sql/20261204130000_app_base.prod-seed.sql` 에만.
- 가드: 교체 대상 정의(공백 무시 md5)·크론 명령(md5)이 예상과 다르면 멈춤. 푸시·크론 비밀이 있는 DB 에서 `app_base` 가 없으면 멈춤(알림이 조용히 끊기는 것 방지). 크론은 「설정 주소 || 경로」의 md5 가 옛 주소와 다르면 멈춤. 자리표시 작업(`net.http_` 없음)은 건너뜀.

### 묶음별 적용·증명·관찰(KST)

| 묶음 | 적용 | 증명(운영에서 전부 롤백) | 운영 관찰 |
|---|---|---|---|
| ① 설정 행 | 10:4x | — | `app_base_url()` = airship.click, `('yoru')` = yoru.help |
| ② 함수 4개 + `app_base_url` | 10:43 | pg_net 은 커밋된 요청만 보냄(롤백된 시험 요청 id 32589 응답 없음, 뒤 요청은 응답). 앱 푸시·문의·주문 웹푸시·바우처(웹푸시+텔레그램) 5건 요청이 전후 같음(방법·주소·헤더 md5·본문·시간 제한), 관리자 알림 본문 같음. 설정 없음 → 우리 서버 호출 0, 트리거·함수 성공 | 10분: 크론 78회 전부 성공, 응답 21건 전부 200. 실제 웹푸시·앱 푸시 이벤트 0건 → **운영 실이벤트 미관찰**(리허설 증명으로 대체) |
| ③ 크론 20개 + `cron_call` | 10:53 | 20개(+알림톡 조건 뺀 형태) 요청 전후 같음. 설정 없음 → 0건 | 10분: 바뀐 작업 9종 27회 전부 성공, 응답 전부 200(전 2시간 200 276·null 2). 크론 실패 0 |

- 운영 적용은 마이그레이션 파일 본문 그대로(대시보드 pg-meta). 적용 뒤 `pg_get_functiondef` = 파일 본문(글자 단위), 크론 명령 = 계획(20개), 이름·jobid·주기 불변.
- 적용 직전·직후 전체 md5 대조: R2 4개 + 새 2개 말고 바뀐 것은 다른 세션의 `admin_create_quote_order`·`admin_request_order_shipping`(`20261204120000`, 같은 시간 적용)뿐.
- 로컬 리허설(`scripts/rehearsal`, PG 17): 345/350(실패 5 = R1 과 같음). 크론 25개 중 명령에 주소 0·`net.http_` 0, 함수 본문 주소 0. 비밀을 넣어도 설정 없으면 호출 0, `testmall.example` 을 넣으면 6건 모두 그 주소.

### 바뀐 함수 md5(전 → 후)

| 함수 | 전 | 후 |
|---|---|---|
| `_app_push_on_notification` | `faea6337…` | `fb445562…` |
| `_wp_enqueue` | `9e0a23fb…` | `136a2584…` |
| `_wp_inquiry_after` | `6159c717…` | `b080806c…` |
| `voucher_charge_pending_alert` | `9f2e2349…` | `e76caf43…` |
| `app_base_url`(새) | — | `b5879d53…` |
| `cron_call`(새) | — | `1da31b05…` |

전체 값은 에어쉽 `docs/baseline/2026-12-04-r2/`(README·`functions-md5.tsv` 577개·`cron.md` 42개).

### 검증

- `npm run check` 273개 전부 통과(로컬). Actions `checks` #36·`server-image` #193 초록(R2 커밋 포함한 뒤 커밋 기준, R2 단독 실행은 다음 푸시에 밀려 취소). `unpaid-cron.check` 의 문서 단언을 `cron_call('/api/cron/unpaid', 60000)` 로 바꿨다(문서가 바뀐 만큼만).
- 화면·서버 코드 변경 없음 → 금지 문자열·HTML 비교 대상 변화 없음. vite build 는 하지 않았다(번들 입력 무변경).
- `docs/setup-*-cron.sql` 13개: 명령을 `cron_call` 로(파일에 서버 주소 없음, 주석의 수동 curl 예 1줄만).

### 보류한 것

- `negotiation-track.yml`(수동 실행 전용)의 `airship-mint-delivery.vercel.app`: 2026-12-04 11시 KST 확인 결과 **402 `DEPLOYMENT_DISABLED`(죽은 주소)**. `airship.click` 으로 고치자고 제안만 한다(결정 8·11, 답 전까지 그대로). `sites.airship.domains` 의 같은 주소도 같이 판단.
- R2 뒤 실행을 본 작업: 10종(11:14 KST 까지 77회 전부 성공, 응답 200 46·null 1). `customs-cron`(11:10) 도 성공. null 1건은 `customs-cron` 의 5초 시간 제한 초과로, R2 전에도 매시 :10 마다 같았다(09:10·10:10). 아직 실행 차례가 안 온 작업: news-ingest·lotos-cron·kw-digest 2·clarity 2·morning_brief·indexnow 2·signup-geo. 요청 같음은 리허설로 증명했다.
- 새 고객사 DB 에서 실제 크론·푸시를 돌리는 것은 R11(실제 시험 사이트).

### R9·R10 이 알아야 할 것

- 돈 함수를 바꾸는 마이그레이션이 이 4개 함수(`voucher_charge_pending_alert` 등)를 다시 정의하면 주소 줄을 `public.app_base_url()` 형태로 유지한다. 옛 파일 본문을 복사하면 주소 리터럴이 되살아난다. 교체 전 운영 정의를 다시 읽는다(`docs/baseline/2026-12-04-r2`).
- 새 크론은 `select public.cron_call('/api/…', <ms>)` 로 등록한다. `net.http_post` 에 주소를 직접 쓰지 않는다.
- 트리거 안 외부 호출은 「비밀 없음 → 끝, 주소 없음 → 끝」 순서로 본 거래를 막지 않는다. 같은 모양을 따른다.
- 운영 DB 에서 롤백 시험으로 pg_net 요청을 비교할 때: 예외 처리 블록이 있는 함수의 큐 행은 하위 트랜잭션 xid 라 `xmin = 최상위 xid` 로 못 찾는다. 본문의 시험 id 로 찾는다(`docs/sql/20261204130000_r2.rollback-test.sql`).

## R9·R10 결과 (2026-12-04)

에어쉽 커밋 `6ac69f25`(R9 SQL·검사)·`32103364`(R10 코드·절차서 3-10), `migrate-vercel`. 운영 DB 함수 3개 교체·새 함수 1개. **에어쉽 운영 DB 에 `money` 행은 없다(적용 뒤 0건).** `worker/`·`ai/guard.ts` 무변경.

### 선행: 로컬 재생 DB ↔ 운영 정의가 다른 함수(R1 숙제, 12/04 11:2x 다시 재생)

재생 결과 다른 72개 중 50개는 R1 이 아는 3개 파일 몫, 나머지 22개(R1 때 20개 + 12/04 다른 세션 변경 2개)를 운영 정의와 줄 단위로 대조했다.

| 원인 | 함수 | 돈 숫자 |
|---|---|---|
| 공백·들여쓰기만(13) | `_cn_purchase_fee_guard`·`admin_find_open_bank_deposits`·`admin_mark_shipments_paid`·`admin_open_bank_deposits`·`admin_refund_shipment`·`admin_resolve_bank_deposits`·`admin_top_searches`·`cn_preview_jobs_prune`·`kr_search_jobs_prune`·`lotos_tracking_targets`·`mkt_void_referral`·`voucher_cash_balance_of`·`voucher_my_balances` | 같음 |
| 줄바꿈(CRLF)만(1) | `confirm_voucher_entry` | 같음 |
| 주석만(4) | `_order_items_before`·`_order_items_sync`·`orders_block_admin_field_changes`·`pay_order_upfront` | 같음 |
| 적용 시각 리터럴(1, R0 알던 것) | `_voucher_charge_bonus` | 같음 |
| 기준선 뒤 다른 세션이 운영에 적용(2) | `_orders_agency_fee_guard`·`_orders_insert_guard`(`20261204133000`) — 지금 운영 = 레포 최신 | 같음 |
| 다른 세션 운영 변경(1) | `admin_create_quote_order`(운영 `'adminQuote', true`, 같은 날 `d84a65bb` 쪽 작업) | 해당 없음 |

- 이번에 바꾼 3개(`_grant_welcome_once`·`grant_welcome_voucher`·`_negreq_deposit_calc`)와 `admin_voucher_overview`·`_welcome_on_email_confirm` 은 재생 DB = 운영(글자 단위). 겹침 없음.
- 「보안 시험 계정 정지 — 웰컴 회수」는 코드·운영 함수에서 찾지 못했다. 수동 처리로 보인다(추정).

### 대상별 권위·치환 위치·불변 증명

| 대상 | 실제 금액을 정하는 곳 | 치환 | 불변 증명 | 판정 |
|---|---|---|---|---|
| 웰컴 ₩3,000 | SQL `_grant_welcome_once`(관문 켜짐 경로)·`grant_welcome_voucher`(관문 꺼짐 경로) | 지급액 `3000` → `_money_num('welcome_voucher_krw', 3000)`, 알림 제목 `'… ₩3,000 지급'` → 같은 값 `to_char` 식. 잠금 키 `hashtextextended(…, 3000)` 그대로 | ① 자동 diff: 되돌리면 운영 원문과 같음(2곳씩) ② 운영 롤백 리허설 5시나리오(인증된 가입·미인증→인증·중복 호출·관문 전 가입자·관문 꺼짐) 원장·알림 행 같음 ③ money 행 5000 → 지급 5000·제목 ₩5,000, 잘못된 값·행 삭제 → 3000 ⑤ 로컬 재생 DB 같은 결과 | 적용 |
| 협상 보증금 10% | SQL `_negreq_deposit_calc`(신청 트리거) | `_bid_deposit_krw(new.price_jpy, 10)` 의 `10` → `_money_num('nego_deposit_pct', 10)::int` | ① 1곳 ② 가격 20종(¥1~¥300,000) `deposit_krw`·차감 pending 원장 같음 ③ 20% → `_bid_deposit_krw(가격, 20)` 와 같음, 0·문자 → 10 | 적용 |
| 경매 보증금 | 등급표 `deposit_pct`(이미 DB) | 없음 | `_bid_deposit_krw`·경매 함수 md5 불변 | 대상 아님 |
| 구매대행 ¥300·송금 ¥180/¥250·경계 ¥25,000 | TS(`jpFees`·`jpRemitFeeJpy`) → 직원이 정산 폼에서 저장한 금액(SQL 계산 없음) | 접근 함수(`purchaseFeeJpy()`·`jpRemitFeeJpy` 안·`jpRemitCutoffJpy()`). tenant 만 설정 | 최근 주문 60건(일본 30·중국 15·한국 15) × 멤버/비멤버: 옛 코드(`b00d0fca`) = 새 코드 120/120. 일본 저장 정산 수수료와 새 경로 일치 23/30(나머지는 멤버·묶음·직원 조정) | 적용 |
| 중국 8%·한국 ₩3,000 | TS(`settlementPurchaseFee`·`krFee`·대리 견적 API) | `cnPurchaseFeeRate()`(8/100 = 0.08)·`krPurchaseFeeKrw()` | 위와 같음 | 적용 |
| 옛 ¥485(중국 옛 주문 보호) | `SERVICE_FEE_JPY`·`deferredServiceFeeDue` | 안 건드림 | `money-pairs.check` 300+185=485 그대로 | 대상 아님 |
| 환율 가산·멤버 회비 | — | 안 건드림(R12 안 함) | 공개 칸 목록에 없음, 다른 칸은 서버가 버림(`money-settings.check`) | 대상 아님 |

### 묶음별 적용·관찰(KST)

| 묶음 | 적용 | 운영 관찰 |
|---|---|---|
| ① 웰컴(`20261204150000`) | 11:29:47, 파일 그대로(md5 가드 통과) | 11:54 까지 새 가입 0건 → **실이벤트 미관찰**(리허설로 대체). 마지막 웰컴 원장(03:56) 3000 |
| ② 보증금(`20261204150100`) | 11:29:56 | 새 협상 신청 0건(마지막 11/30) → 미관찰. 경매 쪽 함수 md5 불변 |
| ③ 수수료 코드(`32103364`) | 푸시 → Actions `checks` #41·`server-image` #197 초록, 운영 번들 교체 11:46(`index-QJqGpHrh`, `money` 칸 들어 있음) | airship.click·yoru.help 10쪽씩(`/pricing`·`/fees`·`/estimate`·`/guide`·`/china`·`/korea`·`/calculator`·`/llms.txt`·`/faq`·`/guide/japan-compare`) 전후: 보이는 글·금액 표기 전부 같음. 다른 바이트는 Cloudflare 메일 가림 토큰(요청마다 바뀜)과 `/korea` 번개장터 상품 피드(같은 빌드 두 번도 다름)뿐 |

- 적용 사이 간격이 9초다. 묶음 ① 뒤 관찰할 실이벤트가 없어 리허설 결과로 판단했다.

### 바뀐 함수 md5(전 → 후)

| 함수 | 전 | 후 |
|---|---|---|
| `_grant_welcome_once(uuid)` | `a6402b91…` | `bc186c40…` |
| `grant_welcome_voucher()` | `4e6454ec…` | `34715774…` |
| `_negreq_deposit_calc()` | `7a3a7644…` | `3537949b…` |
| `_money_num(text,numeric)`(새) | — | `a279f5af…` |

적용 직전·직후 전체 md5(577 → 578): 위 말고 바뀐 것 없음. 전체 값은 에어쉽 `docs/baseline/2026-12-04-r9r10/`.

### 설정 키(`ops_settings` 키 `money`)

| 칸 | 기본값 | SQL 이 읽음 | `__SITE__` 공개 |
|---|---|---|---|
| `welcome_voucher_krw` | 3000 | 예 | 예 |
| `nego_deposit_pct` | 10 | 예 | 예 |
| `purchase_fee_jpy` | 300 | 아니오 | 예 |
| `remit_fee_low_jpy`·`remit_fee_high_jpy` | 180·250 | 아니오 | 예 |
| `remit_cutoff_jpy` | 25000 | 아니오 | 예 |
| `cn_purchase_fee_pct` | 8 | 아니오 | 예 |
| `kr_purchase_fee_krw` | 3000 | 아니오 | 예 |

- 규칙: 0 이상 정수 9자리 이하, `_pct` 1~100(SQL `_money_num` = TS `parseMoney`, `money-pairs.check` 가 대조). 다른 칸(환율 가산 등)은 버린다.
- 에어쉽·요루: 프리셋이 `tenant` 가 아니면 DB 를 안 읽고 상수. 서버는 tenant 요청에만 `money` 를 싣는다(사이트 객체·`__SITE__` 불변).
- 값이 바뀌는 순간: 1차 `payable_krw`·2차 정산액·협상 `deposit_krw`·웰컴 원장은 저장 시점 값이라 안 바뀐다. 2차 수수료는 서버가 다시 계산해 거절하는 구조가 아니라 직원이 저장한 금액이 청구된다 — 바꾼 뒤 열려 있던 정산 폼은 새로 열어야 한다(절차서 3-10).
- 어드민: 「센터·창고·발송」 아래 「돈 규칙(고객사 설정)」. 에어쉽·요루는 기본값 표시만(저장 경로 없음), tenant 는 저장 전 「약관·환불 문서 확인」 경고.

### 검증

- `npm run check` 276개 전부 통과(새 `money-settings.check`, `money-pairs.check` 갱신, `estimate-quote.check` 유지). Actions `checks` #40·#41, `server-image` #196·#197 초록.
- 금지 문자열 엄격 모드 0건. 34쪽 × 2사이트 로컬 전후(R9 커밋 빌드 vs R10 빌드): 다른 것은 두 홈의 SSR 시각 `at:` 뿐.
- `tsc`: 바뀐 파일에서 새 오류 없음(라우터 타입 기존 오류만).

### 보류한 것

- `admin_voucher_overview` 의 웰컴 통계 판별 `delta_krw = 3000`: 금액 리터럴이 아니라 판별 규칙이라 바꾸지 않았다. 고객사가 웰컴을 바꾸면 어드민 「웰컴 남은 몫」 통계만 틀린다(돈 무관). `ref_type = 'welcome'` 기준으로 바꿀지는 R11 에서.
- 고객사에서 꺼진 콘텐츠의 모듈 수준 상수(`faq-ko.ts`·`ja/korea-geo.ts`·`ja/korea-landing.ts`·`llms-txt.ts`·`mercari-auction-guide.ts`)는 그대로다. 그 기능을 고객사에 켜면 같이 바꿔야 한다.
- 사전 문구의 박힌 금액 치환(`tenantMoney`)은 숫자 모양으로 찾는다. 단위 검사는 통과했지만 실제 고객사 화면 확인은 R11.
- 다른 브랜치 `sec-signup-1203`(`88c4eb3f`, 미병합)에 웰컴 지급 함수의 옛 리터럴 `3000` 판이 있다. 병합하면 `_money_num` 이 사라진다 — 병합 전에 이 줄을 맞춰야 한다.
- `negotiation-deposit.check` 는 옛 파일(`20261015170000`)의 `10` 을 읽는다. 최신 대조는 `money-pairs.check` 가 한다.

### R11 이 알아야 할 것(남은 것)

1. 시험 사이트 DB 에 `money` 행을 넣고(예: 웰컴 5000·보증금 20·수수료 400) 실제 서버 → 화면 → 가입 원장 → 협상 신청 → 정산 폼까지 한 바퀴. 로컬 재생 DB SQL 은 확인했고, 서버가 서비스 키로 `ops_settings` 를 읽는 경로는 실제 배포에서만 확인된다.
2. 고객사 화면의 사전 문구 숫자 치환 눈으로 확인(요금 안내·장바구니·결제·가입 혜택).
3. 고객사 약관·환불 본문(3-7)과 `money` 값 맞춤 확인 절차를 개설 체크리스트에 넣기.
4. `sites.preset` 제약이 `tenant` 를 못 받는 문제(R6 메모)는 그대로다.
