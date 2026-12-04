-- 0062 되돌림 리허설(운영 DB, 끝에서 예외로 전부 되돌린다). 실행: begin; <0062 본문>; <이 DO 블록>; rollback;
-- 시험 계정 alice(KR, KRW) 로 auth.uid() 를 흉내 낸다. 시험 상품 2개(옵션 상품 A·옵션 없는 B)를 만들고 지운다(전부 롤백).
do $$
declare
  v_alice uuid := 'b8804421-2ee1-4044-aa6d-a5340e3217f8';
  v_rate numeric; v_a uuid; v_b uuid; v_grey uuid; v_black uuid; v_navy uuid; v_bl uuid;
  v_o proxy_orders; v_o2 proxy_orders; v_n int; v_t text; v_ok int := 0; v_fail text := '';
  v_exp int; v_err text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', v_alice, 'role', 'authenticated')::text, true);
  select rate into v_rate from exchange_rates where pair = 'JPY_KRW';
  delete from cart_items where user_id = v_alice;

  insert into external_items (source, source_id, url, title, price, currency, images, status, fetched_at, variants)
    values ('mercari', 'ZZREHEARSAL0062OPTIONA', 'https://jp.mercari.com/shops/product/ZZREHEARSAL0062OPTIONA', 'rehearsal option item', 1000, 'JPY', '{}', 'active', now(),
      '[{"id":"VARAAAAAAAA1","name":"ブラック","price":1000,"stock":2,"sold":false},
        {"id":"VARBBBBBBBB2","name":"グレー","price":1500,"stock":1,"sold":false},
        {"id":"VARCCCCCCCC3","name":"ネイビー","price":1000,"stock":0,"sold":true}]'::jsonb)
    returning id into v_a;
  insert into external_items (source, source_id, url, title, price, currency, images, status, fetched_at)
    values ('mercari', 'm00000000062', 'https://jp.mercari.com/item/m00000000062', 'rehearsal plain item', 2000, 'JPY', '{}', 'active', now())
    returning id into v_b;

  -- 1 옵션 없이 옵션 상품 담기 → 거절
  begin
    insert into cart_items (user_id, external_item_id) values (v_alice, v_a);
    v_fail := v_fail || '1 no-option insert accepted; ';
  exception when others then
    if sqlerrm like '%option required%' then v_ok := v_ok + 1; else v_fail := v_fail || '1 wrong error ' || sqlerrm || '; '; end if;
  end;
  -- 2 없는 옵션 → 거절
  begin
    insert into cart_items (user_id, external_item_id, variant_id) values (v_alice, v_a, 'NOPE00000000');
    v_fail := v_fail || '2 unknown option accepted; ';
  exception when others then
    if sqlerrm like '%option not found%' then v_ok := v_ok + 1; else v_fail := v_fail || '2 wrong error ' || sqlerrm || '; '; end if;
  end;
  -- 3 같은 상품 다른 옵션 = 따로 줄, 옵션 이름은 고객 값 대신 원문
  insert into cart_items (user_id, external_item_id, variant_id, variant_name) values (v_alice, v_a, 'VARBBBBBBBB2', 'FAKE') returning id into v_grey;
  insert into cart_items (user_id, external_item_id, variant_id) values (v_alice, v_a, 'VARAAAAAAAA1') returning id into v_black;
  insert into cart_items (user_id, external_item_id, variant_id) values (v_alice, v_a, 'VARCCCCCCCC3') returning id into v_navy;
  insert into cart_items (user_id, external_item_id) values (v_alice, v_b) returning id into v_bl;
  select count(*) into v_n from cart_items where user_id = v_alice and external_item_id = v_a;
  if v_n = 3 then v_ok := v_ok + 1; else v_fail := v_fail || '3 rows ' || v_n || '; '; end if;
  select variant_name into v_t from cart_items where id = v_grey;
  if v_t = 'グレー' then v_ok := v_ok + 1; else v_fail := v_fail || '3 name ' || coalesce(v_t, 'null') || '; '; end if;

  -- 4 옵션 품절 줄 주문 → 거절
  begin
    perform create_proxy_order(array[v_navy], 'card', 'a', '0', '0', 'x', '');
    v_fail := v_fail || '4 sold option ordered; ';
  exception when others then
    if sqlerrm like '%option sold%' then v_ok := v_ok + 1; else v_fail := v_fail || '4 wrong error ' || sqlerrm || '; '; end if;
  end;
  -- 5 옛 호출(상품 번호)로 옵션 상품 → 옵션 없는 줄이 없어 거절
  begin
    perform create_proxy_order(array[v_a], 'card', 'a', '0', '0', 'x', '');
    v_fail := v_fail || '5 legacy id on option item ordered; ';
  exception when others then
    if sqlerrm like '%not in cart%' then v_ok := v_ok + 1; else v_fail := v_fail || '5 wrong error ' || sqlerrm || '; '; end if;
  end;

  -- 6 옵션 줄 2개 + 옵션 없는 줄 1개 주문 → 금액 = 옵션 가격 기준(그레이 1500, 블랙 1000, B 2000)
  v_o := create_proxy_order(array[v_grey, v_black, v_bl, v_grey], 'card', 'a', '0', '0', 'x', '');
  v_exp := round(1500 * v_rate)::int + round(1000 * v_rate)::int + round(2000 * v_rate)::int;
  if v_o.subtotal = v_exp then v_ok := v_ok + 1; else v_fail := v_fail || '6 subtotal ' || v_o.subtotal || ' <> ' || v_exp || '; '; end if;
  if v_o.total = v_o.subtotal + v_o.intl_shipping + v_o.service_fee then v_ok := v_ok + 1; else v_fail := v_fail || '6 total; '; end if;
  select count(*) into v_n from proxy_requests where order_id = v_o.id;
  if v_n = 3 then v_ok := v_ok + 1; else v_fail := v_fail || '6 requests ' || v_n || '; '; end if;
  select count(*) into v_n from proxy_requests where order_id = v_o.id and variant_id = 'VARBBBBBBBB2' and variant_name = 'グレー' and quote_item_price = 1500;
  if v_n = 1 then v_ok := v_ok + 1; else v_fail := v_fail || '6 grey snapshot; '; end if;
  select count(*) into v_n from proxy_requests where order_id = v_o.id and variant_id = 'VARAAAAAAAA1' and variant_name = 'ブラック' and quote_item_price = 1000;
  if v_n = 1 then v_ok := v_ok + 1; else v_fail := v_fail || '6 black snapshot; '; end if;
  select count(*) into v_n from proxy_requests where order_id = v_o.id and external_item_id = v_b and variant_id is null and variant_name is null and quote_item_price = 2000;
  if v_n = 1 then v_ok := v_ok + 1; else v_fail := v_fail || '6 plain snapshot; '; end if;

  -- 7 옵션 없는 상품, 옛 호출(상품 번호) — 금액 불변(0035 와 같은 식)
  v_o2 := create_proxy_order(array[v_b], 'card', 'a', '0', '0', 'x', '');
  if v_o2.subtotal = round(2000 * v_rate)::int and v_o2.service_fee = proxy_customs(v_o2.subtotal, v_o2.intl_shipping, v_o2.currency) then v_ok := v_ok + 1;
  else v_fail := v_fail || '7 legacy subtotal ' || v_o2.subtotal || '; '; end if;

  -- 8 결제 확정 → 산 줄만 장바구니에서 지운다(네이비 줄은 남는다)
  update proxy_orders set stripe_session_id = 'cs_rehearsal_0062' where id = v_o.id;
  perform mark_proxy_order_paid('cs_rehearsal_0062', 'pi_rehearsal_0062');
  select count(*) into v_n from cart_items where user_id = v_alice;
  if v_n = 1 and exists (select 1 from cart_items where id = v_navy) then v_ok := v_ok + 1; else v_fail := v_fail || '8 cart left ' || v_n || '; '; end if;

  -- 9 알림 제목에 옵션
  update proxy_requests set status = 'purchasing' where order_id = v_o.id and variant_id = 'VARBBBBBBBB2';
  select data->>'title' into v_t from notifications where user_id = v_alice and kind = 'proxy_purchasing' order by created_at desc limit 1;
  if v_t like '%[グレー]' then v_ok := v_ok + 1; else v_fail := v_fail || '9 notify title ' || coalesce(v_t, 'null') || '; '; end if;

  -- 10 옵션이 품절로 바뀐 뒤(재확인이 variants 를 고침) 주문 → 거절
  insert into cart_items (user_id, external_item_id, variant_id) values (v_alice, v_a, 'VARBBBBBBBB2') returning id into v_grey;
  update external_items set variants = jsonb_set(variants, '{1,sold}', 'true'::jsonb) where id = v_a;
  begin
    perform create_proxy_order(array[v_grey], 'card', 'a', '0', '0', 'x', '');
    v_fail := v_fail || '10 sold-after ordered; ';
  exception when others then
    if sqlerrm like '%option sold%' then v_ok := v_ok + 1; else v_fail := v_fail || '10 wrong error ' || sqlerrm || '; '; end if;
  end;
  -- 11 15분 신선도 그대로
  update external_items set variants = jsonb_set(variants, '{1,sold}', 'false'::jsonb), fetched_at = now() - interval '16 minutes' where id = v_a;
  begin
    perform create_proxy_order(array[v_grey], 'card', 'a', '0', '0', 'x', '');
    v_fail := v_fail || '11 stale ordered; ';
  exception when others then
    if sqlerrm like '%stale item%' then v_ok := v_ok + 1; else v_fail := v_fail || '11 wrong error ' || sqlerrm || '; '; end if;
  end;

  raise exception 'TESTRESULT ok=% fail=[%]', v_ok, v_fail;
end $$;
