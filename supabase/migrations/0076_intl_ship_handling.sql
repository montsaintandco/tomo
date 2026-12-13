-- 0076 한국→일본 국제배송비에 CarryToJ 3PL 처리비 포함 (Ren 2026-12-13 「TOMO 부가 ㄱ」, 에어쉽 커밋 dd7fbf86 과 같은 방식)
-- 고객 금액 = ceil((해상 운임 원가 + 처리비) × 가산율 / 10) × 10. 처리비 = 기본입고 + 기본 포장 + 출고비 + B2C 수출신고(ACE).
-- 숫자 출처: 에어쉽 src/lib/kr-carryto-brackets.ts KR_CARRYTO_FEES·krHandlingCost (대조: node scripts/check-airship-fees.mjs).
-- 처리비 경계(3·5·6·10kg)는 운임 구간 경계와 같아 구간 최대 무게로 계산해도 같다. TOMO 거래 1건 = 소포 1개라 합포장 가산은 없다.
-- 소급 없음: 이미 만든 거래의 transactions.intl_shipping_fee 는 그대로. 새로 여는 결제·견적·판매 폼부터 적용(모두 아래 두 함수를 쓴다).
-- 적용 전 md5(pg_get_functiondef): intl_ship_fee_krw c5202a4c8829f753d1bd84b97da188e2 · intl_ship_bands 8cf5a0a708113e364c2cdbda498a52a0

-- 처리비(원, 원가). 운영자 전용 정보라 고객 역할에는 실행 권한을 주지 않는다(아래 두 함수는 security definer 로 부른다)
create function public.intl_ship_handling_krw(p_kg numeric) returns int
language sql immutable set search_path = public as $$
  select (case when p_kg <= 3 then 550 when p_kg <= 6 then 990 when p_kg <= 10 then 1430 else 2200 end)  -- inbound 기본입고
       + (case when p_kg <= 5 then 990 when p_kg <= 10 then 1100 else 3300 end)                         -- packing 기본 포장
       + (case when p_kg <= 3 then 220 when p_kg <= 10 then 330 else 550 end)                           -- outbound 출고비
       + 220                                                                                            -- exportDecl 수출신고
$$;
revoke all on function public.intl_ship_handling_krw(numeric) from public, anon, authenticated;
grant execute on function public.intl_ship_handling_krw(numeric) to service_role;

create or replace function public.intl_ship_fee_krw(p_kg numeric) returns int
language sql stable security definer set search_path = public as $$
  select (ceil((r.cost_krw + intl_ship_handling_krw(r.max_kg)) * s.markup / 10) * 10)::int
  from intl_ship_rates r join intl_ship_settings s on s.route = r.route
  where r.route = 'KR_JP' and p_kg > 0 and r.max_kg >= p_kg
  order by r.max_kg limit 1
$$;

create or replace function public.intl_ship_bands() returns table (max_kg numeric, fee_krw int)
language sql stable security definer set search_path = public as $$
  select r.max_kg, (ceil((r.cost_krw + intl_ship_handling_krw(r.max_kg)) * s.markup / 10) * 10)::int
  from intl_ship_rates r join intl_ship_settings s on s.route = r.route
  where r.route = 'KR_JP' order by r.max_kg
$$;

-- create or replace 는 권한을 유지하지만 0057 과 같게 다시 적어 둔다
grant execute on function public.intl_ship_fee_krw(numeric), public.intl_ship_bands() to anon, authenticated, service_role;

-- 되돌리기: 두 함수를 0057 본문(r.cost_krw * s.markup)으로 create or replace 하고 drop function public.intl_ship_handling_krw(numeric);
