-- 0075 리허설(운영 DB, 마지막 raise 로 전부 롤백)
do $t$
declare s uuid := gen_random_uuid(); b uuid := gen_random_uuid(); bk uuid := gen_random_uuid(); l1 uuid; l2 uuid; l3 uuid;
  v1 transactions; v2 transactions; v3 transactions; q jsonb; n int; msg text := ''; ok boolean := true;
begin
  insert into auth.users (id, email) select u, 'rehearsal-'||u||'@invalid.test' from unnest(array[s, b, bk]) u;
  insert into profiles (id, nickname, region, language, country) values (s, 'rs', 'seoul', 'ko', 'KR'), (b, 'rb', 'tokyo', 'ja', 'JP'), (bk, 'rk', 'busan', 'ko', 'KR');
  insert into listings (seller_id, trade_method, country, source_language, price, currency, category, region, title, description, cross_border_enabled, ship_weight_kg)
    values (s, 'shipping', 'KR', 'ko', 10000, 'KRW', 'etc', 'seoul', 'r1', 'r', true, 1) returning id into l1;
  insert into listings (seller_id, trade_method, country, source_language, price, currency, category, region, title, description, cross_border_enabled, ship_weight_kg)
    values (s, 'shipping', 'KR', 'ko', 10000, 'KRW', 'etc', 'seoul', 'r2', 'r', true, 1) returning id into l2;
  insert into listings (seller_id, trade_method, country, source_language, price, currency, category, region, title, description, cross_border_enabled, ship_weight_kg)
    values (s, 'shipping', 'KR', 'ko', 10000, 'KRW', 'etc', 'seoul', 'r3', 'r', true, 1) returning id into l3;
  if (select domestic_fee_krw from intl_ship_settings where route = 'KR_JP') is not null then ok := false; msg := msg || ' C0FAIL(켜져 있음)'; else msg := msg || ' C0'; end if;

  -- C1 꺼짐: 정액 0, 결제 금액 = 지금과 같다
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  v1 := start_transaction(l1, 0, false);
  if v1.domestic_ship_fee = 0 and tx_charge_base(v1) = v1.item_price + v1.intl_shipping_fee + v1.customs_deposit and v1.intl_shipping_fee > 0
     and (listing_quote(l1)->>'domestic_fee')::int = 0
  then msg := msg || ' C1'; else ok := false; msg := msg || format(' C1FAIL:%s/%s', v1.domestic_ship_fee, tx_charge_base(v1)); end if;

  -- C2 켬(4000): 새 거래부터 정액, 결제·환불 금액에 포함
  perform set_config('request.jwt.claims', '', true);
  update intl_ship_settings set domestic_fee_krw = 4000 where route = 'KR_JP';
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  v2 := start_transaction(l2, 0, false);
  q := listing_quote(l3);
  if v2.domestic_ship_fee = 4000 and tx_charge_base(v2) = v2.item_price + v2.intl_shipping_fee + 4000 + v2.customs_deposit
     and tx_refundable(v2) = tx_charge_base(v2) and (q->>'domestic_fee')::int = 4000
     and (select domestic_ship_fee from transactions where id = v1.id) = 0
  then msg := msg || ' C2'; else ok := false; msg := msg || format(' C2FAIL:%s/%s/%s', v2.domestic_ship_fee, tx_charge_base(v2), q); end if;

  -- C3 국내 구매자(한국)는 국경 간이 아니라 정액 없음
  perform set_config('request.jwt.claims', json_build_object('sub', bk, 'role', 'authenticated')::text, true);
  v3 := start_transaction(l3, 0, false);
  if not v3.is_cross_border and v3.domestic_ship_fee = 0 and tx_charge_base(v3) = v3.item_price then msg := msg || ' C3'; else ok := false; msg := msg || ' C3FAIL'; end if;
  perform set_config('request.jwt.claims', '', true);

  -- C4 정산: 상품가 − 수수료 + 국내 택배비
  update transactions set status = 'paid', stripe_payment_intent_id = 'pi_rehearsal_75' where id = v2.id;
  update transactions set status = 'shipped_to_center', domestic_tracking = '612345678901' where id = v2.id;
  update transactions set status = 'center_received' where id = v2.id;
  update transactions set status = 'shipped_international' where id = v2.id;
  update transactions set status = 'delivered' where id = v2.id;
  update transactions set status = 'completed' where id = v2.id;
  select amount into n from seller_ledger where transaction_id = v2.id and kind = 'sale';
  if n is not distinct from (v2.item_price - v2.platform_fee + 4000) then msg := msg || ' C4'; else ok := false; msg := msg || ' C4FAIL:' || coalesce(n::text, 'null'); end if;

  -- C5 일본 상품은 정액 없음, 권한
  if direct_domestic_fee('JP', 'JPY') = 0 and not has_function_privilege('authenticated', 'public.direct_domestic_fee(country_code,currency_code)', 'execute')
  then msg := msg || ' C5'; else ok := false; msg := msg || ' C5FAIL'; end if;

  raise exception 'TESTRESULT % %', case when ok then 'PASS' else 'FAIL' end, msg;
end $t$;
