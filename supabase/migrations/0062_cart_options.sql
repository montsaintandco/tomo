-- 0062 메루카리 Shops 옵션 상품 구매(2026-12-04 Ren 「전부 ㄱ」). 추가형 — 칸 추가 + 함수 3개 최소 수정 + 새 함수 2개·트리거 1개.
-- 의존: 0011 external_items, 0012 proxy_requests, 0018 cart_items·mark_proxy_order_paid, 0035 create_proxy_order(운영 정의), 0042 notify_proxy(운영 정의).
--
-- 1) external_items.variants jsonb — [{id, name, price, stock, sold}] (lib/market/types.ts MarketVariant). 서버(service_role)만 쓴다:
--    담기(/api/cart)·결제 직전 재확인(lib/price-check)이 마켓을 다시 읽어 적는다. 옵션이 둘 이상일 때만 채우고 그 밖은 null.
-- 2) cart_items: id(줄 번호)·variant_id(고른 옵션, 없으면 '')·variant_name(원문 스냅샷). 기본키 (user, 상품) → (user, 상품, 옵션):
--    같은 상품의 다른 옵션은 따로 담긴다. 옛 줄은 variant_id '' 로 그대로 동작.
--    트리거 cart_items_variant_guard: 옵션 상품을 옵션 없이 담기 거절('option required'), 없는 옵션 거절('option not found'),
--    variant_name 은 고객 값 대신 external_items.variants 의 원문으로 채운다.
-- 3) proxy_requests: variant_id·variant_name(주문 때 스냅샷, 옵션 없으면 null). 운영자가 이 옵션을 산다.
-- 4) cart_line_price(상품, 옵션): 줄 금액. 옵션이면 그 옵션 가격 — 품절·재고 0·없음이면 거절. lib/cart-line.ts lineVerdict 와 같은 규칙.
-- 5) create_proxy_order: p_item_ids = 장바구니 줄 번호(cart_items.id). 옛 호출(상품 번호)은 그 상품의 옵션 없는 줄로 푼다(시그니처·권한 그대로).
--    금액은 cart_line_price(서버 값). proxy_requests 에 옵션 번호·원문·옵션 가격(quote_item_price)을 복사한다.
-- 6) mark_proxy_order_paid: 결제 확정 때 장바구니에서 「그 옵션 줄」만 지운다(같은 상품 다른 옵션 줄은 남긴다).
-- 7) notify_proxy: 알림 제목 뒤에 「 [옵션]」.

alter table external_items add column if not exists variants jsonb;

alter table cart_items add column if not exists id uuid not null default gen_random_uuid();
alter table cart_items add column if not exists variant_id text not null default '';
alter table cart_items add column if not exists variant_name text not null default '';
alter table cart_items drop constraint cart_items_pkey;
alter table cart_items add constraint cart_items_pkey primary key (user_id, external_item_id, variant_id);
alter table cart_items add constraint cart_items_id_key unique (id);

alter table proxy_requests add column if not exists variant_id text;
alter table proxy_requests add column if not exists variant_name text;

-- 줄 금액(원 통화). 예외 문구는 /api/order rpcError 가 화면 문구로 바꾼다
create or replace function cart_line_price(p_item external_items, p_variant text) returns integer
  language plpgsql stable set search_path = public as $$
declare
  v jsonb := case when jsonb_typeof(p_item.variants) = 'array' then p_item.variants else '[]'::jsonb end;
  e jsonb; v_p numeric;
begin
  if coalesce(p_variant, '') = '' then
    if jsonb_array_length(v) > 1 then raise exception 'option required'; end if;
    return p_item.price;
  end if;
  select x into e from jsonb_array_elements(v) x where x->>'id' = p_variant limit 1;
  if e is null then raise exception 'option gone'; end if;
  v_p := case when jsonb_typeof(e->'price') = 'number' then (e->>'price')::numeric end;
  if jsonb_typeof(e->'sold') is distinct from 'boolean' or (e->>'sold')::boolean
     or jsonb_typeof(e->'stock') is distinct from 'number' or (e->>'stock')::numeric <= 0
     or v_p is null or v_p <= 0 or v_p <> trunc(v_p) then raise exception 'option sold'; end if;
  return v_p::integer;
end $$;
revoke all on function cart_line_price(external_items, text) from public, anon, authenticated;

create or replace function cart_items_variant_guard() returns trigger
  language plpgsql security definer set search_path = public as $$
declare v jsonb; e jsonb;
begin
  select case when jsonb_typeof(variants) = 'array' then variants else '[]'::jsonb end into v from external_items where id = new.external_item_id;
  v := coalesce(v, '[]'::jsonb);
  new.variant_id := coalesce(new.variant_id, '');
  if new.variant_id = '' then
    if jsonb_array_length(v) > 1 then raise exception 'option required'; end if;
    new.variant_name := '';
  else
    select x into e from jsonb_array_elements(v) x where x->>'id' = new.variant_id limit 1;
    if e is null then raise exception 'option not found'; end if;
    new.variant_name := coalesce(e->>'name', '');
  end if;
  return new;
end $$;
revoke all on function cart_items_variant_guard() from public, anon, authenticated;
drop trigger if exists cart_items_variant on cart_items;
create trigger cart_items_variant before insert or update on cart_items
  for each row execute function cart_items_variant_guard();

-- 운영 정의(pg_get_functiondef, 2026-12-04 md5 8e481f41…)에서 줄 단위·옵션 가격·스냅샷만 바꿨다
CREATE OR REPLACE FUNCTION public.create_proxy_order(p_item_ids uuid[], p_method text, p_ship_name text, p_ship_phone text, p_ship_postal text, p_ship_address text, p_ship_note text DEFAULT ''::text)
 RETURNS proxy_orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid(); v_cur currency_code; v_rate numeric; v_o proxy_orders; v_item external_items;
  v_sub int := 0; v_ship int; v_fee int; v_id uuid; v_r proxy_requests; v_note text;
  v_c cart_items; v_lines uuid[] := '{}'; v_price int; v_vname text;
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

  -- 0062: 항목 = 장바구니 줄 번호(cart_items.id). 옛 호출(상품 번호)은 그 상품의 옵션 없는 줄. 같은 줄은 한 번만(이중 청구 방지)
  foreach v_id in array p_item_ids loop
    select * into v_c from cart_items where user_id = v_uid and (id = v_id or (external_item_id = v_id and variant_id = ''))
      order by (id = v_id) desc limit 1;
    if not found then raise exception 'not in cart'; end if;
    if not (v_c.id = any(v_lines)) then v_lines := v_lines || v_c.id; end if;
  end loop;

  -- 소계: 뷰어 통화로 환산한 줄 금액 합 (환산은 항목별 round — 클라이언트 표시와 일치). 옵션 줄은 그 옵션 가격(cart_line_price)
  foreach v_id in array v_lines loop
    select * into v_c from cart_items where id = v_id;
    select * into v_item from external_items where id = v_c.external_item_id;
    -- 0035: 24시간 → 15분. 결제 직전 재확인(/api/order)이 방금 갱신한 가격만 통과한다
    if v_item.status = 'sold' or v_item.fetched_at < now() - interval '15 minutes' then raise exception 'stale item'; end if;
    v_price := cart_line_price(v_item, v_c.variant_id);
    v_sub := v_sub + case when v_item.currency = v_cur then v_price else round(v_price * v_rate)::int end;
  end loop;
  v_ship := case when v_cur = 'KRW' then 8000 else 900 end;   -- 주문당 1회 (묶음). lib/fees.ts 상수와 동일
  v_fee := proxy_customs(v_sub, v_ship, v_cur);                -- 통관·관세 구간제

  insert into proxy_orders (user_id, currency, subtotal, intl_shipping, service_fee, total, rate, payment_method,
      ship_name, ship_phone, ship_postal, ship_address, ship_note)
    values (v_uid, v_cur, v_sub, v_ship, v_fee, v_sub + v_ship + v_fee, v_rate, p_method,
      trim(p_ship_name), trim(p_ship_phone), trim(p_ship_postal), trim(p_ship_address), coalesce(p_ship_note, ''))
    returning * into v_o;

  foreach v_id in array v_lines loop
    select * into v_c from cart_items where id = v_id;
    v_note := v_c.note;
    select * into v_item from external_items where id = v_c.external_item_id;
    v_price := cart_line_price(v_item, v_c.variant_id);
    v_vname := case when v_c.variant_id = '' then null else coalesce((select x->>'name' from jsonb_array_elements(v_item.variants) x
      where x->>'id' = v_c.variant_id limit 1), v_c.variant_name) end;
    select * into v_r from proxy_requests where user_id = v_uid and external_item_id = v_c.external_item_id
      and coalesce(variant_id, '') = v_c.variant_id and status = 'requested' and order_id is null limit 1;
    if found then
      update proxy_requests set order_id = v_o.id where id = v_r.id;
    else
      insert into proxy_requests (user_id, external_item_id, note, center, quote_item_price, order_id, variant_id, variant_name)
        values (v_uid, v_c.external_item_id, coalesce(v_note, ''),
          case when v_item.currency = 'JPY' then 'NARITA'::center_code else 'SEOUL'::center_code end,
          v_price, v_o.id, nullif(v_c.variant_id, ''), v_vname);
    end if;
  end loop;

  update profiles set ship_name = trim(p_ship_name), ship_phone = trim(p_ship_phone), ship_postal = trim(p_ship_postal),
    ship_address = trim(p_ship_address), ship_note = coalesce(p_ship_note, '') where id = v_uid;
  return v_o;
end $function$;

-- 운영 정의(md5 a889d4ec…)에서 delete 조건에 옵션 한 줄만 더했다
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
    where r.order_id = v_o.id and c.user_id = v_o.user_id and c.external_item_id = r.external_item_id
      and c.variant_id = coalesce(r.variant_id, ''); -- 0062: 산 옵션 줄만
  return v_o;
end $function$;

-- 운영 정의(md5 6cde69c6…)에서 제목 뒤 옵션 한 줄만 더했다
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
  if coalesce(new.variant_name, '') <> '' then v_title := coalesce(v_title, '') || ' [' || new.variant_name || ']'; end if; -- 0062 옵션
  if new.order_id is not null then select code into v_code from proxy_orders where id = new.order_id; end if;
  perform notify(new.user_id, v_kind, 'proxy', new.id::text,
    jsonb_build_object('title', coalesce(v_title, ''), 'order_id', new.order_id, 'code', v_code));
  return new;
end $function$;

-- 되돌리기: docs/aaa/20-rollback-0062.sql (함수 3개 운영 정의 원복 → 트리거·새 함수 삭제 → 옵션 줄 삭제 뒤 기본키 원복 → 칸 삭제)
