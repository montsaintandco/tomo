-- 0062 되돌리기(2026-12-04). 이 순서로 SQL 먼저, 그다음 코드 revert.
-- 함수 3개는 적용 직전 운영 정의(pg_get_functiondef) 그대로다. 같은 시그니처라 권한은 남는다.
-- 주의: 되돌리면 옵션 줄(variant_id <> '')이 장바구니에서 지워진다. 옵션이 있는 대행 요청의 variant_id·variant_name 칸도 사라지므로
--       먼저 select id, variant_id, variant_name from proxy_requests where variant_id is not null; 결과를 따로 보관한다.
begin;
CREATE OR REPLACE FUNCTION public.create_proxy_order(p_item_ids uuid[], p_method text, p_ship_name text, p_ship_phone text, p_ship_postal text, p_ship_address text, p_ship_note text DEFAULT ''::text)
 RETURNS proxy_orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid(); v_cur currency_code; v_rate numeric; v_o proxy_orders; v_item external_items;
  v_sub int := 0; v_ship int; v_fee int; v_id uuid; v_r proxy_requests; v_note text;
begin
  if v_uid is null then raise exception 'unauthorized'; end if;
  if coalesce(array_length(p_item_ids, 1), 0) = 0 then raise exception 'empty order'; end if;
  p_item_ids := (select array_agg(distinct x) from unnest(p_item_ids) x); -- 중복 ID 이중 청구 방지
  if p_method not in ('card','kakao_pay','naver_pay') then raise exception 'invalid method'; end if;
  if length(trim(p_ship_name)) = 0 or length(trim(p_ship_phone)) = 0
     or length(trim(p_ship_postal)) = 0 or length(trim(p_ship_address)) = 0 then raise exception 'address required'; end if;

  select case when country = 'KR' then 'KRW' else 'JPY' end::currency_code into v_cur from profiles where id = v_uid;
  select rate into v_rate from exchange_rates where pair = case when v_cur = 'KRW' then 'JPY_KRW' else 'KRW_JPY' end;
  if v_rate is null then raise exception 'rate missing'; end if;

  -- 소계: 뷰어 통화로 환산한 상품가 합 (환산은 항목별 round — 클라이언트 표시와 일치)
  foreach v_id in array p_item_ids loop
    if not exists (select 1 from cart_items where user_id = v_uid and external_item_id = v_id) then raise exception 'not in cart'; end if;
    select * into v_item from external_items where id = v_id;
    -- 0035: 24시간 → 15분. 결제 직전 재확인(/api/order)이 방금 갱신한 가격만 통과한다
    if v_item.status = 'sold' or v_item.fetched_at < now() - interval '15 minutes' then raise exception 'stale item'; end if;
    v_sub := v_sub + case when v_item.currency = v_cur then v_item.price else round(v_item.price * v_rate)::int end;
  end loop;
  v_ship := case when v_cur = 'KRW' then 8000 else 900 end;   -- 주문당 1회 (묶음). lib/fees.ts 상수와 동일
  v_fee := proxy_customs(v_sub, v_ship, v_cur);                -- 통관·관세 구간제

  insert into proxy_orders (user_id, currency, subtotal, intl_shipping, service_fee, total, rate, payment_method,
      ship_name, ship_phone, ship_postal, ship_address, ship_note)
    values (v_uid, v_cur, v_sub, v_ship, v_fee, v_sub + v_ship + v_fee, v_rate, p_method,
      trim(p_ship_name), trim(p_ship_phone), trim(p_ship_postal), trim(p_ship_address), coalesce(p_ship_note, ''))
    returning * into v_o;

  foreach v_id in array p_item_ids loop
    select note into v_note from cart_items where user_id = v_uid and external_item_id = v_id;
    select * into v_r from proxy_requests where user_id = v_uid and external_item_id = v_id
      and status = 'requested' and order_id is null limit 1;
    if found then
      update proxy_requests set order_id = v_o.id where id = v_r.id;
    else
      select * into v_item from external_items where id = v_id;
      insert into proxy_requests (user_id, external_item_id, note, center, quote_item_price, order_id)
        values (v_uid, v_id, coalesce(v_note, ''),
          case when v_item.currency = 'JPY' then 'NARITA'::center_code else 'SEOUL'::center_code end,
          v_item.price, v_o.id);
    end if;
  end loop;

  update profiles set ship_name = trim(p_ship_name), ship_phone = trim(p_ship_phone), ship_postal = trim(p_ship_postal),
    ship_address = trim(p_ship_address), ship_note = coalesce(p_ship_note, '') where id = v_uid;
  return v_o;
end $function$;

CREATE OR REPLACE FUNCTION public.mark_proxy_order_paid(p_session_id text, p_payment_intent_id text)
 RETURNS proxy_orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_o proxy_orders;
begin
  update proxy_orders set status = 'paid', stripe_payment_intent_id = p_payment_intent_id
    where stripe_session_id = p_session_id and status = 'pending_payment' returning * into v_o;
  if not found then
    select * into v_o from proxy_orders where stripe_session_id = p_session_id;
    return v_o;
  end if;
  update proxy_requests set status = 'paid' where order_id = v_o.id and status = 'requested';
  delete from cart_items c using proxy_requests r
    where r.order_id = v_o.id and c.user_id = v_o.user_id and c.external_item_id = r.external_item_id;
  return v_o;
end $function$;

CREATE OR REPLACE FUNCTION public.notify_proxy()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_kind text; v_title text; v_code text;
begin
  if new.status is not distinct from old.status then return new; end if;
  v_kind := case new.status
    when 'paid' then 'proxy_paid'
    when 'quoted' then 'proxy_quoted' when 'purchasing' then 'proxy_purchasing'
    when 'center_received' then 'proxy_center' when 'shipped_international' then 'proxy_shipped'
    when 'delivered' then 'proxy_delivered' when 'cancelled' then 'proxy_cancelled' else null end;
  if v_kind is null then return new; end if;
  if v_kind = 'proxy_paid' then
    if exists (select 1 from notifications n where n.user_id = new.user_id and n.kind = 'proxy_paid'
        and (case when new.order_id is not null then n.data->>'order_id' = new.order_id::text else n.ref_id = new.id::text end)) then
      return new;
    end if;
  elsif new.order_id is not null and exists (
    select 1 from notifications n where n.user_id = new.user_id and n.kind = v_kind
      and n.data->>'order_id' = new.order_id::text and n.created_at > now() - interval '1 minute') then
    return new;
  end if;
  select coalesce(nullif(title_translated, ''), title) into v_title from external_items where id = new.external_item_id;
  if new.order_id is not null then select code into v_code from proxy_orders where id = new.order_id; end if;
  perform notify(new.user_id, v_kind, 'proxy', new.id::text,
    jsonb_build_object('title', coalesce(v_title, ''), 'order_id', new.order_id, 'code', v_code));
  return new;
end $function$;

drop trigger if exists cart_items_variant on cart_items;
drop function if exists cart_items_variant_guard();
drop function if exists cart_line_price(external_items, text);
delete from cart_items where variant_id <> '';
alter table cart_items drop constraint if exists cart_items_id_key;
alter table cart_items drop constraint cart_items_pkey;
alter table cart_items add constraint cart_items_pkey primary key (user_id, external_item_id);
alter table cart_items drop column if exists variant_name, drop column if exists variant_id, drop column if exists id;
alter table proxy_requests drop column if exists variant_name, drop column if exists variant_id;
alter table external_items drop column if exists variants;
commit;
-- 확인: select md5(pg_get_functiondef('create_proxy_order(uuid[],text,text,text,text,text,text)'::regprocedure)); -- 8e481f41bf585473654586b7c1440cbd
--       select md5(pg_get_functiondef('mark_proxy_order_paid(text,text)'::regprocedure));                        -- a889d4ec641d1389ec2a43d1aafb35d8
--       select md5(pg_get_functiondef('notify_proxy()'::regprocedure));                                          -- 6cde69c6923cec1b19d54e45365942b0
