-- 0068 위탁 판매 중단 (2026-12-07, Ren 「왜 우리 센터로 미리 보내, 그냥 팔리면 그때」)
-- 판매자는 물건을 갖고 있다가 팔리면 결제 확인 뒤 센터로 보낸다(0057 직거래 흐름). 미리 센터로 보내는 위탁 판매는 받지 않는다.
-- 1) 새 위탁 신청을 DB에서 막는다(화면·API 를 거치지 않은 직접 insert 도). 2) 위탁 알림(0065 → 에어쉽 결정 대기함 카드)을 끈다.
-- 표·함수·어드민 화면 데이터는 남긴다(지우지 않음).
set local lock_timeout = '5s';

revoke insert on public.consign_requests from authenticated;
alter table public.consign_requests disable trigger consign_requests_ops_event;

-- ── 되돌리기 ──
-- grant insert (contact, item_desc, qty, expected_price, currency, ship_date) on public.consign_requests to authenticated;
-- alter table public.consign_requests enable trigger consign_requests_ops_event;