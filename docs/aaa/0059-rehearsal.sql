-- 0059 리허설(tomo 운영 DB, 맨 앞 begin; → 0059 본문(begin/commit 뺌) → 이 DO 블록 → 끝에서 예외로 전부 롤백).
-- 성공 = "TESTRESULT PASS …", 실패 = "TESTRESULT FAIL …". 시험 상품 제목은 [r59] 로 시작. alice(KR)·bob(JP) = 시험 계정, real = 실제 회원(롤백되는 거래에만 씀).
-- @@MD5@@ = 적용 전 ops_emit 외 public 함수 묶음 md5(아래 md5 식으로 미리 잰 값).
-- @@MIGRATION@@
DO $t$
declare
  kr uuid := 'b8804421-2ee1-4044-aa6d-a5340e3217f8';
  jp uuid := '27d41d4e-ad07-4055-8551-a690822f1227';
  real uuid := '53515a6d-7f2c-4640-8b84-175d3b824fac';
  r text := ''; bad text := ''; n int; h text; q_tx record; q_au record;
  l1 uuid; l2 uuid; t1 uuid; t2 uuid; a1 uuid; s1 uuid; s2 uuid; rp uuid;
begin
  select last_value, is_called into q_tx from tx_code_seq;
  select last_value, is_called into q_au from auction_code_seq;
  -- T0 시험 계정 3개 시드, ops_emit 외 함수 불변
  select count(*) into n from test_accounts;
  if n = 3 then r := r || 'T0 '; else bad := bad || 'T0(' || n || ') '; end if;
  select md5(string_agg(ns.nspname || '.' || p.proname || md5(pg_get_functiondef(p.oid)), '' order by ns.nspname, p.proname, p.oid)) into h
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public' and p.prokind in ('f', 'p') and p.proname <> 'ops_emit';
  if h = '@@MD5@@' then r := r || 'T0md5 '; else bad := bad || 'T0md5(' || h || ') '; end if;

  insert into listings (seller_id, title, description, source_language, price, currency, category, trade_method, country, region, status)
    values (kr, '[r59] 시험끼리', 'x', 'ko', 10000, 'KRW', 'etc', 'direct', 'KR', 'x', 'reserved') returning id into l1;
  insert into listings (seller_id, title, description, source_language, price, currency, category, trade_method, country, region, status)
    values (kr, '[r59] 실회원 구매', 'x', 'ko', 10000, 'KRW', 'etc', 'direct', 'KR', 'x', 'reserved') returning id into l2;
  insert into transactions (listing_id, buyer_id, seller_id, status, is_cross_border, item_price, currency)
    values (l1, jp, kr, 'paid', false, 10000, 'KRW') returning id into t1;
  insert into transactions (listing_id, buyer_id, seller_id, status, is_cross_border, item_price, currency)
    values (l2, real, kr, 'paid', false, 10000, 'KRW') returning id into t2;

  -- T1 시험 계정끼리 분쟁 → outbox 남고 바로 포기, 보낼 대상 아님
  update transactions set status = 'disputed' where id in (t1, t2);
  select count(*) into n from ops_outbox where target_id = t1::text and type = 'dispute.opened'
    and dead_at is not null and last_error = 'test account' and sent_at is null;
  if n = 1 and (select count(*) from ops_outbox where target_id = t1::text and dead_at is null) = 0
    then r := r || 'T1 '; else bad := bad || 'T1(' || n || ') '; end if;
  -- T2 시험 판매자 + 실제 회원 구매자 → 정상 대기
  select count(*) into n from ops_outbox where target_id = t2::text and type = 'dispute.opened' and dead_at is null and last_error is null and sent_at is null;
  if n = 1 then r := r || 'T2 '; else bad := bad || 'T2(' || n || ') '; end if;
  -- T3 보낼 건 가져오기(claim)에 T1 은 없고 T2 는 있다
  perform count(*) from ops_outbox_claim(200);
  if (select count(*) from ops_outbox where target_id = t1::text and next_at > now()) = 0
     and (select count(*) from ops_outbox where target_id = t2::text and next_at > now()) = 1
    then r := r || 'T3 '; else bad := bad || 'T3 '; end if;

  -- T4 문의: alice → 포기, 실제 회원 → 정상
  insert into support_tickets (user_id, category, body) values (kr, 'before', '[r59]') returning id into s1;
  insert into support_tickets (user_id, category, body) values (real, 'before', '[r59]') returning id into s2;
  if (select dead_at is not null from ops_outbox where dedupe_key = 'ticket.opened:' || s1)
     and (select dead_at is null and last_error is null from ops_outbox where dedupe_key = 'ticket.opened:' || s2)
    then r := r || 'T4 '; else bad := bad || 'T4 '; end if;
  -- T5 신고: 작성자 bob → 포기
  insert into reports (reporter_id, target_type, target_id, reason) values (jp, 'listing', l1, 'other') returning id into rp;
  if (select dead_at is not null from ops_outbox where dedupe_key = 'report.opened:' || rp) then r := r || 'T5 '; else bad := bad || 'T5 '; end if;

  -- T6 경매: 판매자 alice·입찰자 bob → 포기 / 실제 회원 입찰 추가 → 정상
  insert into auctions (listing_id, seller_id, currency, start_price, current_price, duration_days, ends_at, original_ends_at)
    values (l1, kr, 'KRW', 1000, 1000, 3, now() + interval '3 days', now() + interval '3 days') returning id into a1;
  insert into auction_max_bids (auction_id, bidder_id, max_amount) values (a1, jp, 2000);
  perform ops_emit('auction.cancelled', 'r59:a1', null, null, null, '/admin/auctions', 'auction', a1::text);
  insert into auction_max_bids (auction_id, bidder_id, max_amount) values (a1, real, 3000);
  perform ops_emit('auction.cancelled', 'r59:a2', null, null, null, '/admin/auctions', 'auction', a1::text);
  if (select dead_at is not null from ops_outbox where dedupe_key = 'r59:a1') and (select dead_at is null from ops_outbox where dedupe_key = 'r59:a2')
    then r := r || 'T6 '; else bad := bad || 'T6 '; end if;

  -- T7 시스템 이벤트·입찰 대행·대상 없음·잘못된 id → 늘 보냄
  perform ops_emit('cron.failed', 'r59:s1', 'x', null, null, '/admin', 'cron_run', '1');
  perform ops_emit('errors.spike', 'r59:s2', null, 5, null, '/admin/errors', 'error_events', null);
  perform ops_emit('bid.worker_down', 'r59:s3', null, null, null, '/admin/market-bids', 'market_bid_settings', 'settings');
  perform ops_emit('bid.requested', 'r59:s4', 'MB', 1, 'JPY', '/admin/market-bids', 'market_bid', '0769702e-aaee-417f-8920-971f680b3ff4');
  perform ops_emit('dispute.opened', 'r59:s5', null, null, null, '/admin', 'transaction', gen_random_uuid()::text);
  perform ops_emit('dispute.opened', 'r59:s6', null, null, null, '/admin', 'transaction', 'not-a-uuid');
  select count(*) into n from ops_outbox where dedupe_key like 'r59:s%' and dead_at is null and last_error is null;
  if n = 6 then r := r || 'T7 '; else bad := bad || 'T7(' || n || ') '; end if;
  -- T8 같은 dedupe 는 한 줄(기존 동작)
  perform ops_emit('ticket.opened', 'ticket.opened:' || s1, null, null, null, '/admin/support', 'support_ticket', s1::text);
  select count(*) into n from ops_outbox where dedupe_key = 'ticket.opened:' || s1;
  if n = 1 then r := r || 'T8 '; else bad := bad || 'T8(' || n || ') '; end if;
  -- T9 시험 계정 목록은 운영자만: bob 세션은 0줄
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', jp)::text, true);
  perform set_config('role', 'authenticated', true);
  select count(*) into n from test_accounts;
  perform set_config('role', 'postgres', true);
  if n = 0 then r := r || 'T9 '; else bad := bad || 'T9(' || n || ') '; end if;

  perform setval('tx_code_seq', q_tx.last_value, q_tx.is_called);
  perform setval('auction_code_seq', q_au.last_value, q_au.is_called);
  if bad = '' then raise exception 'TESTRESULT PASS %', r;
  else raise exception 'TESTRESULT FAIL bad=% ok=%', bad, r; end if;
end $t$;
