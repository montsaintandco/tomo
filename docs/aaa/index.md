# tomo AAA 업데이트 위키 (2026-11-26 시작, 세션 FhEt358C4xc4mOcC)

Ren 지시(2026-11-26): 「키라팝·에어쉽 참조해서 트리플A급으로 모든 역량을 다해 업데이트」.

| 문서 | 내용 |
|---|---|
| [01-tomo-inventory.md](01-tomo-inventory.md) | tomo 현황·품질 격차 TOP 15 |
| [02-airship-reference.md](02-airship-reference.md) | 에어쉽에서 가져올 것 |
| [03-kirapop-reference.md](03-kirapop-reference.md) | 키라팝에서 가져올 것 |
| [04-ux-audit.md](04-ux-audit.md) | 화면 검수·경쟁사 비교 TOP 12 (캡처 shots/) |
| 05-roadmap.md | 설계(트랙·순서·파일 소유) — deep 작성 예정 |

## 결정 기록
- 2026-11-26: JSON-LD XSS 즉시 수정(tomo@1478408).
- 2026-11-26: Ren 결정 기본값 적용(로드맵 9절) — 직거래 국제배송비는 서버 계산(lib/fees.ts directShippingFee, tomo@4854ec8), 표시 통화는 거주국 기준. 운영 실결제 1회 시험은 Ren 확인 대기.
- 2026-11-26: 1차 웨이브 T0~T5 병합·배포(tomo@e27ae7c..4854ec8), DB 0032~0036 적용(한 트랜잭션 되돌림 시험 → 적용), DB 테스트 5파일 33개 통과, 운영 /api/health version 4854ec8·스모크 success.
- 2026-11-26 사고: 1차 worktree 정리 때 `cmd /c rmdir <junction>` 뒤 `git worktree remove --force` 가 메인 `node_modules` 내용을 지웠다(junction 해제 실패로 추정). `npm install` 로 복구, 단위 테스트 155개 재통과. 다음부터: junction 은 `[IO.Directory]::Delete(path,$false)` 로 지우고 `Test-Path` 로 사라진 것을 확인한 뒤 worktree 를 지운다.
- 2026-11-26: 2차 준비 lib/seo langAlternates(tomo@c501cd8). 2차 웨이브 T6~T11 시작.- 2026-11-26 사고 원인 확정(2회째 재발 후): worktree 에서 `next build --webpack` 을 돌리면 `.next/standalone/node_modules` 가 메인 `C:\dev\tomo\node_modules` 를 가리키는 junction 으로 생긴다. `git worktree remove --force` 가 이 중첩 junction 을 따라가 메인 패키지를 지웠다. 정리 절차: `Get-ChildItem <wt> -Recurse -Force -Attributes ReparsePoint` 로 모든 링크를 찾아 `[IO.Directory]::Delete(path,$false)` 로 끊고, 남은 링크 0개를 확인한 뒤 worktree 를 지운다(2026-11-26 T7~T11 정리에 적용, 메인 무사). 두 번 모두 `npm install` 로 복구.
- 2026-11-26: 2차 웨이브 T6~T11 병합·배포(tomo@fa5bdf9..b60b3b1, 연결 커밋 4760dbe), DB 0037 적용, DB 테스트 29개 통과, 단위 테스트 218개, 운영 version 4760dbe·스모크 success. CI db-tests 첫 실행 실패(허용) → 수정 진행.
- 2026-11-26: QA 07(04 TOP12: 고침 4·일부 8·안 고침 0) → 일본어 화면 수정(tomo@9d35791: ₩ 표기·카드 번역 제목 규칙·상세 라벨). db-tests 분리·초록(099823e). 운영 ja 홈 「원」 0개 확인.

- 2026-11-27 사고(거래 화면 약 5시간 장애, 11:44~16:5x KST): 0041 이 `listings.held_tx_id → transactions` FK 를 더해 transactions↔listings 관계가 2개가 됐다. PostgREST 가 코드의 `listings(...)` 임베드를 고르지 못해 PGRST201(모호)로 실패 → 거래 상세·결제 복귀(`?pay=ok`) 404, /admin/transactions 빈 목록, 마이페이지 구매·판매 내역 빈 화면. 실결제 시험(TX000073)에서 발견. 조치: 메인 세션이 운영에서 FK 제약 drop + `notify pgrst`(칸은 남김) → 0051 로 기록. 재발 방지: 거래 임베드에 관계 이름(`listings!transactions_listing_id_fkey`) 명시, `tests/postgrest-embeds.db.test.ts`(FK 2개 이상인 표 쌍을 DB 에서 뽑아 코드의 관계 이름 없는 임베드를 실패 처리 + 코드 임베드 select 실제 호출), `/api/health` 의 `embeds` + 스모크 검사. 기존 점검이 못 잡은 이유: db-tests 는 표를 직접 읽기만 하고 임베드를 쓰지 않았고(게다가 배포 게이트가 아님), 스모크는 로그인 없는 공개 화면만 봤다.
- 2026-12-03~04 사고·조치(마켓 상세): 12/03 운영 서버 IP 가 야후 플리마 상품 HTML 에 429 차단(검색 API 는 정상) → 상세가 조용히 404 로 보였다(ec21d04·2eb5d5e·7451dd5·115f2a1: 「없음/일시 오류」 구분·error_events 기록·크롤러는 캐시만·429 면 10분 쉼). 같은 날 메루카리 Shops 번호(목록엔 나가는데 일반 상세 API 가 400)도 발견. 12/04: Shops 상세 이식(옵션 상품은 구경만), 야후옥션 검색 파서 수정(Next 화면 전환, 숨김 소스), 목록↔상세 번호 정합(DETAIL_ID·visibleItems·왕복 테스트), 마켓 파서 건강 점검(6시간, cron_runs market_health, 실패 시 cron.failed 알림 6시간 1회, /admin/errors·ops health). 정본: HANDOFF.md 「2026-12-04 마켓 파서 건강 점검」.
- 2026-12-04 사고(서버 오류 급증, 05:48~06:10 UTC): IONOS 호스팅 IP 가 브라우저 UA 로 상세 70여 건을 2분에 훑어 야후 플리마가 공용 서버 IP 에 429(에어쉽 /item 플리마도 06:10 에 429). GoogleOther(시간당 약 700건)는 봇 판별을 빠져 상세마다 메루카리를 불렀다. 메루카리 403 은 삭제 상품(InvisibleItemException)이었다. 7db7510(분당 상한·봇 판별 확대·403 삭제 분류·차단 대기 기록 안 함·CSP)·Cloudflare 확인 화면에 IONOS·205.169.39.0/24 추가. 상세: HANDOFF 2026-12-04 서버 오류 급증 절.
