-- 0071 국경 간 직거래 구매자 배송지 (2026-12-11, Ren 「S 추천」 · memory/work/tomo/seller-terms-plan-20261210.md 1번)
-- 지금까지 직거래 결제는 배송지를 묻지 않아 한국 센터(CarryToJ) 배송대행 신청서의 받는 사람 칸을 채울 수 없었다.
-- 1) tx_ship_addresses: 결제 직전 구매자 주소록(addresses)에서 고른 주소의 사본(거래 1건당 1행). 뒤에 주소록을 고쳐도 거래 주소는 그대로.
--    읽기 = 그 거래의 구매자·운영자만. 판매자는 못 본다(판매자는 센터로만 보낸다). 쓰기 = set_tx_address 함수만.
-- 2) set_tx_address(p_tx, p_address): 구매자 본인·결제 대기·국경 간 거래·본인 주소일 때만. 같은 거래에 다시 부르면 덮어쓴다(결제 전 주소 변경).
-- 결제 전 필수 판정은 /api/checkout 이 한다(주소 없으면 결제창을 열지 않음). 돈 함수는 바꾸지 않는다.
set local lock_timeout = '5s';

create table public.tx_ship_addresses (
  tx_id uuid primary key,
  address_id uuid,
  name text not null check (char_length(trim(name)) between 1 and 60),
  phone text not null check (char_length(trim(phone)) between 1 and 30),
  postal text not null check (char_length(trim(postal)) between 1 and 12),
  address text not null check (char_length(trim(address)) between 1 and 300),
  note text not null default '' check (char_length(note) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tx_ship_addresses_tx_id_fkey foreign key (tx_id) references public.transactions(id) on delete cascade
);
alter table public.tx_ship_addresses enable row level security;
revoke all on public.tx_ship_addresses from anon, authenticated;
grant select on public.tx_ship_addresses to authenticated;
create policy "tx ship address: buyer or admin reads" on public.tx_ship_addresses for select to authenticated
  using (is_admin_user() or exists (select 1 from public.transactions t where t.id = tx_id and t.buyer_id = auth.uid()));

create or replace function public.set_tx_address(p_tx uuid, p_address uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_t transactions; v_a addresses;
begin
  if v_uid is null then raise exception 'unauthorized'; end if;
  select * into v_t from transactions where id = p_tx for update;
  if v_t.id is null or v_t.buyer_id is distinct from v_uid then raise exception 'tx not found'; end if;
  if v_t.status <> 'pending_payment' then raise exception 'tx not payable'; end if;
  if not v_t.is_cross_border then raise exception 'not cross border'; end if;
  select * into v_a from addresses where id = p_address and user_id = v_uid;
  if v_a.id is null then raise exception 'address not found'; end if;
  insert into tx_ship_addresses (tx_id, address_id, name, phone, postal, address, note)
    values (p_tx, v_a.id, v_a.name, v_a.phone, v_a.postal, v_a.address, v_a.note)
    on conflict (tx_id) do update set address_id = excluded.address_id, name = excluded.name, phone = excluded.phone,
      postal = excluded.postal, address = excluded.address, note = excluded.note, updated_at = now();
end $$;
revoke all on function public.set_tx_address(uuid, uuid) from public, anon;
grant execute on function public.set_tx_address(uuid, uuid) to authenticated;

-- ── 되돌리기 ──
-- drop function if exists public.set_tx_address(uuid, uuid); drop table if exists public.tx_ship_addresses;
