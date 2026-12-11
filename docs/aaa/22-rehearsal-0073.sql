-- 0073 리허설(운영 DB, 마지막 raise 로 전부 롤백). 결과는 'TESTRESULT …' 오류 문구로 받는다.
do $t$
declare s uuid := gen_random_uuid(); b uuid := gen_random_uuid(); l1 uuid; l2 uuid; t1 uuid; t2 uuid;
  v_due timestamptz; v transactions; v_l listings; v_f refunds; n int; msg text := ''; ok boolean := true;
begin
  insert into auth.users (id, email) values (s, 'rehearsal-s-'||s||'@invalid.test'), (b, 'rehearsal-b-'||b||'@invalid.test');
  insert into profiles (id, nickname, region, language, country) values (s, 'rs', 'seoul', 'ko', 'KR'), (b, 'rb', 'tokyo', 'ja', 'JP');
  insert into listings (seller_id, trade_method, country, source_language, price, currency, category, region, title, description, cross_border_enabled, ship_days, ship_weight_kg, status)
    values (s, 'shipping', 'KR', 'ko', 10000, 'KRW', 'etc', 'seoul', 'r1', 'r', true, '4_7', 1, 'reserved') returning id into l1;
  insert into listings (seller_id, trade_method, country, source_language, price, currency, category, region, title, description, cross_border_enabled, ship_days, ship_weight_kg, status)
    values (s, 'shipping', 'KR', 'ko', 10000, 'KRW', 'etc', 'seoul', 'r2', 'r', true, '2_3', 1, 'reserved') returning id into l2;
  -- A1 해외 판매 4~7일 → 2~3일
  if (select ship_days from listings where id = l1) is distinct from '2_3' then ok := false; msg := msg || ' A1FAIL'; else msg := msg || ' A1ok'; end if;

  insert into transactions (listing_id, buyer_id, seller_id, status, is_cross_border, center, item_price, intl_shipping_fee, currency, stripe_payment_intent_id)
    values (l1, b, s, 'pending_payment', true, 'SEOUL', 10000, 5000, 'KRW', 'pi_rehearsal_1') returning id into t1;
  insert into transactions (listing_id, buyer_id, seller_id, status, is_cross_border, center, item_price, intl_shipping_fee, currency, stripe_payment_intent_id)
    values (l2, b, s, 'pending_payment', true, 'SEOUL', 10000, 5000, 'KRW', 'pi_rehearsal_2') returning id into t2;
  update transactions set status = 'paid', paid_at = '2026-12-11 23:30:00+09' where id in (t1, t2);
  -- A2 마감 = 결제일 + 4일 00:00 KST
  select ship_due_at into v_due from transactions where id = t1;
  if v_due is distinct from '2026-12-15 00:00:00+09'::timestamptz then ok := false; msg := msg || ' A2FAIL:' || coalesce(v_due::text, 'null'); else msg := msg || ' A2ok'; end if;

  -- A3 송장 없으면 거절, 있으면 통과(t2)
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  begin
    perform advance_transaction(t1, 'shipped_to_center', '12-34');
    ok := false; msg := msg || ' A3FAIL(no error)';
  exception when others then
    if sqlerrm = 'tracking required' then msg := msg || ' A3ok'; else ok := false; msg := msg || ' A3FAIL:' || sqlerrm; end if;
  end;
  perform advance_transaction(t2, 'shipped_to_center', '6123-4567-8901');
  perform set_config('request.jwt.claims', '', true);

  -- A4 24시간 전 알림(한 번만), A5 옛 E(상품 기준 넘김 알림)는 안 붙음
  update transactions set ship_due_at = now() + interval '10 hours', paid_at = now() - interval '5 days' where id = t1;
  perform cron_tx_deadlines(); perform cron_tx_deadlines();
  select count(*) into n from notifications where user_id = s and kind = 'tx_ship_due_soon' and ref_id = t1::text;
  if n <> 1 then ok := false; msg := msg || ' A4FAIL:' || n; else msg := msg || ' A4ok'; end if;
  select * into v from transactions where id = t1;
  if v.ship_overdue_at is not null or v.status <> 'paid' then ok := false; msg := msg || ' A5FAIL:' || v.status; else msg := msg || ' A5ok'; end if;

  -- A6 마감 지남 → 취소·숨김·환불 행·판매자 알림. 이미 센터로 보낸 t2 는 그대로(A7)
  update transactions set ship_due_at = now() - interval '1 minute' where id in (t1, t2);
  perform cron_tx_deadlines();
  select * into v from transactions where id = t1;
  select * into v_l from listings where id = l1;
  select * into v_f from refunds where transaction_id = t1;
  if v.status = 'cancelled' and v_l.status = 'active' and v_l.hidden and not v_l.hidden_by_admin
     and v_f.id is not null and v_f.amount = 15000 and v_f.is_full and v_f.status::text = 'pending' and v_f.created_by is null
     and exists (select 1 from notifications where user_id = s and kind = 'tx_ship_cancelled' and ref_id = t1::text)
     and exists (select 1 from notifications where user_id = b and kind = 'tx_cancelled' and ref_id = t1::text)
  then msg := msg || ' A6ok';
  else ok := false; msg := msg || format(' A6FAIL:%s/%s/%s/%s/%s', v.status, v_l.status, v_l.hidden, v_f.amount, v_f.status); end if;
  if (select status from transactions where id = t2) is distinct from 'shipped_to_center' then ok := false; msg := msg || ' A7FAIL'; else msg := msg || ' A7ok'; end if;
  if system_cancel_unshipped(t1) then ok := false; msg := msg || ' A8FAIL(두 번 취소)'; else msg := msg || ' A8ok'; end if;

  -- A9 판매자가 숨김을 직접 푼다(RLS·가드 통과)
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated')::text, true);
  set local role authenticated;
  update listings set hidden = false where id = l1;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  if (select hidden from listings where id = l1) then ok := false; msg := msg || ' A9FAIL'; else msg := msg || ' A9ok'; end if;

  -- A10 권한: system_cancel_unshipped 는 authenticated 가 못 부른다
  if has_function_privilege('authenticated', 'public.system_cancel_unshipped(uuid)', 'execute') then ok := false; msg := msg || ' A10FAIL'; else msg := msg || ' A10ok'; end if;
  if not exists (select 1 from cron.job where jobname = 'tomo_tx_jobs' and schedule = '*/5 * * * *') then ok := false; msg := msg || ' A11FAIL'; else msg := msg || ' A11ok'; end if;

  raise exception 'TESTRESULT % %', case when ok then 'PASS' else 'FAIL' end, msg;
end $t$;
