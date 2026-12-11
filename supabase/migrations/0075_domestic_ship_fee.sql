-- 0075 국내 택배비 정액(판매자 → 한국 센터, 일본 구매자 부담) 칸·계산 (2026-12-11, Ren 12/10 T1 ① · 12/11 S1 가·S2 가, seller-terms-plan 5번)
-- 금액은 CarryToJ 답 대기라 기능은 꺼 둔다: intl_ship_settings.domestic_fee_krw = null(기본) → 정액 0 = 지금과 같다(구매자 표시가·결제 금액 변화 없음, 결제 막지 않음).
-- 켜는 법(금액 확정 뒤, SQL 한 줄): update intl_ship_settings set domestic_fee_krw = 4000, updated_at = now() where route = 'KR_JP';
--   켠 뒤 새로 만든 한국 → 일본 국경 간 거래부터 transactions.domestic_ship_fee 에 찍힌다(이미 만든 거래는 그대로). 끄기 = null.
-- 결제 금액(tx_charge_base) = 상품가 + 국제배송비 + 국내 택배비 + 통관 예치금. 전액 환불(tx_refundable)도 같은 식. 판매자 정산 = 상품가 − 수수료 − 실측 초과 + 국내 택배비.
-- 함수 본문은 운영 현재 정의에서 고쳤다. 적용 전 md5: start_transaction a12b5139… start_auction_transaction baa0328b… tx_charge_base 8c027861…
--   credit_sale_on_complete 06261150… listing_quote f394d388… (전체는 커밋 메시지)
set local lock_timeout = '5s';

alter table public.intl_ship_settings add column if not exists domestic_fee_krw integer
  check (domestic_fee_krw is null or domestic_fee_krw between 0 and 20000);
alter table public.transactions add column if not exists domestic_ship_fee integer not null default 0 check (domestic_ship_fee >= 0);

create or replace function public.direct_domestic_fee(p_country country_code, p_currency currency_code) returns integer
language sql stable security definer set search_path = public as $$
  select case when p_country = 'KR' and p_currency = 'KRW'
              then coalesce((select domestic_fee_krw from intl_ship_settings where route = 'KR_JP'), 0) else 0 end
$$;
revoke all on function public.direct_domestic_fee(country_code, currency_code) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.tx_charge_base(t transactions)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select t.item_price + case when t.is_cross_border then t.intl_shipping_fee + coalesce(t.domestic_ship_fee, 0) else 0 end + t.customs_deposit
$function$;

CREATE OR REPLACE FUNCTION public.start_transaction(p_listing_id uuid, p_intl_shipping_fee integer DEFAULT 0, p_meetup boolean DEFAULT false)
 RETURNS transactions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_l listings; v_uid uuid := auth.uid(); v_buyer_country country_code;
  v_cross boolean; v_center center_code; v_tx transactions; v_fee int := 0; v_dep int := 0; v_dom int := 0;
begin
  if v_uid is null then raise exception 'unauthorized'; end if;
  if coalesce(p_intl_shipping_fee, 0) < 0 then raise exception 'invalid shipping fee'; end if;
  perform release_stale_reservations();

  select * into v_l from listings where id = p_listing_id;
  if v_l is null then raise exception 'listing not found'; end if;
  if v_l.sale_type = 'auction' then raise exception 'auction listing'; end if;   -- 0046
  if v_l.seller_id = v_uid then raise exception 'cannot buy own listing'; end if;
  if p_meetup and v_l.trade_method not in ('direct','both') then raise exception 'listing is shipping only'; end if;

  select country into v_buyer_country from profiles where id = v_uid;
  v_cross := (not p_meetup) and v_l.cross_border_enabled and v_l.country <> v_buyer_country;
  v_center := case when v_cross then (case v_l.country when 'JP' then 'NARITA'::center_code else 'SEOUL'::center_code end) else null end;
  if v_cross then
    -- 0057: 화면 값 대신 서버 표. 한국 상품 = 무게 구간표(무게 없으면 결제 안 됨), 일본 상품 = 정액
    v_fee := direct_intl_fee(v_l.country, v_l.currency, v_l.ship_weight_kg);
    if v_fee is null then raise exception 'ship weight required'; end if;
    v_dep := direct_customs_deposit(v_l.country, v_l.currency, v_l.price);
    v_dom := direct_domestic_fee(v_l.country, v_l.currency);   -- 0075 국내 택배비 정액(꺼져 있으면 0)
  end if;

  update listings set status = 'reserved', reserved_at = now()
    where id = p_listing_id and status = 'active' and sale_type = 'fixed';
  if not found then raise exception 'listing not available'; end if;

  insert into transactions (
    listing_id, buyer_id, seller_id, status, is_cross_border, center, meetup,
    item_price, intl_shipping_fee, platform_fee, currency, customs_deposit, ship_weight_kg, domestic_ship_fee)
  values (
    p_listing_id, v_uid, v_l.seller_id, 'pending_payment', v_cross, v_center, p_meetup,
    v_l.price, v_fee, platform_fee_for(v_l.price) /* 0072 수수료 0% 기간 */, v_l.currency, v_dep,
    case when v_cross and v_l.country = 'KR' then v_l.ship_weight_kg end, v_dom)
  returning * into v_tx;
  return v_tx;
end $function$
;

CREATE OR REPLACE FUNCTION public.start_auction_transaction(p_auction uuid)
 RETURNS transactions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_uid uuid := auth.uid(); v_a auctions; v_l listings; v_tx transactions; v_country country_code;
  v_cross boolean; v_center center_code; v_fee int := 0; v_dep int := 0; v_dom int := 0;
begin
  if v_uid is null then raise exception 'unauthorized'; end if;
  perform release_stale_reservations();
  select * into v_a from auctions where id = p_auction for update;   -- 같은 낙찰의 거래 열기를 한 줄로
  if v_a.id is null then raise exception 'auction not found'; end if;
  if v_a.winner_id is distinct from v_uid then raise exception 'not winner'; end if;
  if v_a.status <> 'awaiting_payment' then raise exception 'auction not payable'; end if;
  -- 이미 열린 결제 대기 거래가 있으면 그것을 돌려준다(결제창 재사용은 /api/checkout 규칙)
  select * into v_tx from transactions
    where listing_id = v_a.listing_id and buyer_id = v_uid and status = 'pending_payment' and created_at >= v_a.closed_at
    order by created_at desc limit 1;
  if found then return v_tx; end if;
  if clock_timestamp() >= v_a.pay_due_at then raise exception 'payment window closed'; end if;
  if exists (select 1 from transactions where listing_id = v_a.listing_id and status not in ('cancelled', 'completed')) then
    raise exception 'listing not available';
  end if;
  select * into v_l from listings where id = v_a.listing_id for update;
  if v_l.status <> 'reserved' then raise exception 'listing not available'; end if;

  select country into v_country from profiles where id = v_uid;
  v_cross := v_l.cross_border_enabled and v_l.country <> v_country;
  v_center := case when v_cross then (case v_l.country when 'JP' then 'NARITA'::center_code else 'SEOUL'::center_code end) else null end;
  if v_cross then   -- 0057: start_transaction 과 같은 표
    v_fee := direct_intl_fee(v_l.country, v_a.currency, v_l.ship_weight_kg);
    if v_fee is null then raise exception 'ship weight required'; end if;
    v_dep := direct_customs_deposit(v_l.country, v_a.currency, v_a.final_price);
    v_dom := direct_domestic_fee(v_l.country, v_a.currency);   -- 0075
  end if;
  insert into transactions (listing_id, buyer_id, seller_id, status, is_cross_border, center, meetup,
      item_price, intl_shipping_fee, platform_fee, currency, customs_deposit, ship_weight_kg, domestic_ship_fee)
    values (v_a.listing_id, v_uid, v_a.seller_id, 'pending_payment', v_cross, v_center, false,
      v_a.final_price, v_fee, platform_fee_for(v_a.final_price) /* 0072 수수료 0% 기간 */, v_a.currency, v_dep,
      case when v_cross and v_l.country = 'KR' then v_l.ship_weight_kg end, v_dom)
    returning * into v_tx;

  perform set_config('tomo.auction', '1', true);
  update listings set reserved_at = now() where id = v_a.listing_id;
  update auctions set tx_id = v_tx.id where id = p_auction;
  perform set_config('tomo.auction', '', true);
  return v_tx;
end $function$
;

CREATE OR REPLACE FUNCTION public.credit_sale_on_complete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_amount int := new.item_price - new.platform_fee - coalesce(new.ship_overage, 0) + coalesce(new.domestic_ship_fee, 0);   -- 0075: 구매자가 낸 국내 택배비 정액은 판매자에게
begin
  if new.status = 'completed' and old.status is distinct from 'completed'
     and new.stripe_payment_intent_id is not null and v_amount > 0 then
    insert into seller_ledger (user_id, currency, amount, kind, transaction_id, memo)
      values (new.seller_id, new.currency, v_amount, 'sale', new.id,
        case when coalesce(new.ship_overage, 0) > 0 then '실측 무게 초과 배송비 ' || new.ship_overage || ' 차감' else '' end)
      on conflict (transaction_id) where kind = 'sale' do nothing;
  end if;
  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.listing_quote(p_listing uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'intl_fee', direct_intl_fee(l.country, l.currency, l.ship_weight_kg),
    'customs_min', case when l.country = 'KR' and l.currency = 'KRW' then customs_min_krw() end,
    'weight_kg', l.ship_weight_kg,
    'domestic_fee', case when l.cross_border_enabled then direct_domestic_fee(l.country, l.currency) else 0 end)   -- 0075
  from listings l where l.id = p_listing
$function$
;

-- ── 되돌리기 ──
-- update intl_ship_settings set domestic_fee_krw = null;  (이것만으로 새 거래 정액 0)
-- 완전히: 위 5개 함수를 0072·0057 정의(md5 위)로 다시, drop function direct_domestic_fee(country_code, currency_code). 칸은 남겨도 무해.
