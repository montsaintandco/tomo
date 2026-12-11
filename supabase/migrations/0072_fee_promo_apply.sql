-- 0072 판매 수수료 0% 기간 실제 적용 (2026-12-11, Ren 12/10 T1 ④ · 12/11 「S 추천」, seller-terms-plan 2번)
-- 0064 fee_promo 는 표시 전용이었다. 이제 거래를 만드는 순간(start_transaction·start_auction_transaction) fee_promo 가 켜져 있고
-- 기간 안(starts_at ≤ now() < ends_at)이면 platform_fee = 0. 기간 밖이면 기존 floor(price*0.10). 정산(credit_sale_on_complete)은
-- 원래 transactions.platform_fee 를 쓰므로 바꾸지 않는다. 이미 만든 거래의 수수료는 그대로(기준 = 거래 생성 시각).
-- 함수 본문은 운영 현재 정의(pg_get_functiondef)에서 수수료 한 줄씩만 바꿨다.
--   적용 전 md5: start_transaction f2147615f6015f118a3cfa0fee5f7603 · start_auction_transaction 3da7a7947b427713a3f791011602e309
-- 기간: 2026-12-11 적용 시각 ~ 2027-03-11 00:00 KST(= 2027-03-10 15:00 UTC, 끝 시각은 포함하지 않음).
set local lock_timeout = '5s';

create or replace function public.platform_fee_for(p_price integer) returns integer
language sql stable security definer set search_path = public as $$
  select case when exists (select 1 from fee_promo where enabled and starts_at <= now() and now() < ends_at)
              then 0 else floor(coalesce(p_price, 0) * 0.10)::int end
$$;
revoke all on function public.platform_fee_for(integer) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.start_transaction(p_listing_id uuid, p_intl_shipping_fee integer DEFAULT 0, p_meetup boolean DEFAULT false)
 RETURNS transactions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_l listings; v_uid uuid := auth.uid(); v_buyer_country country_code;
  v_cross boolean; v_center center_code; v_tx transactions; v_fee int := 0; v_dep int := 0;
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
  end if;

  update listings set status = 'reserved', reserved_at = now()
    where id = p_listing_id and status = 'active' and sale_type = 'fixed';
  if not found then raise exception 'listing not available'; end if;

  insert into transactions (
    listing_id, buyer_id, seller_id, status, is_cross_border, center, meetup,
    item_price, intl_shipping_fee, platform_fee, currency, customs_deposit, ship_weight_kg)
  values (
    p_listing_id, v_uid, v_l.seller_id, 'pending_payment', v_cross, v_center, p_meetup,
    v_l.price, v_fee, platform_fee_for(v_l.price) /* 0072 수수료 0% 기간 */, v_l.currency, v_dep,
    case when v_cross and v_l.country = 'KR' then v_l.ship_weight_kg end)
  returning * into v_tx;
  return v_tx;
end $function$;

CREATE OR REPLACE FUNCTION public.start_auction_transaction(p_auction uuid)
 RETURNS transactions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_uid uuid := auth.uid(); v_a auctions; v_l listings; v_tx transactions; v_country country_code;
  v_cross boolean; v_center center_code; v_fee int := 0; v_dep int := 0;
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
  end if;
  insert into transactions (listing_id, buyer_id, seller_id, status, is_cross_border, center, meetup,
      item_price, intl_shipping_fee, platform_fee, currency, customs_deposit, ship_weight_kg)
    values (v_a.listing_id, v_uid, v_a.seller_id, 'pending_payment', v_cross, v_center, false,
      v_a.final_price, v_fee, platform_fee_for(v_a.final_price) /* 0072 수수료 0% 기간 */, v_a.currency, v_dep,
      case when v_cross and v_l.country = 'KR' then v_l.ship_weight_kg end)
    returning * into v_tx;

  perform set_config('tomo.auction', '1', true);
  update listings set reserved_at = now() where id = v_a.listing_id;
  update auctions set tx_id = v_tx.id where id = p_auction;
  perform set_config('tomo.auction', '', true);
  return v_tx;
end $function$;

update public.fee_promo set enabled = true, starts_at = coalesce(starts_at, now()), ends_at = '2027-03-10 15:00:00+00', updated_at = now() where id;

-- ── 되돌리기 ──
-- update fee_promo set enabled = false where id;  (함수는 그대로 두어도 기간 밖이면 10%)
-- 완전히 되돌리려면 start_transaction·start_auction_transaction 을 0057 정의(md5 위)로 다시 만들고 drop function platform_fee_for(integer);
