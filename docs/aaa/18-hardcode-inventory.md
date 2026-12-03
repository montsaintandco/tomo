# 18. 에어쉽 고정값 목록 — 솔루션 3단계 준비

조사 2026-11-28, 기준 에어쉽 `origin/migrate-vercel` `362aa026`. 읽기 전용 조사 결과를 메인 세션이 옮겨 적었다. 실제 DB 값(sites·payment_settings·ops_settings·integration_secrets·pg_cron·Vault)은 SQL 파일만 보고 확인하지 못했다. 배경: 13번 로드맵 3단계.

## 범주별 건수

| 범주 | 건수 | 난이도 | 설정화 현황 |
|---|---|---|---|
| 법정·회사 표기 | 22 | 하(칸) / 중(본문) | `sites.config.company` 는 있으나 `BIZ` 가 안 읽음 |
| 돈 규칙 | 27 + 쌍 13 | 하~중 | 대부분 코드·SQL 에 박힘 |
| 계좌·결제 | 9 | 하 | `payment_settings` 있음. Stripe 표시명은 코드 |
| 물류 | 14 | 하~중 | `ops_settings` 있음. 기본값이 S&T 정보 |
| 알림·발신 | 10 | 하 | `integration_secrets` 있음. VAPID 기본값·발신 env 남음 |
| 브랜드·콘텐츠 | 28 + 대량 | 중~상 | `sites` 테마·copyKo 있음. 블로그·FAQ·locale json 미설정 |
| 운영 가정 | 30 | 중~상 | env 약 150종, pg_cron 25개 이상 |

## 우선 제거 목록 TOP 30

1차(하, 이번 작업 대상) = 1~4, 7~9, 11~13, 15, 16, 18, 22, 23, 30.

| # | 항목 | 위치 | 난이도 |
|---|---|---|---|
| 1 | Stripe 결제창 「AirShip」·아이콘·문구 | `src/lib/stripe-brand.ts:6,15,23,30-31` | 하 |
| 2 | 법정 표기(상호·대표·사업자번호·통신판매번호·주소·전화·개인정보책임자) | `src/components/LegalPage.tsx:15-24`, `brand.ts:58-64` MONGSANG 과 중복 | 하 |
| 3 | Stripe 키 env 폴백(DB 행 없으면 env 키 = Ren 계정으로 결제) | `src/lib/integration-secrets.server.ts:11-17` | 하 |
| 4 | 미등록 도메인·DB 장애 시 에어쉽 기본 브랜드 | `brand.ts` `CODE_ROWS`, `siteForHost` `DEFAULT_SITE` | 하 |
| 5 | DB 트리거가 `airship.click` 호출 | `20260927010200`, `20261001230000`, `20261002090000`, `20261010190000`, `20261024180000` | 중 |
| 6 | 크론·외부 스케줄러가 `airship.click`/`vercel.app` 호출 | `20261116150000`, `docs/setup-*-cron.sql`, `.github/workflows/negotiation-track.yml:17` | 중 |
| 7 | 운영 기본값 = S&T Co.(발송자·센터 주소·`agencySite`) | `src/lib/ops-settings.ts:31-53`, 시드 `20260919250000:34-40` | 하 |
| 8 | Turnstile 도메인 허용목록 | `src/lib/human-pass.ts:85` | 하 |
| 9 | 관리자·거래처 계정 시드(mellowdazzle, pjw8203, JW UUID, VAPID 기본 메일) | `20261127160000:104`, `20261002090000:113-120`, `alimtalk-events.ts:55`, `web-push.server.ts:7` | 하 |
| 10 | AI 상담원·프롬프트(에어리, 몽상앤코) | `support-ai.server.ts:26-27,175`, `cs-draft.ts:123`, `cs-triage.ts:45`, `customs-notice.ts:108`, `decision-advice.ts:17,98`, `seller-msg.ts:101` | 중 |
| 11 | 메일 발신 `RESEND_FROM` | `src/lib/email.server.ts:2` | 하 |
| 12 | 메일 푸터 BIZ 3종 | `campaign-mail.ts:30-32`, `onboarding-mail.ts:129-131`, `unpaid-mail.ts:159-161` | 하 |
| 13 | org schema | `org-schema.ts:14,16,31,50,56,66,72,79` | 하 |
| 14 | llms.txt(센터 주소·회사·메일) | `src/lib/llms-txt.ts:61,74` | 하~중 |
| 15 | 루트 메타(SEO 키워드·author·RSS 이름) | `__root.tsx:144,146,180` | 하 |
| 16 | SNS·카카오 채널 | `official-social.ts`, `KakaoChannelButton.tsx:5` | 하 |
| 17 | 약관·환불·개인정보 본문 | `terms.tsx`, `refund.tsx`, `privacy.tsx` | 상 |
| 18 | 일본어 법정표기 주소 | `src/content/ja/tokushoho.ts:29` | 하 |
| 19 | 블로그·FAQ·JA 콘텐츠 | `src/content/blog/*.md` 약 50편, `faq-ko.ts`, `ja/korea-topics.ts`, `blog-const.ts:3` | 상 |
| 20 | locale json 브랜드 문구 | `ko/en/ja.json` 각 약 150줄 | 중 |
| 21 | 단축링크·국가 조건 | `vercel.json` `/s/*` 약 150개 | 중 |
| 22 | 정적 파일(소유 인증, 파비콘, og, 아바타) | `public/` | 하 |
| 23 | 결제·테마 색 | `stripe-brand.ts:8`, `src/styles.css` | 하 |
| 24 | 이름 치환 규칙 | `src/lib/mall-copy.ts:6-19` | 중 |
| 25 | 3PL·내부 거래처 로직 | `alimtalk-events.ts:55,160-172`, `connected/money.ts:16` | 중 |
| 26 | 입금자 매칭 기준 | `bank-sms.ts:25`, `AdminSettings.tsx:158` | 중 |
| 27 | Stripe 구독 lookup key `_2900` ↔ 정가 3900 불일치(돈 확인 필요) | `membership-billing.ts:3`, `negotiation.ts:4`, `20261019180000` | 하(확인) |
| 28 | 워커 계정·PC 의존 | `worker/src/config.ts:37,43,74`, `cn-env.ts:6-10` | 상 |
| 29 | 앱 env | `APP_SUPPORT_URL` 등 | 중 |
| 30 | 텔레그램 테스트 문구 | `api/admin/integrations.ts:116` | 하 |

## TS ↔ SQL 이중 정의 쌍

웰컴 3000, 멤버 회비 3900, 연장창 14일, 계좌 회비 보류 7일, 보증금 10%, 엔 스프레드 6%, 바우처 보너스 3%, 고정 수수료 ¥485, 박스 가산 ¥299·무료보관 30일, 로토스 발송자, aging 기준, JP 항공 구간표, 관세율 9행. (위치는 조사 원문 — 1차에서는 건드리지 않는다. 2차에서 한쪽을 정본으로 정한다.)

## 이미 설정으로 빠진 것

`sites`(이름·도메인·프리셋·메일·테마·copyKo·인증·ogImage·아바타·홈 피드), `payment_settings`, `ops_settings`, `integration_secrets`, `shipping_rate_settings`·`hs_duty_rates`, `connected_sites`.

## 확인 못 한 것

실제 DB 값, Stripe 상품·lookup key 가격, Auth 리다이렉트 허용목록, storage 버킷 정책, 알림톡 템플릿 본문, `order-shipping.ts`·`mercari-constants.ts`·`jp-sea-brackets.ts`·`kr-carryto-brackets.ts`·`unipass.server.ts`·`staff.tsx`·`apps/mobile`·`supabase/functions`, 블로그·FAQ 본문. 문서 불일치: `docs/sites.md` 는 Vercel 기준이나 운영은 Coolify.

## 1차 결과 (2026-12-02, 에어쉽 `a3825877`)

원칙: 설정 기본값 = 지금 값. 에어쉽·요루는 설정을 하나도 넣지 않았다(DB 무변경). 상세 절차는 에어쉽 `docs/new-site-deploy.md`.

| # | 항목 | 결과 | 내용 |
|---|---|---|---|
| 1·23 | Stripe 결제창 이름·아이콘·안내문·버튼 색 | 적용 | `sites.config.stripe` → `stripeBranding()`. 기본 = 「AirShip」·지금 아이콘·문구·#16302c. 멱등 키 지문도 바이트 동일. 요루 결제창은 그대로 「AirShip」 |
| 2·12·13·18 | 법정 표기·메일 푸터 3종·org schema·일본어 特商法 | 적용 | `sites.config.company`(+선택 `phone`·`privacyOfficer`·`ja.*`) → `company()`·`BIZ` getter. 다른 회사 사이트에는 몽상앤코 전화·일본어 주소가 새지 않는다. 요루 `/ja/tokushoho` 메일 칸은 1차 전처럼 에어쉽 메일 유지 |
| 3 | 결제 키 env 폴백 | 코드만(기본 불변) | env `ALLOW_ENV_SECRET_FALLBACK=0` 일 때만 폴백 끔. 운영 stripe 행은 주요 키가 DB 에 있으나 `manual_capture_users`·알림톡 `template_default` 칸이 없어 env 사용 가능성 → 운영은 스위치 미설정(지금 동작) |
| 4 | 미등록 도메인 기본 사이트 | 적용 | env `DEFAULT_SITE_KEY`, 없거나 모르는 키면 에어쉽. DB 장애 시 새 사이트 행이 코드에 없어 에어쉽으로 떨어지는 것은 남음 |
| 7 | S&T 발송자·센터 주소 | 문서만 | `loadOps` 가 이미 「DB 칸 > 코드 기본」. 새 DB 는 시드 뒤 `ops_settings` 덮어쓰기(절차 문서) |
| 8 | Turnstile 허용 도메인 | 적용 | sites 도메인(www 제거, 하위 포함)+localhost. 판정 검사 통과. `airship-mint-delivery.vercel.app` 도 목록에 들어가지만 Cloudflare 사이트 키 허용 호스트가 따로 막는다 |
| 9 | 계정 시드·VAPID | 일부 적용 | VAPID 기본 = env `VAPID_SUBJECT` 없으면 지금 값. mellowdazzle·pjw8203·JW UUID 시드는 적용된 마이그레이션이라 문서만 |
| 11 | `RESEND_FROM` | 해당 없음 | 원래 env 전용(코드 기본값 없음) |
| 15 | 루트 메타 author·RSS·키워드 | 적용 | 사이트 이름에서. 본사이트 키워드는 `copyKo["seo.root.keywords"]`, 없으면 지금 문구 |
| 16 | SNS·카카오 채널 | 적용 | `sites.config.social` → 푸터·/ja/korea·JA 안내·org sameAs·메일 카카오 링크. llms.txt 는 2차(14) |
| 22 | 정적 파일 | 문서만 | 교체 대상 목록 |
| 30 | 텔레그램 시험 문구 | 적용 | 「[테스트] <사이트 영문 이름> …」, 에어쉽 = 지금 문구 |

후속(2026-12-02, Ren 2026-11-28 「요루 표기 ㄱ」): 요루 행 `config.stripe` = 결제창 「YORU」·버튼 #141a3a·안내문 문의 contact@yoru.help(아이콘은 요루 전용 정사각 이미지가 없어 에어쉽 것), 요루 `/ja/tokushoho` 메일 = contact@yoru.help. 회사 칸·에어쉽 출력 불변. 에어쉽 커밋 12468a14·마이그레이션 20261202110000.
27 결과(2026-12-03, Ren 2026-11-28 「멤버십 가격 정리」): Stripe 운영 lookup key `_2900` = ¥3,900 월간 `…2Z6D96`(12/02 결제창 때 `membershipPrice()`가 새 상품 `prod_VjookN7i2XnTYm`째 만듦), 옛 상품 `prod_VJcjqTmZClnfBS`·¥2,900 `…h053e` 보관 → 활성 멤버십 상품 1개, 구독 0. 키 이름 `2900` 은 코드 상수라 그대로(바꾸려면 코드 변경). 되돌리는 법은 에어쉽 `docs/new-site-deploy.md` 3절.

증명: 변경 전(origin `7e669533`)·후 빌드를 로컬에서 함께 띄워 에어쉽·요루 호스트 22경로씩(약관·개인정보·환불·特商法·회사 소개·고객센터·llms.txt·rss·sitemap·robots·홈 3언어 등) HTML 을 받아 해시·시각 정규화 후 대조 → 44건 차이 0(홈 3종·/korea 계열은 매번 바뀌는 상품 피드를 빼고 head·푸터·JSON-LD·`__SITE__` 대조). 메일 3종 렌더 2사이트 동일. Stripe 파라미터·태그는 `stripe-payment.check` 로 동일 확인.

2차 후보: llms.txt(14)·`unpaid-mail` `SITE`·수신거부 주소의 airship.click, DB 트리거·크론의 airship.click(5·6), AI 상담원(10), 3PL·JW 로직(25), 이름 치환(24), 약관 본문(17), DB 장애 시 새 사이트 기본행, TS↔SQL 이중 정의 돈 규칙 정본화, Stripe lookup key 확인(27).
