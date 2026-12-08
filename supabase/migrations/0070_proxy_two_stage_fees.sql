-- 0070 일본 마켓 구매대행 2단계 결제(Ren 12/08 「요금 ㄱ」, 에어쉽과 같은 요금)
-- 1차(주문 때) = 상품가. 2차(일본 센터 입고·무게 측정 뒤) = 구매대행료 ¥300/품목 + 송금 수수료(판매처 묶음 ¥25,000 미만 ¥180, 이상 ¥250)
--   + 국제배송비(일본 항공 구간 고객가) + 기타(착불 송료 등). 숫자는 lib/proxy-fees.ts(에어쉽 대조: scripts/check-airship-fees.mjs).
-- 대상: 한국 고객(원화)이 일본 마켓 상품만 담은 주문 → proxy_orders.fee_model = 'v2'. 이 마이그레이션 전 주문·일본 고객 주문은 'v1'(옛 정액, 그대로).
-- 2차 미결제 v2 주문은 국제 발송·송장·대행사 2차결제 기록을 DB가 거절한다(에어쉽 「송장은 2차 결제 뒤」).
-- 적용 전 운영 md5: create_proxy_order 35040302071597f7c553c5a4bb5690a5 (나머지 함수·트리거는 새로 만든다)
-- 되돌리기: 맨 아래 주석.
set local lock_timeout = '5s';

-- ① 주문 칸 -------------------------------------------------------------------
alter table public.proxy_orders
  add column if not exists fee_model text not null default 'v1' check (fee_model in ('v1', 'v2')),
  add column if not exists settle_status text not null default 'none' check (settle_status in ('none', 'billed', 'paid')),
  add column if not exists settle_weight_g integer check (settle_weight_g is null or settle_weight_g > 0),
  add column if not exists settle_purchase_jpy integer check (settle_purchase_jpy is null or settle_purchase_jpy >= 0),
  add column if not exists settle_remit_jpy integer check (settle_remit_jpy is null or settle_remit_jpy >= 0),
  add column if not exists settle_ship_jpy integer check (settle_ship_jpy is null or settle_ship_jpy >= 0),
  add column if not exists settle_etc_jpy integer check (settle_etc_jpy is null or settle_etc_jpy >= 0),
  add column if not exists settle_total_jpy integer check (settle_total_jpy is null or settle_total_jpy > 0),
  add column if not exists settle_note text check (settle_note is null or char_length(settle_note) <= 300),
  add column if not exists settle_billed_at timestamptz,
  add column if not exists settle_session_id text unique,
  add column if not exists settle_payment_intent_id text unique,
  add column if not exists settle_paid_krw integer,
  add column if not exists settle_paid_at timestamptz;
create index if not exists proxy_orders_settle_billed on public.proxy_orders (settle_billed_at) where settle_status = 'billed';

-- ② 주문 생성: 운영 정의(md5 35040302…)에서 v2 판정·1차 금액만 바꿨다 ------------------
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
  v_two boolean; -- 0070: 한국 고객의 일본 마켓 주문 = 2단계(1차 상품가, 2차 입고 뒤 대행료·송금료·국제배송비)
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
    v_two := coalesce(v_two, true) and v_cur = 'KRW' and v_item.currency = 'JPY';
  end loop;
  -- 0070: 2단계 주문은 1차에 국제배송비·통관 수수료가 없다(2차 결제에서 무게대로). 그 밖(일본 고객 등)은 옛 정액 그대로
  v_ship := case when v_two then 0 when v_cur = 'KRW' then 8000 else 900 end;   -- 주문당 1회 (묶음). lib/fees.ts 상수와 동일
  v_fee := case when v_two then 0 else proxy_customs(v_sub, v_ship, v_cur) end;  -- 통관·관세 구간제

  insert into proxy_orders (fee_model, user_id, currency, subtotal, intl_shipping, service_fee, total, rate, payment_method,
      ship_name, ship_phone, ship_postal, ship_address, ship_note)
    values (case when v_two then 'v2' else 'v1' end, v_uid, v_cur, v_sub, v_ship, v_fee, v_sub + v_ship + v_fee, v_rate, p_method,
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

-- ③ 2차 청구(어드민). 금액은 화면이 lib/proxy-fees.ts 로 미리 채우고 운영자가 고칠 수 있다. 결제 금액은 이 기록만 쓴다(고객 화면 값 안 씀)
create or replace function public.admin_bill_proxy_settlement(p_order_id uuid, p_weight_g integer, p_purchase_jpy integer,
    p_remit_jpy integer, p_ship_jpy integer, p_etc_jpy integer default 0, p_note text default '')
  returns proxy_orders language plpgsql security definer set search_path = public as $$
declare v_o proxy_orders; v_total int; v_first boolean;
begin
  if not is_admin_user() then raise exception 'admin only'; end if;
  if p_weight_g is null or p_weight_g <= 0 then raise exception 'weight required'; end if;
  if coalesce(p_purchase_jpy, -1) < 0 or coalesce(p_remit_jpy, -1) < 0 or coalesce(p_ship_jpy, -1) < 0 or coalesce(p_etc_jpy, 0) < 0 then
    raise exception 'invalid amount';
  end if;
  v_total := p_purchase_jpy + p_remit_jpy + p_ship_jpy + coalesce(p_etc_jpy, 0);
  if v_total <= 0 then raise exception 'invalid amount'; end if;
  select * into v_o from proxy_orders where id = p_order_id for update;
  if v_o.id is null then raise exception 'not found'; end if;
  if v_o.fee_model <> 'v2' then raise exception 'old fee order: 옛 요금 주문은 2차 결제가 없어요'; end if;
  if v_o.status <> 'paid' then raise exception 'order not paid'; end if;
  if v_o.settle_status = 'paid' then raise exception 'settlement already paid'; end if;
  if not exists (select 1 from proxy_requests where order_id = p_order_id and status <> 'cancelled') then raise exception 'no live items'; end if;
  if exists (select 1 from proxy_requests where order_id = p_order_id and status not in ('center_received', 'cancelled')) then
    raise exception 'items not all at center: 모든 상품이 일본 센터 도착 상태여야 해요';
  end if;
  v_first := v_o.settle_status = 'none' or v_o.settle_total_jpy is distinct from v_total;
  update proxy_orders set settle_status = 'billed', settle_weight_g = p_weight_g, settle_purchase_jpy = p_purchase_jpy,
      settle_remit_jpy = p_remit_jpy, settle_ship_jpy = p_ship_jpy, settle_etc_jpy = coalesce(p_etc_jpy, 0), settle_total_jpy = v_total,
      settle_note = nullif(left(trim(coalesce(p_note, '')), 300), ''), settle_billed_at = now(),
      settle_session_id = null   -- 금액을 고치면 열려 있던 결제창은 확정되지 않는다(결제되면 자동 환불)
    where id = p_order_id returning * into v_o;
  if v_first then
    perform notify(v_o.user_id, 'proxy_settle_due', 'proxy_order', v_o.id::text,
      jsonb_build_object('order_id', v_o.id, 'code', v_o.code, 'total_jpy', v_total));
  end if;
  perform log_admin_action('proxy_settle_bill', 'proxy_order', p_order_id::text, jsonb_build_object('weight_g', p_weight_g,
    'purchase_jpy', p_purchase_jpy, 'remit_jpy', p_remit_jpy, 'ship_jpy', p_ship_jpy, 'etc_jpy', coalesce(p_etc_jpy, 0), 'total_jpy', v_total, 'note', p_note));
  return v_o;
end $$;
revoke all on function public.admin_bill_proxy_settlement(uuid, integer, integer, integer, integer, integer, text) from public, anon;
grant execute on function public.admin_bill_proxy_settlement(uuid, integer, integer, integer, integer, integer, text) to authenticated;

-- ④ 2차 결제 확정(서버 전용, lib/stripe-settle). 같은 결제창·청구 상태일 때만. 이미 이 결제로 확정됐으면 그대로 돌려준다(멱등)
create or replace function public.mark_proxy_settlement_paid(p_order_id uuid, p_session_id text, p_payment_intent_id text, p_paid_krw integer)
  returns proxy_orders language plpgsql security definer set search_path = public as $$
declare v_o proxy_orders;
begin
  update proxy_orders set settle_status = 'paid', settle_payment_intent_id = p_payment_intent_id, settle_paid_krw = p_paid_krw, settle_paid_at = now()
    where id = p_order_id and settle_session_id = p_session_id and settle_status = 'billed' returning * into v_o;
  if not found then select * into v_o from proxy_orders where id = p_order_id; end if;
  return v_o;
end $$;
revoke all on function public.mark_proxy_settlement_paid(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.mark_proxy_settlement_paid(uuid, text, text, integer) to service_role;

-- ⑤ 2차 미결제면 발송 막기: 국제 발송·배달·완료 상태와 국제 송장은 2차 결제 뒤에만
create or replace function public.proxy_settle_ship_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.order_id is null then return new; end if;
  if (new.status in ('shipped_international', 'delivered', 'completed') and new.status is distinct from old.status)
     or (new.intl_tracking is not null and new.intl_tracking is distinct from old.intl_tracking) then
    if exists (select 1 from proxy_orders o where o.id = new.order_id and o.fee_model = 'v2' and o.settle_status <> 'paid') then
      raise exception 'settlement unpaid: 2차 결제(국제배송비) 확인 뒤에 발송·송장 입력할 수 있어요';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.proxy_settle_ship_guard() from public, anon, authenticated;
drop trigger if exists proxy_requests_settle_ship_guard on public.proxy_requests;
create trigger proxy_requests_settle_ship_guard before update of status, intl_tracking on public.proxy_requests
  for each row execute function public.proxy_settle_ship_guard();

-- 대행사 2차결제·송장 기록도 고객 2차 결제 뒤에만(우리 돈이 먼저 나가지 않게)
create or replace function public.proxy_agency_ship_settle_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (new.paid2_krw is not null or new.intl_tracking is not null)
     and exists (select 1 from proxy_orders o where o.id = new.order_id and o.fee_model = 'v2' and o.settle_status <> 'paid') then
    raise exception 'settlement unpaid: 고객 2차 결제 확인 뒤에 대행사 2차결제·송장을 기록할 수 있어요';
  end if;
  return new;
end $$;
revoke all on function public.proxy_agency_ship_settle_guard() from public, anon, authenticated;
drop trigger if exists proxy_agency_shipments_settle_guard on public.proxy_agency_shipments;
create trigger proxy_agency_shipments_settle_guard before insert or update on public.proxy_agency_shipments
  for each row execute function public.proxy_agency_ship_settle_guard();

-- 되돌리기(코드 되돌린 뒤):
--   create_proxy_order 를 0062 정의(운영 md5 35040302…)로 다시 만든다.
--   drop trigger proxy_requests_settle_ship_guard on proxy_requests; drop trigger proxy_agency_shipments_settle_guard on proxy_agency_shipments;
--   drop function admin_bill_proxy_settlement(uuid,integer,integer,integer,integer,integer,text), mark_proxy_settlement_paid(uuid,text,text,integer),
--     proxy_settle_ship_guard(), proxy_agency_ship_settle_guard();
--   칸(fee_model·settle_*)은 v2 주문이 있으면 지우지 않는다(돈 기록).
