# 16. 에어쉽 입찰 워커 연결 (tomo 메루카리 경매 입찰 대행 W1·W2)

작성 2026-11-27. 설계만 담았다. 코드는 고치지 않았다.
Ren 지시: tomo 입찰 대행은 운영자 수동이 아니라 에어쉽 입찰 워커를 같이 쓴다. 수동 입찰은 예비 경로로 남긴다.
추천 기준: 운영 사고·돈 누락·고객 혼란이 가장 적은 쪽. 작업량은 근거로 쓰지 않았다.

읽은 기준: tomo `51bb096`(docs/aaa/15, 0050·0052·0053, lib/ops-bridge.ts), 에어쉽 `origin/migrate-vercel` `83401764`(worker/src, supabase/migrations, src/lib/connected).

## 0. 추천 한 줄

**(A) 에어쉽 `auction_bids` 에 「연결 사이트 건」 행을 넣는다.** 워커 코드는 고치지 않는다. 워커 재시작도 필요 없다. 돈·알림 경로는 DB 함수 맨 앞에서 끊는다. 낙찰은 워커 결과만으로 매입하지 않고 「낙찰 확인 대기 → 운영자 확인 → 매입」으로 시작한다.

## 1. 코드로 확인한 사실

| 항목 | 확인한 내용 | 근거 |
|---|---|---|
| 워커가 일을 집는 조건 | `auction_bids` 에서 `market='mercari'` 이고 `status in (requested, placed, outbid)` 인 행을 마감 순으로 50건 읽는다. 회원·출처로 거르지 않는다 | `worker/src/mercari-bid-run.ts` `processMercariBids` |
| 주기 | 기본 3초(`MERCARI_BID_MS`). 마감 직전 창(30초+15초)에는 2.5초 | `config.ts`, `mercari-bid-run.ts` |
| 입찰 시점 | 예약(reserve): 마감 lead(기본 120초, 어드민 설정 `mercari_lead_sec`) 안에서만 넣는다. 그 밖에서는 현재가·마감만 갱신한다. 즉시(instant)·입찰 0건(마감 미정)은 신청 직후 바로 넣는다 | `mercari-bid.ts` `plan`·`urgency` |
| 금액 | 현재가 + 100엔(입찰 0건이면 시작가). 마감 30초 안(`MERC_FINAL_MS`)에는 상한가 전액을 넣는다. 상한을 넘으면 넣지 않는다 | `mercari-bid.ts` `plan`·`nextAmount` |
| 재입찰(밀림) | lead 창 안에서 매 틱 다시 읽고, 최고가가 우리 것이 아니면 다시 넣는다. 메루카리는 자동입찰이 없어 워커가 반복한다 | `mercari-bid.ts` `tickBid` |
| 잠금 | 조건부 UPDATE 로 `worker_state='firing'` 선점. 상태·현재가가 판정 때와 같을 때만 잡는다. 2분 넘은 firing 은 다시 잡는다 | `mercari-bid-run.ts` `claim` |
| 발사 기록 | 발사마다 `auction_bid_fires` 한 줄 + 증거 사진(`auction-evidence` 버킷). `ok=true/false/null(접수 불명)` | `recordFire` |
| 낙찰 판정 | 마감 뒤 최고가가 「접수 확인된 우리 금액」과 같고, 상품명 앞 낙찰자 표기(`R*n`·`Y*L`)를 읽었을 때만 낙찰로 정산한다. 표기를 못 읽으면 정산하지 않고 관리자에게 알린다 | `mercari-bid.ts` 336행 부근, `oursFrom` |
| 결과 기록 | `settle()` → RPC `worker_settle_bid` → `_settle_bid_core` | `worker/src/db.ts` |
| 생존 신호 | `worker_heartbeat(name='mercari_bid')` + meta(enabled, dryRun, active, last_action, last_error, reauth). 5분 끊기면 `check_mercari_bid_heartbeat` 가 알린다 | `beat`, `20261022150000` |
| 로그인 풀림 | `reauth` → 10분 쉼 + 관리자 알림 「메루카리 로그인 필요」. 계정 입찰 제한(`利用制限中`)은 그 신청을 failed 로 닫고 10분 쉼 | `mercari-bid-run.ts` |
| 일일 한도 | `todayPlacedTotalJpy` 가 마켓·회원 구분 없이 `auction_bids` 전체를 센다. 한도 값은 세션 행 `daily_spend_cap_jpy` | `db.ts`, `budget` |
| 못 넣은 건 닫기 | 마감 5분 지난 `requested`(발사 0건)를 워커가 failed 로 닫는다. 워커가 죽어 있으면 아무도 닫지 않는다 | `failMissed` |
| 드라이런 | 환경 변수 `MERCARI_BID_DRY_RUN`(전체 공통). 행별 드라이런은 없다. 바꾸려면 워커 재시작이 필요하다 | `config.ts` 137행 |
| 전체 끄기 | 어드민 「경매 설정」 `auction_worker_settings.bid_enabled`(60초마다 읽음, 재시작 불필요). 에어쉽 고객 건도 같이 멈춘다 | `db.ts` `fetchWorkerSettings` |
| 상품당 한 건 | 유일 인덱스 `auction_bids_one_active_per_auction (auction_id) where status in (requested,bidding,placed,outbid)` | `20260919290000` |
| `auction_bids` 필수 칸 | `user_id uuid not null references auth.users`, `auction_id`, `title`, `url`, `max_bid_jpy`, `market`(yahoo/mercari 검사) | `20260728190000`, `20261020150000` |
| `auction_bids` 트리거 | `auction_bid_deposit`(예치·입찰한도, BEFORE), `zz_tg_bids_ins/upd`(텔레그램), `auction_bid_max_changed`(사건 기록), `auction_over_max_notice`(고객 알림), `auction_bid_extended_notice`(연장 알림) | 마이그레이션 grep |
| 낙찰 정산 | `_settle_bid_core`: 고객 알림 insert → `_auction_win_order`(에어쉽 주문 생성) → 바우처 결제 시도 → 관리자 알림 | `20261127180000_bid_limit.sql` 438행~ |
| tomo 자동 취소 | 0052·0053 크론의 「마감 30분 전 미입찰 → missed」는 **`executor='manual'` 만** 본다. `executor='airship'` 건에는 지금 자동 취소가 없다 | 0052 263행, 0053 96행 |
| tomo 설정 | `market_bid_settings.accepting`, `executor('manual','airship')` 칸이 이미 있다. 신청 때 설정의 executor 를 복사한다 | 0050 15·26·63·223행 |
| 운영 API 권한 | 조회·입찰됨·밀림·보류·유찰 = ops. 낙찰 매입·못 넣음·운영 취소 = money | 에어쉽 `src/lib/connected/ops-routes.ts` 30~38행 |
| tomo 검사 | 입찰됨: 금액 ≤ 상한, 직전 금액보다 큼. 낙찰: 낙찰가 ≤ 상한, 메루카리는 낙찰가 = 우리 마지막 입찰액. 어긋나면 보류 | 0052 86~91·150~152행 |

## 2. 태우는 방식 비교

| 항목 | (A) `auction_bids` 에 연결 사이트 행 | (B) 별도 표 `external_bid_jobs` + 워커 수정 | (C) 워커가 tomo 운영 API 폴링 |
|---|---|---|---|
| 워커 코드 변경 | **없음** | 큼(두 번째 Deps 묶음, 조회·잠금·발사 기록·정산 전부) | 큼 + 워커 PC 에 tomo 서명 키 |
| 워커 재시작 | **필요 없음** | 필요(Ren 승인) | 필요(Ren 승인) |
| 건드리는 에어쉽 돈 함수 | `_auction_bid_deposit`, `_settle_bid_core` 두 곳에 「맨 앞에서 돌려보내기」 | 없음 | 없음 |
| 건드리는 알림 트리거 | `_tg_bids_after`(표기만), `auction_over_max_notice`, `auction_bid_extended_notice` | 없음 | 없음 |
| tomo 건이 에어쉽 돈·주문·고객 알림을 타는 사고 지점 | 분기를 빠뜨린 함수. 아래 3중 방어로 막는다 | 없음 | 없음 |
| 같은 상품에 에어쉽 고객과 tomo 고객이 겹침 | **DB 유일 인덱스가 막는다** | 표가 달라 못 막는다. 우리 계정끼리 값을 올린다(돈 사고) | 못 막는다 |
| 일일 한도 | **그대로 걸린다**(합산) | 따로 세야 한다 | 따로 세야 한다 |
| 생존 신호·로그인 풀림 알림 | 그대로 걸린다 | 루프를 새로 달아야 한다 | 새로 달아야 한다 |
| 발사 기록·증거 사진 | 그대로 쌓인다(`auction_bid_fires` 가 `bid_id` 로 묶임) | 새 표 필요 | tomo 로 올려야 한다 |
| 어드민 접수 불명 해제·수동 정산 도구 | 그대로 쓴다(표시 분리만) | 새로 만든다 | 새로 만든다 |
| 같은 브라우저 다툼 | 없음(한 루프) | 두 루프가 한 브라우저를 쓴다 | 같음 |
| 판정 | **추천** | 비추천 | 비추천 |

추천 이유: (B)·(C)는 에어쉽 돈 함수를 안 건드리지만 「우리 계정끼리 경쟁」과 「한도 이중 계산」이 새로 생긴다. 둘 다 실제 엔화가 나가는 사고다. (A)의 사고 지점은 DB 안에서 닫을 수 있다.

(A)의 3중 방어:

| 겹 | 방법 | 막는 것 |
|---|---|---|
| 1 | 전용 시스템 회원(`site-bridge-tomo`). 바우처 0원, 전화·푸시 토큰 없음, 알림 수신 꺼짐 | 분기를 빠뜨려도 고객 돈·고객 연락처가 없다 |
| 2 | 함수 맨 앞 분기: `origin_site is not null` 이면 예치·한도·주문 생성·바우처 결제·고객 알림을 건너뛴다 | 주문·원장·알림 생성 |
| 3 | 검사 조건(CHECK): `origin_site` 가 있으면 `user_id = 시스템 회원`, `deposit_krw = 0`, `market = 'mercari'`, `origin_ref` 필수. 그리고 `orders.auction_bid_id` 가 연결 사이트 행을 가리키면 거절하는 트리거 | 직접 insert·수동 조작 실수 |

## 3. 데이터 흐름

```
tomo 고객 신청 → 카드 승인(authorized, executor='airship')
  → 훅 bid.requested (tomo → 에어쉽, 깨우는 신호만)
  → 에어쉽 다리 작업: 운영 API GET /market-bids?status=authorized 로 상세를 가져온다
  → site_bid_upsert (멱등 키 = origin_site + tomo 신청 id) → auction_bids 행(requested)
  → 운영 API POST /market-bids/{id}/armed (에어쉽이 접수 확인)
  → 워커가 평소대로 읽고 입찰 (코드 변경 없음)
  → 에어쉽 다리 작업(1분): 행 상태·발사 기록을 읽어 바뀐 것만 tomo 운영 API 로 보낸다
  → tomo 가 승인 해제 / 낙찰 확인 대기 / 매입 / 주문 전환
```

| 단계 | 누가 | 무엇을 | 멱등 |
|---|---|---|---|
| 1 작업 생성 | 에어쉽 서버(훅 수신 + 1분 크론이 같은 함수) | tomo 에서 `authorized`·`executor='airship'` 건을 가져와 `site_bid_upsert` | `(origin_site, origin_ref)` 유일. 다시 불러도 같은 행 |
| 2 접수 확인 | 에어쉽 → tomo | `POST /market-bids/{id}/armed` → `armed_at`, `executor_ref = 에어쉽 행 id` | `request_id = armed:<행 id>` |
| 3 입찰 | 워커 | 기존 로직 | 기존 선점 |
| 4 결과 전달 | 에어쉽 1분 크론 | 아래 표대로 호출. 보낸 내용은 `auction_bids.origin_pushed`(jsonb)에 적어 같은 것을 다시 보내지 않는다 | `request_id = <행 id>:<종류>:<금액>` |
| 5 건강 신호 | 에어쉽 1분 크론 | `POST /market-bids/worker-health` 로 heartbeat·enabled·dryRun·reauth·bid_enabled 를 보낸다 | 덮어쓰기 |

훅은 유실될 수 있으므로 1분 크론이 정본이다. 훅은 빨리 깨우는 용도다. 방향 규칙은 그대로다(운영 API = 에어쉽 → tomo, 훅 = tomo → 에어쉽). tomo 가 에어쉽을 조회하는 새 경로는 만들지 않는다.

### 3.1 에어쉽 상태 → tomo 호출

| 에어쉽 행 | 조건 | tomo 호출 | 권한 | 돈 |
|---|---|---|---|---|
| `placed` | `ok=true` 발사가 새로 생김 | `placed`(금액 = 그 발사 금액, 증거 = 발사 id) | ops | 없음 |
| `outbid` 또는 `is_top_bidder=false` | 현재가 > 우리 마지막 금액 | `outbid`(현재가) | ops | 없음 |
| `worker_error` 가 `[mercari-submit-unknown]` 으로 시작 | 접수 불명 | `hold`(사유 submit_unknown) | ops | 승인 유지 |
| `failed` + 제출된 발사 0건 | 제출 전 실패 확정(로그인 풀림·버튼 없음·계정 제한·마감 놓침) | `missed`(사유 = worker_error 요약) | money | 승인 해제 |
| `failed` + 제출된 발사 있음 | 넣었는지 모름 | `hold`(사유 failed_after_submit) | ops | 승인 유지 |
| `lost` | 워커 정산 유찰 | `lost`(최종가). tomo 가 0052 규칙으로 다시 검사한다 | ops | 승인 해제 |
| `won` | 워커 정산 낙찰 | **`hold`(사유 worker_won, 낙찰가, 구매 기한)** — 5절 | ops | 승인 유지 |
| `cancelled` | 에어쉽에서 수동 전환·취소 | 호출 없음(전환 쪽이 이미 불렀다) | — | — |

`missed` 만 money 권한이다. 다리 작업용 서명 주체를 「시스템(bridge)」으로 두고 money 는 `missed` 한 경로에만 허용한다. 낙찰 매입(`won`)은 다리 작업이 부르지 못하게 tomo 가 거절한다(자동 매입을 켜기 전까지).

### 3.2 실패·불명·워커 미가동

| 상황 | 판정하는 곳 | tomo 동작 |
|---|---|---|
| 건강 신호가 5분 넘게 없음, 또는 enabled=false·dryRun=true·reauth 중·bid_enabled=false | tomo(받은 건강 신호) | 접수 자동 중단(유효 접수 = `accepting` AND 워커 정상). 패널에 「지금은 입찰 신청을 받지 않아요」. 운영 이벤트 `bid.worker_down` 1회 |
| `authorized` 인데 10분 안에 접수 확인(`armed_at`)이 없음 | tomo 크론 | 이벤트 `bid.to_place_due`. 「내 차례」에 「워커 미접수」 |
| 마감 2시간·1시간 전, 접수 확인이 없거나 워커 비정상 | tomo 크론 | 이벤트 `bid.to_place_due:<id>:<2|1>`(재알림, 한 번씩). 운영자가 「수동 전환」을 고를 수 있다 |
| 마감 30분 전, 접수 확인이 없거나 워커 비정상 | tomo 크론(새 규칙) | `missed` + 승인 해제 + 고객 알림. 수동 건의 기존 규칙과 같은 결과 |
| 마감 30분 전, 접수 확인 있고 워커 정상 | — | 그대로 둔다. 예약 입찰은 마감 2분 전에 들어가므로 이때 `authorized` 인 것이 정상이다 |
| 마감 뒤 15분 안에 결과 없음 | tomo 크론(기존 규칙을 `authorized`+airship 에도 적용) | `hold`. 승인 유지. 맨 위 줄 |
| 워커가 죽어 마감을 놓침 | 에어쉽 1분 크론(워커 없이도 돈다) | 마감 5분 지난 `requested` + 제출 발사 0건 → failed 로 닫고 tomo `missed` |

마감 30분 전 규칙의 뜻: 30분 안쪽에서 워커가 죽으면 수동으로 바꿀 시간이 없다. 그때는 결과가 「못 넣음(승인 해제)」 또는 「보류」 둘 중 하나로만 끝난다. 고객 돈은 나가지 않는다.

### 3.3 수동 예비 경로

| 항목 | 내용 |
|---|---|
| 전환 주체 | 운영자만. 자동 전환은 하지 않는다(워커와 사람이 같은 건에 동시에 넣는 사고 방지) |
| 전환 위치 | 에어쉽 어드민 연결 사이트 화면의 「수동 전환」 |
| 전환 순서 | ① 에어쉽 행을 `cancelled` 로 닫는다(firing 중이거나 제출 발사가 있으면 거절) ② tomo `POST /market-bids/{id}/executor {manual}` ③ 그 뒤는 15번 수동 절차서 |
| 전체 전환 | tomo 설정 `executor='manual'`. 새 신청부터 수동. 진행 중 건은 건별로 전환한다 |
| 전환 기준 | 워커 로그인 풀림이 30분 넘게 복구 안 됨 / 계정 입찰 제한 / 접수 불명 2건 연속 / 워커 PC 꺼짐 |
| 수동일 때 한도 | 15번 1차 값(전체 5건, 고객당 1건, 마감 180분 전 접수 마감) |

### 3.4 고객 취소

| 항목 | 내용 |
|---|---|
| 취소 가능 구간 | `authorized` 이고 마감 30분 전까지(워커 단계). 에어쉽 고객 취소 마감(15분)보다 넉넉하게 둔다 |
| 순서 | tomo 가 에어쉽에 서명 요청 `bid.cancel` 을 **동기로** 보낸다 → 에어쉽이 행을 `cancelled` 로 닫고 성공을 돌려준다 → tomo 가 취소·승인 해제 |
| 에어쉽이 거절·무응답 | tomo 는 취소하지 않는다. 「지금은 취소할 수 없어요. 잠시 뒤 다시 시도해 주세요」 |
| `placed` 뒤 | 취소 불가(메루카리 규칙, 15번 그대로) |

## 4. 입찰 방식

| 선택 | 내용 | 사고 지점 | 판정 |
|---|---|---|---|
| 예약(reserve) | 마감 2분 전부터 현재가+100엔, 30초 안에는 상한가 | 실패가 마지막 2분에 몰린다. 수동으로 바꿀 시간이 없다(돈은 안전: 승인 해제) | **기본값**. 에어쉽에서 10/24부터 실전 사용 |
| 즉시(instant) | 신청 직후 넣고 밀릴 때마다 바로 다시 넣는다 | 일찍 넣은 입찰은 취소할 수 없다. 값이 일찍 오른다. 고객 취소 구간이 사라진다 | 쓰지 않는다 |

입찰 0건(마감 미정) 상품은 워커가 신청 직후 첫 입찰을 넣는다. 그 순간부터 고객 취소가 안 된다. tomo 신청 확인 창에 이 문구가 있어야 한다(15번 5.1절과 대조).

## 5. 낙찰 뒤

### 5.1 매입(고객 카드 결제) 시점

| 안 | 내용 | 사고 지점 | 판정 |
|---|---|---|---|
| 자동 매입 | 워커가 낙찰이라고 하면 바로 고객 카드를 결제한다 | 거짓 낙찰이면 고객 카드가 잘못 결제된다. 2026-11-11 에 남이 같은 금액을 넣어 거짓 낙찰이 난 기록이 있다(지금은 낙찰자 표기까지 본다) | 나중 단계 |
| **낙찰 확인 대기** | 워커 낙찰 → tomo `hold(worker_won)` → 운영자가 메루카리 화면에서 낙찰을 확인 → 「낙찰 매입」(기존 M5, 두 번 확인) | 운영자가 늦으면 구매 기한(24시간)이 준다. 재알림으로 막는다 | **기본값** |

전환 조건(Ren 결정): 워커 낙찰과 운영자 확인이 5건 연속 같으면 자동 매입을 켠다. 켜도 tomo 검사(낙찰가 ≤ 상한, 낙찰가 = 우리 마지막 입찰액)는 그대로 돈다.

고객 문구: 일반 보류(「결과를 확인하고 있어요」)와 구분한다. 새 알림 `mb_won_check` = 「낙찰된 것으로 보여요. 확인한 뒤 결제하고 알려 드릴게요」.

### 5.2 메루카리 구매 — 대체됨(2026-12-08)

> 이 절(5.2·5.3 「입찰한 그 메루카리 계정으로 구매」)은 쓰지 않는다. 일본 마켓 구매는 재팬비즈·쇼핑월드 대행으로 한다(docs/aaa/12 결정 12 교체, 0069). 경매 입찰 대행(`NEXT_PUBLIC_MARKET_AUCTION`)은 계속 꺼 둔다(12/08 운영 Actions Variables 에 없음 확인).

| 단계 | 누가 | 내용 |
|---|---|---|
| 1 낙찰 확인 | 운영자 | 메루카리 상품 화면에서 낙찰자 표기 확인. 에어쉽 행의 증거 사진을 같이 본다 |
| 2 매입 | 운영자(money) | tomo 「낙찰 매입」 → 고객 카드 결제 → 대행 주문 T 번호 생성 |
| 3 구매 | 운영자 | **입찰한 그 메루카리 계정**으로 24시간 안에 구매. 화면에 입찰 계정을 표시한다 |
| 4 입고 예정 | 운영자 | 수령지는 에어쉽 낙찰 건과 같은 일본 센터. 상자 표기는 `TOMO T000123`(0054 규칙) |
| 5 기록 | 운영자 | tomo 대행 주문에 구매 계정·거래번호·실구매가 입력 → 「구매완료」 |

에어쉽 주문은 만들지 않는다. 에어쉽 「구매대행 관리 > 구매 필요」에도 넣지 않는다. tomo 대행 주문(T 번호)이 연결 사이트 화면의 「구매 필요」 줄에 뜬다.

### 5.3 24시간 기한

| 장치 | 내용 |
|---|---|
| 기한 표시 | `bid.won`·「낙찰 확인 대기」 줄에 구매 기한(마감 + 24시간)을 적고 기한 임박 순으로 정렬 |
| 재알림 | 낙찰 뒤 2시간·12시간·20시간에 미구매면 이벤트 `bid.to_buy_due`(텔레그램) |
| 매입 실패(카드 거절) | 기본값: **그래도 24시간 안에 구매한다.** 계정 제한은 에어쉽 고객 입찰까지 멈춘다. 고객은 0053 의 48시간 재결제로 받는다. 워커 단계 초기 상한 30,000엔이 한 건 손실 한도다 |
| 재결제 기한 넘김 | 0053 그대로(입찰 정지). 산 물건의 처리는 Ren 결정 |

## 6. 변경 목록

### 6.1 에어쉽

| 구분 | 이름 | 내용 |
|---|---|---|
| 마이그레이션 | `20261128100000_site_bids.sql` + `.down.sql` + `docs/sql/…rollback-test.sql` | 아래 전부 |
| 표 칸 | `auction_bids.origin_site text`, `origin_ref text`, `origin_code text`(MB 번호), `origin_pushed jsonb`, `origin_pushed_at` | 유일 `(origin_site, origin_ref)`. CHECK(2절 3겹째) |
| 시스템 회원 | `site-bridge-tomo` | 바우처 없음. 등급 한도 제외. 알림 수신 꺼짐 |
| 설정 | `site_bid_bridge`(사이트당 한 행): `enabled`, `cap_max_jpy`, `max_open` | **스위치 하나로 연결 끄기** = `enabled=false`(새 작업 생성 중단) |
| 돈 함수 분기 | `_auction_bid_deposit` | 맨 앞: 연결 사이트 행이면 `deposit_pct=0`, `deposit_krw=0` 으로 두고 돌려보낸다(한도 검사·원장 insert 없음) |
| 돈 함수 분기 | `_settle_bid_core` | 상태·낙찰가만 쓰고 돌려보낸다. 고객 알림·`_auction_win_order`·바우처 결제·「낙찰 → 구매」 관리자 알림 없음 |
| 방어 | `orders` 트리거 | `auction_bid_id` 가 연결 사이트 행이면 거절 |
| 알림 분기 | `auction_over_max_notice`, `auction_bid_extended_notice` 함수 | 연결 사이트 행이면 건너뜀 |
| 텔레그램 | `_tg_bids_after` | 건너뛰지 않는다. 회원 자리에 「TOMO MB000012」를 적는다 |
| 새 함수 | `site_bid_upsert(site, ref, code, auction_id, title, url, image, max_bid, ends_at, current)` | service_role 전용. 검사: 스위치 켜짐, 상한 ≤ `cap_max_jpy`, 진행 건수, `auction_id` 형식, 마감 미래. `bid_mode='reserve'` 고정 |
| 새 함수 | `site_bid_cancel(site, ref, reason)` | `requested` 이고 firing 아님·제출 발사 0건일 때만 `cancelled` |
| 새 함수 | `site_bid_close_missed()` | 워커가 죽었을 때 마감 5분 지난 `requested`(제출 발사 0건)를 failed 로 |
| 상태 조회 | `admin_mercari_bid_status` | 연결 사이트 진행 건수를 따로 한 줄 |
| 안 바꾸는 돈 함수 | `settle_checkout`, `spend_voucher`, `release_auction_deposit`, `_auction_capture`, `pay_auction_order`, `_auction_win_order` | 적용 전후 md5 대조 |
| 서버 | `src/lib/connected/site-bids.server.ts` | 가져오기(1단계)·결과 전달(4단계)·건강 신호(5단계). 순수 판정 함수 + check 파일 |
| 서버 | `/api/cron/site-bids` | 1분. 위 세 가지 실행. 기록 남김 |
| 서버 | `/api/site-hook/$site` | `bid.requested` 를 받으면 가져오기를 바로 한 번. `bid.cancel` 은 동기 응답 |
| 어드민 | `/admin/auction` | 기본 목록·건수·통계에서 연결 사이트 행 제외. 필터 「연결 사이트」 추가. 배지 「TOMO MB000012」. 회원 이메일 칸 숨김. 「낙찰 주문 만들기」·「예치 해제」 버튼 숨김. 접수 불명 해제·증거 보기는 그대로 |
| 어드민 | 연결 사이트 마켓 입찰 화면 | 칸 추가: 실행자(워커/수동), 워커 상태, 에어쉽 행 링크, 「수동 전환」, 「낙찰 확인 대기」 줄 |
| 내 차례 | 에어쉽 경매 집계 | 연결 사이트 행 제외(tomo counts 가 센다) |
| 허용 표 | `ops-routes.ts` | `POST /market-bids/{id}/executor`(ops) 추가 |
| 워커 | — | **변경 없음** |

### 6.2 tomo

| 구분 | 이름 | 내용 |
|---|---|---|
| 마이그레이션 | `0055_market_bid_worker.sql` | 아래 전부 |
| 설정 칸 | `market_bid_settings.worker_seen_at`, `worker_ok`, `worker_reason`, `auto_capture`(기본 false) | 건강 신호 저장 |
| 함수 | `market_bid_worker_health(payload)` | 건강 신호 기록. 정상→비정상으로 바뀌면 `bid.worker_down` |
| 함수 | `market_bid_accepting()` | 유효 접수 = `accepting` AND (executor='manual' OR 건강 신호 5분 안·정상). `request_market_bid` 와 패널이 이 값을 쓴다 |
| 함수 | `market_bid_set_armed(id, ref)` | `armed_at`, `executor_ref` |
| 함수 | `market_bid_set_executor(id, to)` | `authorized` 일 때만 |
| 함수 | 보류 사유 `worker_won` | 낙찰가·구매 기한 저장. `auto_capture=true` 면 바로 기존 낙찰 검사·매입 경로 |
| 크론 | `cron_market_bids` | ① airship 건 마감 30분 전 규칙(3.2절) ② 접수 확인 10분 지연 ③ 재알림 `bid.to_place_due` 2시간·1시간(수동·워커 공통, 켜기 기록의 「재알림 없음」 해결) ④ `bid.to_buy_due` ⑤ 결과 지연 보류를 airship `authorized` 에도 적용 |
| 이벤트 | `ops_outbox.type`·`OPS_EVENT_TYPES` | `bid.to_place_due`, `bid.to_buy_due`, `bid.worker_down` 추가 |
| 알림 | `mb_won_check` (ko/ja) | 5.1절 문구 |
| 운영 API | `POST /market-bids/worker-health`, `/{id}/armed`, `/{id}/executor`, `GET /market-bids?executor=airship&status=authorized` | 전부 ops. 시스템 주체의 `won` 호출은 `auto_capture=false` 면 거절 |
| 서버 | 고객 취소 | airship 건은 에어쉽에 `bid.cancel` 동기 요청 뒤 취소. 마감 30분 전 마감 |
| 어드민 | `/admin/market-bids` | 실행자 표시 「워커 입찰」/「수동 전환됨」, 워커 상태 띠, 설정에 실행자 고르기·자동 매입 스위치 |
| 고객 화면 | 패널·상세 | 워커 단계 문구(「마감 직전에 입찰해요」), 취소 마감 시각 |

## 7. 시험

### 7.1 위험 확인

| 질문 | 답 |
|---|---|
| 에어쉽 DB 에 시험 행을 넣었다 빼면 안전한가 | **안전하지 않다.** 커밋된 `market='mercari'`·`requested` 행은 워커가 3초 안에 읽는다. 마감 미정이면 바로, 아니면 마감 2분 전에 실제로 입찰한다 |
| 드라이런 스위치 | 환경 변수뿐이고 전체 공통이다. 켜면 에어쉽 고객 입찰도 멈춘다. 재시작이 필요하다. 시험용으로 쓰지 않는다 |
| 워커가 안 집는 상태 | `bidding`·`cancelled`·`failed`·`won`·`lost`. 메루카리 루프는 `requested/placed/outbid` 만 읽는다 |

### 7.2 실입찰 없는 리허설

| 번호 | 방법 | 확인하는 것 |
|---|---|---|
| R1 | `BEGIN … ROLLBACK` 안에서 `site_bid_upsert` → `worker_settle_bid`(낙찰·유찰) → 대조. 커밋 전 행은 워커가 못 본다 | `orders`·`voucher_ledger` 0행 증가, 시스템 회원 밖 `notifications` 0행, 돈 함수 md5 동일, CHECK·orders 트리거 거절 |
| R2 | 같은 묶음에서 분기를 일부러 빼고 실행 | 검사가 실제로 실패하는지(검사가 우연히 통과하는 것 방지) |
| R3 | 순수 함수 시험(check 파일): 에어쉽 행·발사 기록 → tomo 호출 목록 | 3.1절 표 전 줄, 같은 입력 두 번 = 호출 0 |
| R4 | **이미 끝난 경매**로 끝에서 끝까지: tomo 시험 신청(15번 8.2절 방식) → 에어쉽 행(끝난 상품) → 워커는 읽기만 하고 유찰·못 넣음으로 닫음 → tomo 승인 해제 | 가져오기·접수 확인·결과 전달·승인 해제. 끝난 경매에는 입찰 버튼이 없어 입찰이 불가능하다 |
| R5 | 건강 신호를 끊는다(다리 스위치 off) | 5분 뒤 tomo 접수 자동 중단, `bid.worker_down` |
| R6 | 접수 확인 없이 둔 시험 신청 | 재알림 2회, 마감 30분 전 자동 취소 |

### 7.3 Ren 승인이 필요한 실제 시험

| 번호 | 내용 | 돈 |
|---|---|---|
| S1 | 실입찰 1건: 현재가 2,000엔 안팎·送料込み 상품, 상한 = 최소 금액. 워커가 마감 2분 전에 넣는다 | 낙찰되면 실구매 약 2,100엔 + 고객 카드 매입(시험 카드) |
| S2 | S1 이 낙찰이면: 낙찰 확인 대기 → 매입 → 메루카리 구매 → T 주문 구매완료 | 위와 같음 |
| S3 | 고객 취소 1건(마감 1시간 전) | 승인 해제 |

선행 조건: 15번 시험 1(실카드 승인 → 취소)이 아직 3D Secure 에서 멈춰 있다. 그 시험이 먼저 통과해야 한다.

## 8. 구현 트랙

각 트랙은 standard 에이전트 한 세션 크기다.

| 순서 | 트랙 | 저장소 | 내용 | 완료 기준 |
|---|---|---|---|---|
| 1 | A1 DB | 에어쉽 | 6.1절 마이그레이션·시스템 회원·함수 분기·방어 | R1·R2 통과. 돈 함수 md5 대조. 스위치 기본 off 로 운영 적용 |
| 2 | T1 DB·API | tomo | 0055, 운영 API 4경로, 크론 규칙, 이벤트 3종 | R6 통과. `executor='manual'` 기존 동작 그대로(0052·0053 검사 재실행) |
| 3 | A2 서버 | 에어쉽 | 다리 작업·크론·훅 처리 | R3 통과. 스위치 off 에서 호출 0건 |
| 4 | A3 어드민 | 에어쉽 | 표시 분리·수동 전환·낙찰 확인 대기 줄 | 저장 → 새로고침 → tomo 상태 반영까지 확인 |
| 5 | T2 화면 | tomo | 어드민 실행자·워커 상태, 고객 문구·취소 | 화면 확인(visual) |
| 6 | R 리허설 | 둘 다 | R4·R5 | 운영 DB 정리 기록 |
| 7 | S 실제 시험 | 둘 다 | S1~S3 | Ren 승인 뒤 |
| — | W 워커 | 에어쉽 | **없음** | — |

켜는 순서: ① 에어쉽 `site_bid_bridge.enabled=true` ② 건강 신호가 tomo 에 정상으로 보임 ③ tomo 설정 `executor='airship'` ④ tomo `accepting=true`.

되돌리기:

| 단계 | 조작 | 효과 |
|---|---|---|
| 1 | tomo 설정 `executor='manual'` | 새 신청은 수동. 워커 건강과 접수가 분리된다 |
| 2 | 에어쉽 `site_bid_bridge.enabled=false` | 새 작업 생성 중단. 진행 중 건의 결과 전달은 계속한다 |
| 3 | 진행 중 건을 건별 「수동 전환」 | 에어쉽 행 닫힘 |
| 4 | 마이그레이션 down | 진행 행 0건일 때만 |

워커는 어느 단계에서도 건드리지 않는다.

## 9. 워커 재시작 필요 여부

**필요 없다.** 워커는 `market='mercari'` 행을 출처와 상관없이 읽는다. 정산은 RPC 를 부르고 분기는 DB 안에 있다. 전제는 지금 워커가 실입찰 상태(`MERCARI_BID_ENABLED=true`, `MERCARI_BID_DRY_RUN=false`)라는 것이다. 현재 값은 `worker_heartbeat(name='mercari_bid').meta` 로 읽는다(이번에 확인 못 함).

## 10. Ren 이 정할 것

| 번호 | 정할 것 | 기본값(추천) | 다른 선택 |
|---|---|---|---|
| 1 | 낙찰되면 고객 카드를 바로 결제할까 | 아니오. 운영자가 낙찰을 확인한 뒤 결제. 5건 연속 맞으면 자동으로 바꿈 | 처음부터 자동 |
| 2 | 워커 재시작 | 안 함(필요 없음) | — |
| 3 | 상한가 한도를 언제 올릴까(30,000엔 → 100,000엔) | 워커로 낙찰 3건·유찰 3건이 사고 없이 끝난 뒤 | 켤 때 바로 |
| 4 | 같은 상품에 에어쉽 고객과 tomo 고객이 겹칠 때 | 먼저 신청한 쪽. 뒤쪽에는 「다른 회원이 먼저 입찰 신청했어요」 | 에어쉽 고객 우선 |
| 5 | 입찰 시점 | 마감 2분 전(에어쉽과 같음) | 신청 직후 |
| 6 | 카드 결제가 거절된 낙찰 건도 메루카리에서 살까 | 산다(계정 제한 방지). 고객에게 48시간 재결제 요청 | 안 산다 |
| 7 | 하루 입찰 한도 | 에어쉽과 합산(지금 값 그대로) | tomo 몫을 따로 정함 |
| 8 | 야후옥션 확장 | 메루카리가 안정된 뒤 따로 설계 | — |
| 9 | 고객 취소 마감 | 마감 30분 전 | 15분 전 |
| 10 | 수동으로 바꾸는 기준 | 로그인 풀림 30분 지속·계정 제한·접수 불명 2건 연속 | — |

## 11. 확인 못 한 것

| 항목 | 왜 필요한가 |
|---|---|
| 운영 워커의 현재 환경 값(`MERCARI_BID_ENABLED`, `MERCARI_BID_DRY_RUN`, `MERCARI_BID_VIA`, `WORKER_AUTO_UPDATE`) | 실입찰 상태인지, 입찰 계정이 어느 것인지(`ego` 면 다른 계정), 워커가 코드를 스스로 받는지 |
| 2026-11-19 사례(시간 초과·재로그인)의 원인이 지금 코드에서 해결됐는지 | 운영 기록·발사 기록을 읽지 못했다. 같은 일이 나면 3.2절대로 「못 넣음」 또는 「보류」로 끝난다 |
| `notifications` 표의 insert 트리거(푸시·알림톡·메일) | 워커가 시스템 회원에게 직접 넣는 알림(상한 초과, 못 넣음)이 밖으로 나가지 않는지. A1 에서 확인한다 |
| `_tg_bids_after`, `auction_over_max_notice`, `auction_bid_extended_notice`, `auction_bid_max_changed` 함수 본문 | 분기 위치. 트리거 이름만 확인했다 |
| `_bid_limit_check` 의 면제 조건(`exempt`) | 시스템 회원 처리 방식 |
| `/admin/auction` 의 집계·내 차례 쿼리 전체, `admin_mercari_bid_status` 본문 | 제외 조건을 넣을 곳 |
| `connected_sites` 표 칸, `/api/site-hook/$site` 처리부, 훅이 동기 응답을 돌려줄 수 있는지 | 스위치 위치와 `bid.cancel` 방식. `hook.ts`·`bridge.server.ts` 는 함수 이름만 봤다 |
| 에어쉽에서 1분 HTTP 크론을 돌리는 기존 방식 | `/api/cron/site-bids` 를 무엇이 부르는지 |
| tomo 운영 API 가 사람 없는 시스템 주체 호출을 받는지, money 권한 판정 | `lib/ops-bridge.ts` 서명 줄만 봤다. `app/api/ops/[...path]/route.ts`·`lib/ops-api.ts`·`lib/market-bid-ops.ts` 본문은 읽지 못했다 |
| tomo 0050·0052·0053 의 함수 실제 이름 | 이 문서의 함수 이름은 15번 4.2절 기준이다. 구현 전에 대조한다 |
| 우리 메루카리 계정의 결제 수단, 낙찰품 수령 주소·입고 예정 등록 절차 | 5.2절 3~4단계. 코드에 없다 |
| tomo `ops_outbox` 발송부, `app/api/cron/market-bids/route.ts` | 재알림·승인 해제 실행 경로 |
| 야후 입찰기(`yahoo.ts`·`index.ts`) 상세 | 이번 범위는 메루카리다. `db.ts` 의 조회 조건만 확인했다 |

## 12. A1·T1 구현 기록 (2026-11-27)

### 12.1 A1 에어쉽 DB — 완료·운영 적용(스위치 꺼짐)

에어쉽 커밋 `daa85c27`(migrate-vercel), 마이그레이션 `20261128100000_site_bids`(+ `.down.sql`, `docs/sql/20261128100000_site_bids.rollback-test.sql`). 상세·md5 표는 에어쉽 `docs/connected-sites.md` 「연결 사이트 입찰 A1」.

| 항목 | 결과 |
|---|---|
| 적용 | 2026-11-27 21:40 KST, 대시보드 쿼리 DO 블록 한 번. `site_bid_bridge('tomo')` enabled=false, cap 30,000엔, max_open 5 |
| 시스템 회원 | `5eea0538-eab4-4262-8bb0-f32e9369536c`(이메일·전화 없음, 미인증, 로그인 차단). 알림 행은 BEFORE 트리거가 버리고, 바우처 원장은 거절(가입 축하 bonus 만 버림). 적용 뒤 원장 0·알림 0 |
| 분기 위치(운영 정의 위 맨 앞) | `_auction_bid_deposit`(begin 바로 뒤), `_settle_bid_core`(상태 검사 뒤·패배 처리 앞), `_auction_over_max_notice`·`_auction_bid_extended_notice`(begin 뒤), `_auction_bid_max_changed`(사건 insert 뒤·알림 앞), `_tg_bids_after`(mem 계산), `_orders_auction_link_guard`(begin 뒤, 관리자·RPC 도 거절), `admin_mercari_bid_status`(`site_active` 추가) |
| md5 전 → 후 | _auction_bid_deposit a25b8477→165463df, _settle_bid_core 4969976d→fa1055d9, _auction_over_max_notice 4d5fd67a→b57fe0b2, _auction_bid_extended_notice f167464a→c181b391, _auction_bid_max_changed 10c4577a→dd140945, _tg_bids_after ff10913d→6b4f6447, _orders_auction_link_guard 9974eea4→261dceeb, admin_mercari_bid_status 5214ddb9→7edf96c7. 돈 함수(settle_checkout·spend_voucher·_auction_capture·_auction_win_order·pay_auction_order·release_auction_deposit·worker_settle_bid·_bid_limit_check 등 15개) 불변 |
| 리허설 | ① 에어쉽 낙찰·유찰 결과 분기 전후 같음(주문 생성·바우처 결제·알림 4) ② 연결 행 원장 0·주문 0·알림 0 ③ CHECK·주문 연결·원장 거절 ④ 겹침 양방향 거절 ⑤ 꺼짐 거절. 결함 주입 5종 모두 검출. down 실행 시 md5 원복 |
| 운영 확인 | 적용 뒤 리허설 재통과, 워커 생존 신호 정상(mercari_bid enabled=true·dryRun=false), 진행 입찰 1건(야후 placed)·전체 323행 그대로 |

설계 11절 「확인 못 한 것」 중 메운 것:

| 항목 | 확인 |
|---|---|
| notifications insert 트리거 | `_app_push_on_notification`(앱 푸시만, device_tokens 기준, /admin 링크 제외) + `a_notifications_group_pay_mute`. 알림톡·메일 트리거 없음 |
| 워커 직접 쓰는 알림 | `notifyUser`(시스템 회원 → 행 버림), `notifyAdmins`(관리자에게 그대로, TOMO 표시 없음) |
| _bid_limit_check | 면제 칸 없음. 연결 행은 예치 분기에서 호출 전에 돌아간다 |
| 운영 워커 값 | 생존 신호 meta: enabled=true, dryRun=false. 자체 업데이트는 `worker/` 변경이 있을 때만 받는다(이번 커밋은 worker/ 무변경) |
| admin_ops_counts | auction_unreleased 는 deposit_krw>0 만 세어 연결 행 제외. members_new 에 시스템 회원 1 |
| 온보딩 메일 | email_confirmed_at 없는 회원 제외 → 시스템 회원 대상 아님 |

### 12.2 T1 tomo — 12.4에 기록(아래)

### 12.3 다음 작업자(T1·A2·A3·T2·R)가 알아야 할 것

- T1: 워커 건에도 마감 30분 전 미입찰 자동 취소 필요(0052·0053 은 executor='manual' 만). 재알림 `bid.to_place_due` 2h·1h 는 수동·워커 공통.
- A2: `site_bid_upsert` 오류는 접두어로 구분한다(`site_disabled`·`auction_taken`·`bad_max`·`bad_ends_at`(마감 10분 이내 거절)·`too_many_open`·`bad_auction_id`). 멱등 키는 (site, tomo 신청 id). `site_bid_close_missed()` 는 워커가 죽었을 때를 위한 것으로 1분 크론에서 부른다. 결과 판정의 「제출된 발사」 = `auction_bid_fires` 에서 `submitted_at is not null or ok is distinct from false`.
- A2: 연결 행 정산 결과(`_settle_bid_core`)에는 `site` 키가 붙고 주문·바우처는 없다. 낙찰은 tomo `hold(worker_won)` 로만 보낸다.
- A3(켜기 전 필수): `/admin/auction` 목록·건수·통계·「내 차례」에서 `origin_site is not null` 제외, 「낙찰 주문 만들기」·「예치 해제」 숨김.
- 워커 일일 한도는 연결 행 합산. 워커 관리자 알림 제목에는 TOMO 표시가 없다.
- 리허설 행은 반드시 DO 블록 안에서 만들고 롤백한다. 커밋된 mercari·requested 행은 워커가 3초 안에 실제로 입찰한다.

### 12.4 T1 tomo 구현 기록 (2026-11-27) — 0055 운영 적용

설계와 다르게 정한 것: 낙찰 확인 대기는 새 상태가 아니라 **보류 + `hold_reason='worker_won'`**(0052 의 보류 → 낙찰 처리 전이를 그대로 쓴다). 실행자 값은 0050 그대로 `'airship'`(= 워커). `auto_capture`·`bid.to_buy_due`·`executor` 전환 경로·고객 취소의 에어쉽 동기 요청은 이번 범위 밖(T2).

**DB(0055_market_bid_worker.sql)**

| 항목 | 내용 |
|---|---|
| 칸 | `market_bid_settings.pause_reason`·`paused_at`(자동 중단 사유), `market_bids.worker_final_jpy`(워커가 본 낙찰가, 확인 전) |
| 표 | `market_bid_worker_health`(한 행): received_at·worker_at·enabled·dry_run·logged_in·bid_enabled·ok·reason·meta. 운영자 읽기만 |
| 판정 | `market_bid_worker_problem()` → 정상이면 null, 아니면 `no signal`·`signal lost`(받은 지 5분 넘음)·`worker heartbeat stale`·`worker disabled`·`worker dry run`·`mercari login needed`·`bidding switched off` |
| 자동 중단 | `market_bid_worker_watch()`(크론 1분 + 건강 신호 받을 때): 설정 `executor='airship'` 이고 접수 중인데 비정상이면 accepting=false, pause_reason=`auto: worker <이유>`, 이벤트 `bid.worker_down` 1회. 자동 재개 없음. 운영자가 접수를 켜면 사유를 지운다. 워커가 비정상인데 켜려 하면 `mb: worker down`. `executor='manual'` 이면 무관 |
| 크론 | ① 마감 30분 전 `authorized` 인 수동 건·**접수 확인 없는 워커 건** → missed + 승인 해제 ② 접수 확인된 워커 건: 마감 30분 안에서 워커 비정상 → 보류 `worker down before end`, 마감 15분 지나도 `authorized` → 보류 `result overdue`(둘 다 승인 유지) ③ 재알림 `bid.to_place_due:<id>:2`·`:1`(마감 2·1시간 전, 수동 건 전부·워커 건은 미접수 또는 워커 비정상), `:arm`(워커 건 승인 10분 뒤에도 미접수). 건당 시점당 1회(dedupe 키) |
| 고객 취소 | 고객 본인은 `authorized` 에서 마감 30분 전부터, 그리고 접수 확인된 워커 건은 `mb: cancel closed`(화면 문구 mb.err.cancelClosed). 운영자·서버는 그대로 |
| 시스템 주체 | `ops_actors.is_system`, 행 `site-bids@system.airship.click`(profile 없음, 소유자 아님, CHECK 로 강제) |
| 알림 | `mb_won_check`(「낙찰된 것으로 보여요. 확인한 뒤 결제하고 알려 드릴게요」) |
| 운영 적용 | 2026-11-27 22:0x KST, pg-meta 쿼리 한 번. 적용 전후 md5 불변: request_market_bid c7b50f33·market_bid_set_won 9a1e23ea·market_bid_to_order c238a5bb·market_bid_release 615fc7ff. 설정 그대로(executor=manual, accepting=false), MB000001 그대로 |

**리허설(BEGIN … ROLLBACK, 시험 행은 MBT 코드)** — 1묶음 통과(`TESTRESULT PASS`), 적용 전 잔존 0 확인.

| 묶음 | 확인 |
|---|---|
| A 워커 낙찰 | armed(사건 기록·같은 ref 재호출 again·다른 ref 거절) → 입찰됨 → `market_bid_worker_won` = 보류 worker_won·승인 그대로·매입액 없음·알림 mb_won_check·이벤트 bid.hold, 같은 값 재호출 again → 운영자 `market_bid_set_won`(hold → won) → 매입 기록 → `market_bid_to_order` → 대행 주문 paid, paid_krw = 매입액 |
| B 자동 취소 | 미접수 워커 건(마감 20분) → missed + 승인 releasing. 수동 건(회귀) → missed. 접수 + 워커 정상 → 그대로 |
| C 불명 | 보류 submit_unknown 은 크론 뒤에도 보류·승인 authorized |
| D 건강 신호 | 실행자 manual 이면 6분 끊겨도 접수 유지. 접수된 워커 건(마감 20분)은 보류 `worker down before end`. 실행자 airship → 접수 자동 중단 `auto: worker signal lost`·bid.worker_down 1건(크론 다시 돌려도 1건). 비정상일 때 운영자 켜기 → `mb: worker down`. 신호 복구 → 자동 재개 안 함. 운영자 켜기 → 사유 지움. `logged_in=false` 신호 → 바로 중단·이벤트 2건째 |
| E 시스템 주체 | 시스템 행 존재, `is_system + is_owner` 거절(CHECK). 운영자 세션으로 `market_bid_set_armed`·`market_bid_worker_won` → `mb: admin only`(서버 권한만) |
| F 재알림 | 마감 90분 → `:2` 1건·`:1` 0건 → 마감 50분으로 → `:1` 1건, 크론 세 번에도 건당 시점당 1건. 접수된 워커 건은 재알림 없음. 미접수 20분 → `:arm` 1건 |
| G 고객 취소 | 마감 25분 → cancel closed, 접수된 워커 건(5시간) → cancel closed, 5시간 수동 건 → 취소·승인 해제, 운영자 → 25분 건 취소됨 |
| 결함 주입 | ① 자동 취소 조건에서 `armed_at is null` 제거 → B1 실패 ② 워커 낙찰을 바로 won → A4 실패 ③ 자동 중단의 실행자 조건 두 겹 제거 → D0 실패(한 겹만 빼면 UPDATE 조건이 막아 통과 — 이중 방어 확인) ④ 고객 취소 마감 제거 → G1 실패 |

money 경로 거절(시스템 주체가 `won`·`missed`·`cancel`·`settings` 호출)은 앱 `opsActorGate`(단위 테스트)와 운영 서명 호출(아래)로 확인했다.

**운영 API — A2 작업자가 그대로 부르는 형태**

공통: 서명 v1(docs/aaa/12 3.2). 헤더 `x-ops-actor-email: site-bids@system.airship.click`, `x-ops-actor-id: <에어쉽 쪽 고정 id, 예 site-bids>`(첫 호출 때 묶이고 그 뒤로 같아야 한다), `x-ops-scope: ops`. 시스템 주체는 아래 4경로만 부를 수 있다(다른 경로·money scope = 403 `system actor: …`). 사람 운영자가 이 4경로를 부르면 403 `system route only`.

| 경로 | 요청 | 응답 `data` | 비고 |
|---|---|---|---|
| `GET /api/ops/market-bids/worker-queue` | 쿼리 없음 = `executor='airship'`·`authorized` 전부(마감 순, 200건). `?ids=<uuid,…>`(100개까지) = 그 건들(상태·실행자 상관없이) | `{ items: [{ id, code(MB), status, executor, executor_ref, armed_at, source, source_id(메루카리 상품 id m…), cap_jpy(상한가 엔), seen_price_jpy, seen_bids, ends_at, authorized_at, auth_expires_at, placed_at, last_bid_jpy, worker_final_jpy, hold_reason, updated_at, url, title, image }], total }` | 작업 생성(`site_bid_upsert`)에 필요한 값 전부. `ids` 는 에어쉽 행 맞추기용(tomo 쪽이 이미 닫혔는지) |
| `POST /api/ops/market-bids/worker-health` | `{ worker_at: ISO(worker_heartbeat 시각), enabled, dry_run, logged_in, bid_enabled: boolean, meta?: object }` | `{ ok, reason, paused_now, accepting, executor, pause_reason }` | 1분마다. request_id 없음(덮어쓰기). 형식이 틀리면 400 `mb: bad health` |
| `POST /api/ops/market-bids/:id/armed` | `{ request_id: uuid, expected_status: "authorized", executor_ref: "<auction_bids.id>" }` | `{ result: { status, armed_at, executor_ref, again? } }` | 수동 건이면 409(`current_status: "manual:authorized"`). 다른 ref 로 이미 접수됐으면 400 `mb: armed by other` |
| `POST /api/ops/market-bids/:id/worker-result` | `{ request_id, expected_status, result, … }` result 별: `placed` {amount, ends_at?, evidence?} · `outbid` {price, evidence?} · `lost` {final_price(낙찰자 없으면 0)} · `failed` {reason} · `unknown` {} · `won` {final_price} | placed/outbid/lost/failed = M5 응답 형태(`{ ok, status, released?, error? }`), won = `{ result: { status: "hold", reason: "worker_won", buy_due } }` | `failed` 는 입찰이 한 번도 안 들어간 건이면 「못 넣음」+ 승인 해제, 들어간 적 있으면 보류 failed_after_submit. `unknown` = 보류 submit_unknown. **`won` 은 매입하지 않는다**(낙찰 확인 대기). 수동 건 409 |

멱등: 같은 `request_id` 는 한 번만 실행되고 다시 보내면 저장된 응답(`replayed: true`). request_id 는 uuid 여야 하므로 설계 3절의 `armed:<행 id>` 같은 문자열은 uuid v5(이름 기반)로 바꿔 보낸다. `expected_status` 가 지금 상태와 다르면 409 `{ current_status, expected_status }` — 다리 작업은 `worker-queue?ids=` 로 지금 상태를 읽고 보낸다.

**검증**: tsc 0, eslint 오류 0, vitest unit 48파일 378개 통과(새 `tests/unit/market-bid-worker.test.ts`), next build 성공. 커밋 `fd500ed`, Actions server-image·db-tests·smoke 성공, `/api/health` version fd500ed·embeds ok.

**운영 서명 호출(데이터 쓰기 없음)**: 시스템 worker-queue 200(빈 목록) · 시스템 settings(money) 403 `system actor: money not allowed` · 시스템 won(ops) 403 `money scope required` · 시스템 사람 경로(GET market-bids) 403 `system actor: route not allowed` · 사람 worker-queue 403 `system route only` · health 잘못된 본문 400 `mb: bad health` · armed request_id 없음 400 · 사람 기존 목록 200. 첫 호출로 시스템 행의 `center_actor_id` 가 **`site-bids`** 로 묶였다 — A2 는 `x-ops-actor-id: site-bids` 를 그대로 쓴다.

### 12.5 A2 가 알아야 할 것(T1 뒤)

- 접수 확인이 실패한 채(armed 응답을 못 받음) 마감 30분 전이 되면 tomo 가 그 신청을 「못 넣음」으로 닫고 승인을 푼다. **이때 에어쉽 행이 살아 있으면 워커가 승인 없는 입찰을 한다.** 1분 크론에서 열린 연결 행마다 `worker-queue?ids=` 로 tomo 상태를 읽고, tomo 가 `authorized`·`placed`·`outbid`·`hold` 가 아니면 즉시 `site_bid_cancel`. armed 가 409 를 돌려줘도 같다.
- 낙찰은 `result: "won"` 만 보낸다(tomo 가 보류로 둔다). `won`·`missed`·`cancel` 사람용 경로는 시스템 주체로 못 부른다.
- 접수 확인된 워커 건은 고객이 tomo 에서 취소하지 못한다(T2 에서 `bid.cancel` 동기 요청과 같이 연다).
- `bid.requested` 훅 본문은 바꾸지 않았다(`target.id` = 신청 id, `code` = MB 번호). 수동 건도 같은 이벤트를 보내므로 `worker-queue` 로 실행자를 거른다. 새 이벤트 `bid.to_place_due`(재알림)·`bid.worker_down`(접수 자동 중단)은 운영 알림용이다.
- 건강 신호가 5분 끊기면 tomo 가 접수를 멈춘다(실행자 airship 일 때). 다리 스위치를 끌 때도 건강 신호는 계속 보내야 한다(아니면 접수가 멈춘다 — 의도된 동작).
- 리허설 중 운영 DB 에서 `cron_market_bids()` 를 한 번 직접 불렀다(할 일 0건, cron_runs 1행). T 번호 시퀀스는 롤백된 리허설의 주문 생성으로 1개 건너뛰었다(시퀀스는 롤백되지 않음).

### 12.6 A2·A3 에어쉽 구현 기록 (2026-11-27) — 운영 배포, 스위치 꺼짐 유지

에어쉽 커밋 `3fbd8040`(migrate-vercel), Actions server-image 배포. 상세 표: 에어쉽 `docs/connected-sites.md` 「연결 사이트 입찰 A2·A3」. 스위치 `site_bid_bridge.enabled=false`, tomo 설정(executor=manual, accepting=false) 그대로. 워커 코드·env·재시작 없음.

| 항목 | 내용 |
|---|---|
| 다리 작업 | `src/lib/connected/site-bids.ts`(판정·흐름, 순수) + `site-bids.server.ts`(DB·호출). 시스템 주체 `site-bids` / `site-bids@system.airship.click`, scope ops |
| 1분 크론 | `POST /api/cron/site-bids`(CRON_SECRET). pg_cron `site_bids_bridge` `* * * * *` 운영 등록(22:41 KST, Vault `airship_cron_secret`, 다른 크론과 같은 방식). 등록 전 DO 블록 되돌림 리허설 |
| 순서 | ① 건강 신호(스위치 꺼져도) ② `site_bid_close_missed()` ③ 연결 행 있으면 `worker-queue?ids=` → 대조 취소·결과 전달 ④ 스위치 켜짐이면 `worker-queue` → `site_bid_upsert` → `armed` |
| 건강 신호 | `bid_enabled = auction_worker_settings.bid_enabled AND site_bid_bridge.enabled`. **다리 스위치가 꺼져 있으면 tomo 는 「bidding switched off」(비정상)로 받는다** — 실행자를 airship 으로 먼저 바꿔도 접수하지 않게. meta 에 `bridge_enabled`·`worker_bid_enabled`. 켜는 순서(8절) ①→② 가 그대로 맞는다 |
| request_id | uuid v5(고정 이름공간): armed = `armed:<에어쉽 행 id>`, 결과 = `<행 id>:<키>`(키 예 `placed:1100`·`won:1300`·`failed`·`unknown:1100`), upsert 거절 = `<tomo id>:reject:<코드>` |
| 결과 매핑 | 12.4 표 그대로. 보강: tomo 가 아직 authorized 인데 워커 결과가 won·lost(제출 있음)면 먼저 `unknown`(보류) — tomo 는 authorized 에서 won·lost 를 안 받는다. failed + 제출된 발사 있음 + tomo `placed_at` 없음 → `unknown`(tomo 의 failed 는 이때 「못 넣음·승인 해제」로 읽어 넣었을 수 있는 입찰의 승인을 풀어 버린다). `placed` 는 마감 30초 전까지만(tomo `mb: ended`). cancelled 행은 보내지 않는다(수동 전환 몫) |
| 중복 방지 | 보낸 키를 `auction_bids.origin_pushed.done` 에. 409·무응답은 다음 분에 새 상태로, 그 밖 4xx 는 `origin_pushed.err` 에 적고 다시 안 보냄 + 에어쉽 관리자 알림 1번 |
| 대조 취소 | requested 행: tomo 에 없음·executor≠airship·상태가 authorized/placed/outbid/hold 아님 → `site_bid_cancel`. armed 409·400 도 즉시 닫음. placed·outbid 행은 닫을 수 없어 관리자 알림 1번(에어쉽 경매 화면에서 「유찰」로 닫아 워커 재입찰을 멈추라는 안내) |
| tomo 무응답 | 「확인 못 함」 → 행·알림 그대로. 예외 2개: 접수 확인 전 행 마감 30분 안 → 닫음(tomo 도 그 시각 「못 넣음」), 접수 확인된 행도 마감 10분 안 + tomo 5분 넘게 못 읽음(`connected_sites.last_ok_at`) → 닫음. 승인이 살아 있음을 증명 못 한 채 넣으면 낙찰 때 에어쉽 돈이 나간다. 닫으면 tomo 는 결과 지연 보류(승인 유지, 돈 안 나감) |
| 훅 | `bid.requested` 새 이벤트면 가져오기 1회(스위치 꺼짐 = 호출 0). `bid.to_place_due`·`bid.worker_down` 알림 이름 추가 |
| A3 | `/admin/auction`: 기본 목록·칩·상태 건수에서 연결 행 제외, 마켓 줄 「연결 사이트(TOMO)」(`?m=site`), 고객 칸 「TOMO MB…」, 취소·주문 만들기·바우처 풀기 숨김. 회원 목록·내보내기·신규 회원 수(`admin_ops_counts` 마이그레이션 `20261128110000` 운영 적용, md5 821f708f→1ed82108)에서 시스템 회원 제외. 마켓 입찰 화면에 연결 스위치·입찰기 신호 줄, 칸 「실행자」(워커·접수 시각/미접수, 수동), 「낙찰 확인 대기 ¥…」 배지·구매 기한, 「에어쉽 입찰 행 보기」 |
| 그대로 둔 것 | 워커 `notifyAdmins`(연결 행 낙찰·미실행 등 관리자 알림, 제목에 TOMO 없음) — worker/ 금지 |
| 검증 | `site-bids.check.ts`(uuid v5 RFC 기준값, 매핑 22, 취소 조건 12, 흐름 7묶음, 결함 주입 6종 검출). DB 롤백 리허설 `docs/sql/20261128100000_site_bids.a2-rollback-test.sql` PASS(꺼짐 거절·upsert 멱등·armed 기록·409→cancel·거절 코드 5종·close_missed·전달 기록·알림/주문/원장/고객 입찰 수 불변), 결함 주입 FAIL 확인. vite build·tsc(새 파일 오류 0)·eslint(새 파일) |
| 운영 확인 | 22:39 수동 1회·22:41부터 크론: 응답 `health: not ok: bidding switched off`, rows 0, 호출은 건강 신호뿐. tomo `market_bid_worker_health` 갱신(enabled·logged_in true, bid_enabled false, meta.bridge_enabled false). tomo 설정 accepting=false·executor=manual 그대로. 에어쉽 auction_bids 323행·상태별 수·진행 0건 작업 전과 같음, 워커 생존 신호 계속 갱신, 연결 사이트 ops_log 에 시스템 기록 0(건강 신호는 남기지 않음). 회원 목록 맨 위에서 시스템 회원 빠짐 확인 |

### 12.7 T2·R·S 가 알아야 할 것(A2·A3 뒤)

- T2 수동 전환: 에어쉽 행을 먼저 닫고(`site_bid_cancel`, requested 만) 그다음 tomo `executor` 를 바꾼다. 다리 작업은 cancelled 행의 결과를 보내지 않으므로 순서가 바뀌어도 tomo 승인을 풀지 않는다. 그러나 tomo 가 먼저 manual 이 되면 다리 작업이 requested 행을 「tomo: executor manual」로 바로 닫는다(의도). 에어쉽 쪽 「수동 전환」 버튼·`ops-routes.ts` 의 `POST /market-bids/:id/executor` 허용은 아직 없다.
- T2 고객 취소(워커 건): 설계 3.4 의 에어쉽 동기 `bid.cancel` 은 아직 없다. tomo 가 먼저 취소하면 다음 분 대조가 requested 행을 닫는다(최대 1분 지연). 마감 30분 안 고객 취소는 tomo 가 막는다.
- T2 고객 문구: 워커 건은 「마감 직전(2분 전)에 입찰」, 입찰 0건 상품은 신청 직후 바로 입찰(취소 불가) — 15번 5.1절과 대조.
- R: 켜는 순서 ① 에어쉽 `site_bid_bridge.enabled=true`(그 순간부터 다음 분에 가져오기 시작, 지금 tomo 에 authorized·airship 건 0) ② tomo 건강 신호 ok 확인 ③ tomo `executor='airship'` ④ `accepting=true`. 끄는 순서는 8절. 크론을 지우면 5분 뒤 tomo 가 워커 실행자 접수를 자동 중단한다.
- R4(끝난 경매)·S1 전에: upsert 는 마감 10분 이내를 `bad_ends_at` 으로 거절하고 tomo 에 failed(못 넣음)를 보낸다 — 「끝난 경매로 R4」 는 에어쉽 행이 만들어지지 않는다. R4 는 마감이 10분 넘게 남은 상품(입찰 0건이면 워커가 바로 넣으므로 입찰 있는 상품)으로 하거나, 롤백 블록에서만 한다.
- 연결 행이 있는 동안 워커 일일 한도는 에어쉽 고객 건과 합산된다(A1 그대로).

## 13. T2·R 기록 (2026-11-27)

범위: 수동 전환·워커 건 고객 취소 틈·실행자 기본값·고객 문구·구매 기한 재알림(T2), 실입찰 없는 리허설(R). 에어쉽 스위치 `site_bid_bridge.enabled=false`, tomo `accepting=false` 그대로. 워커 코드·env·재시작 없음.

### 13.1 한 일

| 항목 | tomo | 에어쉽 |
|---|---|---|
| 수동 전환 | `0056` `market_bid_set_executor(id, 'manual', 메모, expected, worker_closed)`: authorized·hold, 입찰 전(placed_at 없음)만. 접수 확인(armed)된 건은 `worker_closed=true`(운영 API = 에어쉽 통로)일 때만. 운영 API `POST /market-bids/:id/executor`(ops). 어드민 상세 「수동 전환(워커 → 수동)」 — 접수 전 워커 건만, 접수된 건은 「에어쉽 마켓 입찰 화면에서」 안내 | 마켓 입찰 상세 「수동 전환」 버튼. `connected-ops` 통로가 `site_bid_cancel` 을 먼저 부르고 못 닫으면(placed·firing·제출 발사) 409, tomo 를 부르지 않는다. `ops-routes.ts` executor=ops |
| 접수된 워커 건 닫기 막기 | 트리거 `market_bid_worker_close_guard`: 접수된 워커 건(authorized·hold)을 사람이 「못 넣음」·「운영 취소」로 바꾸면 `mb: worker armed`(먼저 수동 전환). 서버 권한(다리 작업 결과 전달)은 그대로. 어드민 버튼도 접수된 워커 건은 「보류」만 | — |
| 고객 취소 틈 | (2번 판정 13.2) | `20261128120000_site_bids_stage`: 접수 전 행 = `bidding`(워커가 안 읽음), armed 성공 뒤 `site_bid_release` → `requested` |
| 실행자 기본값 | 운영 설정 `executor='airship'`(23:05 KST, `admin_market_bid_settings` 로 — 활동 기록 남음). 접수 켜기 시도 → `mb: worker down`(에어쉽 스위치 꺼짐 = 「bidding switched off」) | — |
| 고객 문구 | 패널: 실행자 airship 이면 「마감 직전(약 2분 전)에 입찰, 입찰 0건 상품은 신청 직후 첫 입찰」(`mb.panel.workerNote`), 동의 1 「입찰 준비가 끝난 뒤(보통 몇 분 뒤) 취소 불가」(`agree1w`), 동의 2 「낙찰을 확인한 뒤 낙찰가 기준 금액만 결제」(수동·워커 공통, 「자동」 삭제). 상세: 결제 복귀 문구 `payOkWorker`, 접수된 워커 건은 취소 버튼 대신 `mb.d.armed`. 패널 설정 읽기에 executor 추가 | — |
| FAQ·llms·AI 상담원 | `docs/aaa/15-market-bid-faq.patch` 적용 후 워커 방식으로 고침(5문항 ko/ja: 마감 직전 입찰·0건 상품 즉시, 낙찰 확인 뒤 결제, 취소는 입찰 준비 전·마감 30분 전까지, 유찰 = 승인 해제·청구 없음, 낙찰 보장 아님, 접수 중지 때 「지금은 입찰 신청을 받지 않아요」). 플래그(`marketBidEnabled`)일 때만. 환율 가산·전체 한도 문구 없음(단위 테스트로 막음). 패치 파일은 적용했으므로 삭제 | — |
| 구매 기한 재알림 | 크론: 낙찰 확인 대기(보류 worker_won)·매입 중(won)·미구매 주문(ordered + 대행 paid)에 `bid.to_buy_due` — 마감 뒤 2·12·20시간 구간마다 1회(구간 지난 단계는 건너뜀, 크론이 멈췄다 와도 한 번만). 이벤트 종류·`OPS_EVENT_TYPES` 추가 | 이벤트 이름 표 `bid.to_buy_due` |

### 13.2 틈 판정(고객 취소 직후 워커 입찰)

| 경우 | 고치기 전 | 고친 뒤 |
|---|---|---|
| 마감 2분 전 창(예약 입찰) | 틈 없음. 고객 취소는 마감 30분 전까지, 대조가 1분 안에 requested 행을 닫는다 | 같음 |
| **입찰 0건(마감 미정) 상품** | **틈 있음.** 워커는 `urgency.firstNow`(requested·placed_at 없음·화면 마감 null)면 행을 읽자마자(3초 주기) 첫 입찰을 넣는다. 다리 작업은 upsert(requested) 뒤에 armed 를 부른다. armed 가 무응답이거나 upsert~armed 사이에 고객이 취소하면 tomo 는 취소·승인 해제, 에어쉽 행은 이미 placed → 닫을 수 없다(승인 없는 입찰, 낙찰 시 우리 돈) | **막음.** upsert 는 `bidding`(메루카리 루프 조회 조건 밖). armed 가 성공해야 `requested` 로 연다. armed 뒤에는 tomo 가 고객 취소를 막는다(0055). armed 409(고객 먼저 취소) → bidding 행을 닫는다(입찰 0). armed 무응답 → bidding 그대로, 다음 분 재시도 |
| 운영자가 tomo 에서 접수된 워커 건을 취소·못 넣음 | 틈 있음(에어쉽 행은 다음 분 대조까지 살아 있음, 그 사이 마감 2분 창이면 입찰) | DB 트리거로 거절. 에어쉽 화면 「수동 전환」(에어쉽 행 먼저 닫음) 뒤에만 |
| 수동 전환 순서 | — | 에어쉽 통로: site_bid_cancel(requested·bidding 만) → tomo executor. tomo 어드민: 접수 전 건만(에어쉽 행이 있어도 bidding = 안 읽힘, 다음 분 armed 409 로 닫힘) |

### 13.3 리허설 결과(R, 실입찰 없음)

| 번호 | 방법 | 결과 |
|---|---|---|
| R① tomo | `docs/aaa/16-t2-rehearsal.sql` 을 0056 본문 뒤에 붙여 운영 DB 한 번(끝에서 예외 → 전부 롤백). 시험 행 MBT90n 8개 | 적용 전·뒤 모두 `TESTRESULT PASS A1~A8 B1~B6 C1~C3 D1~D5 E1 E2 F1`. A 수동 전환(접수 전 됨·again·접수된 건 거절/통로면 됨·메모 필수·manual 만·들어간 건 거절·권한), B 접수된 워커 건 운영 취소·못 넣음 거절·고객 취소 거절·접수 전 고객 취소 됨·서버 권한 못 넣음 됨·수동 전환 뒤 운영 취소 됨, C armed → 입찰됨 → 워커 낙찰 = 보류 worker_won·매입 없음 → 운영자 낙찰 처리 = won·매입액 ≤ 승인액 → 매입 기록(T 번호 생성은 시퀀스 때문에 생략, T1 에서 확인), D 구매 기한 재알림(2시간·12시간·지난 구간 건너뜀·결과 없는 건 제외·21시간에 처음 본 건 :20 하나만), E 실행자 airship·접수 켜기 거절, F 건강 신호 6분 전으로 당김 → 접수 자동 중단 `auto: worker signal lost`·bid.worker_down 1건 |
| R① 결함 주입 | 접수 확인 검사 제거 → FAIL A3. 재알림 구간을 (2,24)(12,24)(20,24) 로 → FAIL D5(3건). 트리거 제거 → 예외(PASS 아님) | 검출 |
| R① 에어쉽 | `docs/sql/20261128120000_site_bids_stage.rollback-test.sql` + 단위 검사 `site-bids.check.ts`(가짜 tomo 응답: armed 성공·무응답·409, release 실패 복구) | PASS(적용 전·뒤). 결함 주입(upsert=requested) FAIL 1·2·7. 단위 결함 주입 2종 검출 |
| R② 건강 신호 끊김 | 에어쉽 크론은 멈추지 않고 tomo 롤백 블록에서 `received_at` 을 6분 전으로(F1) | 접수 자동 중단·이벤트 1회·크론 두 번에도 1회 |
| R③ 스위치 꺼짐 호출 0 | 에어쉽 `net._http_response`(13:39~14:06 UTC 27회 전부 `rows:0`·`imported:[]`·`tomo:skip`), tomo `ops_requests` 시스템 주체 기록 0. 훅은 단위 검사 6(스위치 꺼짐 = 호출 0) | 0회 |

운영 DB 영향: 롤백 블록이라 시험 행·이벤트 0(적용 뒤 MBT 0, 연결 행 0 확인). 시퀀스 소비: tomo `market_bid_code_seq` 는 code 를 직접 넣어 안 씀, ops_outbox id 등 bigserial 몇 개 건너뜀.

### 13.4 켜기·끄기 절차서

켜기(순서 지킴, 한 단계마다 확인):

1. 에어쉽 어드민 「경매 설정」 메루카리 입찰 켜짐, 워커 생존 신호 5분 안(`/admin/sites/tomo/market-bids` 맨 위 줄).
2. 에어쉽 `site_bid_bridge.enabled=true`(SQL: `update site_bid_bridge set enabled = true, updated_at = now() where site = 'tomo';`). 그 순간부터 다음 분에 tomo authorized·airship 건을 가져온다(지금 0건).
3. 1~2분 기다린다. tomo 어드민 `/admin/market-bids` 워커 상태 「정상」, `market_bid_worker_health.ok=true`.
4. tomo 실행자 = 워커 입찰인지 본다(이미 airship).
5. tomo 어드민 설정에서 접수 켜기. 워커가 비정상이면 `mb: worker down` 으로 거절된다.
6. 패널 문구가 「마감 직전에 입찰해요」로 보이는지 본다(lang= 쓰지 않는다).

끄기(사고·점검):

1. tomo 접수 끄기(새 신청 중단). 진행 중 건은 그대로 간다.
2. 필요하면 tomo 실행자 = 수동(새 신청부터 수동, 워커 건강과 접수가 분리).
3. 에어쉽 `site_bid_bridge.enabled=false`(새 가져오기 중단. 진행 중 행의 결과 전달·대조는 계속, 건강 신호도 계속 — 꺼진 동안 tomo 는 비정상으로 본다).
4. 진행 중 건은 건별로 에어쉽 마켓 입찰 화면 「수동 전환」. 입찰이 들어간 건은 워커가 끝까지 맡는다(못 닫음).
5. 크론(`site_bids_bridge`)은 지우지 않는다. 지우면 5분 뒤 접수 자동 중단·결과 전달 멈춤.

되돌리기(코드·DB): 진행 연결 행 0 확인 → 에어쉽 `20261128120000_site_bids_stage.down.sql` → tomo 0056 아래 주석 순서.

### 13.5 실입찰 시험 S 준비물·관찰표(Ren 승인 뒤)

준비물:

| 항목 | 값 |
|---|---|
| 선행 | 15번 시험 1(실카드 승인 → 취소)이 3D Secure 에서 멈춰 있음 → 먼저 통과해야 한다. 시험 고객 계정·카드 |
| 상품 조건 | 메루카리 경매, 送料込み, 마감 10분~96시간 안(실제로는 3시간~96시간: tomo 접수 마감 180분 전, 에어쉽 upsert 는 10분 안 거절), **입찰이 이미 1건 이상 있는 상품**(0건이면 신청 직후 바로 입찰 — S 첫 회는 마감 직전 입찰을 보기 위해 피한다), 현재가 2,000엔 안팎 |
| 상한가 | 최소 금액(현재가 + 100엔). 에어쉽 cap 30,000엔 이하 |
| 예상 금액 | 낙찰되면 상품 약 2,100엔 + 국제배송·통관 예상 → 패널 「최대 결제액」(원화). 메루카리 결제는 우리 계정으로 약 2,100엔 |
| 낙찰 시 | 운영자 1명이 마감 뒤 24시간 안에 ① 메루카리 낙찰자 표기 확인 ② tomo 「낙찰 처리」(매입) ③ 입찰한 그 계정으로 메루카리 구매 ④ 대행 주문 구매완료. 재알림 bid.to_buy_due 가 2·12·20시간에 온다 |
| 유찰 시 | 다리 작업이 lost 전달 → tomo 승인 해제(청구 없음) → 고객 알림 mb_lost |

관찰표(누가 보나: 메인 세션):

| 시점 | 볼 것 | 기대 |
|---|---|---|
| 신청 직후 1분 | tomo 신청 authorized·executor airship → armed_at·executor_ref | 에어쉽 행 생성 → `bidding` → `requested`(armed 뒤). 행 user_id = 시스템 회원, deposit 0 |
| 신청 직후 | 고객 상세 화면 | 접수 전 취소 버튼, 접수 뒤 「입찰 준비가 끝났어요」 |
| 마감 2분 전 | `auction_bid_fires` 발사·증거 사진, 워커 상태 | ok=true 발사, 행 placed |
| +1분 | tomo placed·last_bid_jpy = 발사 금액 | 고객 알림 mb_placed |
| 마감 뒤 | 에어쉽 won/lost, tomo 보류 worker_won 또는 lost(승인 해제) | 낙찰이면 mb_won_check, 카드 매입 없음 |
| 낙찰 확인 | 운영자 메루카리 화면 확인 → 낙찰 처리 | 매입액 ≤ 승인액, T 번호, mb_won |
| 계속 | 에어쉽 `orders`·`voucher_ledger`·고객 알림 증가 0, auction_bids 고객 행 불변 | 0 |

### 13.6 확인 못 한 것

- 화면 눈 확인(visual): tomo 어드민 수동 전환 버튼·고객 패널·상세 문구, 에어쉽 마켓 입찰 상세 버튼. 빌드·타입·단위 테스트까지만.
- 에어쉽 통로의 수동 전환 실제 호출(진행 중 워커 건 0이라 운영에서 누를 대상 없음). 순서는 코드(connected-ops)·DB 리허설(A4·site_bid_cancel)로만 확인.
- 고객 취소 → 다음 분 대조로 bidding 행이 닫히는 것의 운영 실측(스위치 꺼짐이라 행이 없음). 단위 검사 13 으로만.
- 워커가 `bidding` 상태 연결 행을 「바쁨」으로 보는 영향: 자체 업데이트·수취연락이 그 행 마감 30분 안이면 쉰다(입찰 영향 없음, bidding 은 길어야 1~2분).
