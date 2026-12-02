-- 0058 거래가 있는 상품의 상태 직접 변경 차단 (2026-11-28)
-- 판매자가 버튼·콘솔로 listings.status 를 직접 바꿔(예약중→판매중 등) 결제된 상품을 다시 파는 사고를 막는다.
-- 막는 조건: 취소가 아닌 거래(transactions)가 하나라도 있는 상품 + 실행 역할이 authenticated(클라이언트 직접 update).
-- 서버 함수(security definer)는 current_user 가 소유자라 통과하고, service_role 도 통과한다. 그래서 이 함수는 security invoker 로 둔다.
-- 삭제는 transactions.listing_id FK(no action)가 이미 막는다.
create or replace function guard_listing_tx_status() returns trigger
  language plpgsql set search_path = public as $$
begin
  if new.status is distinct from old.status and current_user = 'authenticated'
     and exists (select 1 from transactions t where t.listing_id = old.id and t.status <> 'cancelled') then
    raise exception 'listing has transaction';
  end if;
  return new;
end $$;
revoke all on function guard_listing_tx_status() from public, anon, authenticated;

drop trigger if exists listings_tx_status_guard on listings;
create trigger listings_tx_status_guard before update of status on listings
  for each row execute function guard_listing_tx_status();

-- 되돌리기:
-- drop trigger if exists listings_tx_status_guard on listings; drop function if exists guard_listing_tx_status();
