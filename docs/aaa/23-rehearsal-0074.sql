-- 0074 리허설(운영 DB, 마지막 raise 로 전부 롤백)
do $t$
declare s uuid := gen_random_uuid(); b uuid := gen_random_uuid(); adm uuid := gen_random_uuid(); s2 uuid := gen_random_uuid();
  l1 uuid; l2 uuid; t1 uuid; t2 uuid; v transactions; v_p payouts; n int; msg text := ''; ok boolean := true; x timestamptz;
  claims text;
begin
  insert into auth.users (id, email) select u, 'rehearsal-'||u||'@invalid.test' from unnest(array[s, b, adm, s2]) u;
  insert into profiles (id, nickname, region, language, country, is_admin) values
    (s, 'rs', 'seoul', 'ko', 'KR', false), (b, 'rb', 'tokyo', 'ja', 'JP', false), (adm, 'ra', 'seoul', 'ko', 'KR', true), (s2, 'rs2', 'seoul', 'ko', 'KR', false);

  -- B1 영업일(주말·공휴일 건너뜀, 그날 끝 = 다음 날 00:00 KST)
  x := add_business_days('2026-12-11 12:00+09', 3);
  if x is distinct from '2026-12-17 00:00+09'::timestamptz then ok := false; msg := msg || ' B1aFAIL:' || x; else msg := msg || ' B1a'; end if;
  x := add_business_days('2026-12-23 10:00+09', 3);
  if x is distinct from '2026-12-30 00:00+09'::timestamptz then ok := false; msg := msg || ' B1bFAIL:' || x; else msg := msg || ' B1b'; end if;
  x := add_business_days('2027-02-05 10:00+09', 1);
  if x is distinct from '2027-02-11 00:00+09'::timestamptz then ok := false; msg := msg || ' B1cFAIL:' || x; else msg := msg || ' B1c'; end if;

  -- B6 해외 판매 켤 때 출금 계좌 필수(서버 insert 는 통과 → 시험은 판매자 세션으로)
  perform set_config('request.jwt.claims', json_build_object('sub', s2, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    insert into listings (seller_id, trade_method, country, source_language, price, currency, category, region, title, description, cross_border_enabled, ship_weight_kg)
      values (s2, 'shipping', 'KR', 'ko', 10000, 'KRW', 'etc', 'seoul', 'rx', 'r', true, 1);
    ok := false; msg := msg || ' B6FAIL(no error)';
  exception when others then
    if sqlerrm = 'payout account required' then msg := msg || ' B6'; else ok := false; msg := msg || ' B6FAIL:' || sqlerrm; end if;
  end;
  insert into listings (seller_id, trade_method, country, source_language, price, currency, category, region, title, description, cross_border_enabled)
    values (s2, 'shipping', 'KR', 'ko', 10000, 'KRW', 'etc', 'seoul', 'domestic only', 'r', false);   -- 국내만은 계좌 없어도 된다
  msg := msg || ' B6b';
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- 판매·거래(서버 insert)
  insert into listings (seller_id, trade_method, country, source_language, price, currency, category, region, title, description, cross_border_enabled, ship_weight_kg, status)
    values (s, 'shipping', 'KR', 'ko', 10000, 'KRW', 'etc', 'seoul', 'r1', 'r', true, 1, 'reserved') returning id into l1;
  insert into listings (seller_id, trade_method, country, source_language, price, currency, category, region, title, description, cross_border_enabled, status)
    values (s, 'shipping', 'KR', 'ko', 10000, 'KRW', 'etc', 'seoul', 'r2', 'r', false, 'reserved') returning id into l2;
  insert into transactions (listing_id, buyer_id, seller_id, status, is_cross_border, center, item_price, intl_shipping_fee, platform_fee, currency, stripe_payment_intent_id)
    values (l1, b, s, 'pending_payment', true, 'SEOUL', 10000, 5000, 0, 'KRW', 'pi_rehearsal_1') returning id into t1;
  insert into transactions (listing_id, buyer_id, seller_id, status, is_cross_border, item_price, platform_fee, currency, stripe_payment_intent_id)
    values (l2, b, s, 'pending_payment', false, 10000, 0, 'KRW', 'pi_rehearsal_2') returning id into t2;
  update transactions set status = 'paid' where id in (t1, t2);
  update transactions set status = 'shipped_to_center', domestic_tracking = '612345678901' where id = t1;
  update transactions set status = 'center_received' where id = t1;
  update transactions set status = 'shipped_international' where id = t1;
  update transactions set status = 'shipped' where id = t2;

  -- B2 운영자 도착 입력: 판매자는 못 하고, 운영자는 시각 지정해 delivered + 구매자 알림
  claims := json_build_object('sub', s, 'role', 'authenticated')::text;
  perform set_config('request.jwt.claims', claims, true);
  begin perform admin_mark_delivered(t1, null); ok := false; msg := msg || ' B2aFAIL';
  exception when others then if sqlerrm = 'admin only' then msg := msg || ' B2a'; else ok := false; msg := msg || ' B2aFAIL:' || sqlerrm; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  begin perform admin_mark_delivered(t1, now() + interval '1 day'); ok := false; msg := msg || ' B2bFAIL';
  exception when others then if sqlerrm = 'invalid arrival time' then msg := msg || ' B2b'; else ok := false; msg := msg || ' B2bFAIL:' || sqlerrm; end if; end;
  update transactions set shipped_at = now() - interval '6 days' where id = t1;
  perform admin_mark_delivered(t1, now() - interval '4 days');
  perform set_config('request.jwt.claims', '', true);
  select * into v from transactions where id = t1;
  if v.status = 'delivered' and v.delivered_at between now() - interval '4 days 1 minute' and now() - interval '3 days 23 hours'
     and exists (select 1 from notifications where user_id = b and kind = 'tx_arrived' and ref_id = t1::text)
  then msg := msg || ' B2c'; else ok := false; msg := msg || ' B2cFAIL:' || v.status; end if;

  -- B3 한국 센터 거래는 도착 3일 뒤 확정, 국내 택배는 7일 그대로
  update transactions set status = 'delivered' where id = t2;
  update transactions set delivered_at = now() - interval '4 days' where id = t2;
  perform cron_auto_complete();
  if (select status from transactions where id = t1) = 'completed' and (select status from transactions where id = t2) = 'delivered'
  then msg := msg || ' B3'; else ok := false; msg := msg || ' B3FAIL'; end if;

  -- B4 영업일 10시 자동 출금 신청(전액, 기한 = 판매 적립 + 3영업일), 두 번 돌려도 한 건. 주말엔 없음
  insert into payout_accounts (user_id, currency, bank_name, account_number, account_holder) values (s, 'KRW', '시험은행', '1002123456789', '시험');
  perform cron_payouts('2026-12-13 10:05+09');   -- 일요일
  if exists (select 1 from payouts where user_id = s) then ok := false; msg := msg || ' B4aFAIL'; else msg := msg || ' B4a'; end if;
  perform cron_payouts('2026-12-14 09:05+09');   -- 월요일 9시
  if exists (select 1 from payouts where user_id = s) then ok := false; msg := msg || ' B4bFAIL'; else msg := msg || ' B4b'; end if;
  perform cron_payouts('2026-12-14 10:05+09'); perform cron_payouts('2026-12-14 10:35+09');
  select count(*) into n from payouts where user_id = s;
  select * into v_p from payouts where user_id = s;
  if n = 1 and v_p.amount = 10000 and v_p.auto and v_p.status = 'requested'
     and v_p.due_at = add_business_days((select created_at from seller_ledger where transaction_id = t1 and kind = 'sale'), 3)
     and (select coalesce(sum(amount), 0) from seller_ledger where user_id = s and currency = 'KRW') = 0
  then msg := msg || ' B4c'; else ok := false; msg := msg || format(' B4cFAIL:%s/%s/%s', n, v_p.amount, v_p.due_at); end if;

  -- B5 기한 넘김 → 운영 이벤트 1회
  update payouts set due_at = now() - interval '1 minute' where id = v_p.id;
  perform cron_payouts(); perform cron_payouts();
  select count(*) into n from ops_outbox where type = 'payout.overdue' and target_id = v_p.id::text;
  if n = 1 and (select overdue_at from payouts where id = v_p.id) is not null then msg := msg || ' B5'; else ok := false; msg := msg || ' B5FAIL:' || n; end if;

  -- B7 수동 신청에도 기한
  insert into payouts (user_id, currency, amount, bank_name, account_number, account_holder) values (s2, 'KRW', 1, 'x', 'x', 'x') returning * into v_p;
  if v_p.due_at is distinct from add_business_days(v_p.requested_at, 3) then ok := false; msg := msg || ' B7FAIL'; else msg := msg || ' B7'; end if;

  -- B8 권한
  if has_function_privilege('authenticated', 'public.admin_mark_delivered(uuid,timestamptz)', 'execute')
     and not has_function_privilege('authenticated', 'public.cron_payouts(timestamptz)', 'execute')
     and not has_function_privilege('authenticated', 'public.add_business_days(timestamptz,integer)', 'execute')
     and not has_function_privilege('anon', 'public.admin_mark_delivered(uuid,timestamptz)', 'execute')
     and not has_table_privilege('authenticated', 'public.kr_holidays', 'select')
     and exists (select 1 from cron.job where jobname = 'tomo_payouts')
  then msg := msg || ' B8'; else ok := false; msg := msg || ' B8FAIL'; end if;

  raise exception 'TESTRESULT % %', case when ok then 'PASS' else 'FAIL' end, msg;
end $t$;
