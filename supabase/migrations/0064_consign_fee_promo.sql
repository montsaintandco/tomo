-- 0064 위탁 판매 신청 · 판매 수수료 0% 기간 설정 (2026-12-07, Ren 「토모 전부 ㄱ」 1단계 준비 6b·6c)
-- 1) consign_requests: 판매자가 한국 센터(center_addresses SEOUL)로 물건을 보내면 센터가 사진·등록을 맡는 「위탁 판매」 신청.
--    수수료·정산 규칙은 새로 만들지 않는다(신청 정보만). 회원이 넣고(본인 행만), 운영자가 상태·메모만 바꾼다(열 단위 권한).
--    상자 매칭 = 받는 사람 뒤 괄호에 신청 번호(CS000001) — 거래(TX…)와 같은 방식(lib/inspection centerShipLines).
-- 2) fee_promo: 판매 수수료 0% 기간(한 행). 지금은 「표시 전용」이다 — 실제 수수료는 start_transaction 의 floor(price*0.10)
--    → transactions.platform_fee → credit_sale_on_complete 그대로다. 켜기 전에 계산 경로를 바꿔야 한다(기본 꺼짐).
-- 새 RPC 없음(표 + RLS). 운영자 쓰기는 0041 log_ops_write 가 활동 기록에 남긴다.
set local lock_timeout = '5s';

create sequence if not exists public.consign_seq;

create table public.consign_requests (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default ('CS' || lpad(nextval('public.consign_seq')::text, 6, '0')),
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  contact text not null check (char_length(btrim(contact)) between 3 and 100),
  item_desc text not null check (char_length(btrim(item_desc)) between 2 and 1000),
  qty int not null default 1 check (qty between 1 and 999),
  expected_price int check (expected_price is null or expected_price between 0 and 100000000),
  currency text not null default 'KRW' check (currency in ('KRW', 'JPY')),
  ship_date date,
  status text not null default 'requested' check (status in ('requested', 'received', 'listed', 'returned', 'cancelled')),
  admin_note text check (admin_note is null or char_length(admin_note) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index consign_requests_user_idx on public.consign_requests (user_id, created_at desc);
create index consign_requests_status_idx on public.consign_requests (status, created_at desc);

alter table public.consign_requests enable row level security;
revoke all on public.consign_requests from anon, authenticated;
grant select on public.consign_requests to authenticated;
grant insert (contact, item_desc, qty, expected_price, currency, ship_date) on public.consign_requests to authenticated;
grant update (status, admin_note, updated_at) on public.consign_requests to authenticated;
grant usage on sequence public.consign_seq to authenticated;
create policy "consign: own or admin read" on public.consign_requests for select to authenticated
  using (user_id = auth.uid() or is_admin_user());
create policy "consign: own insert" on public.consign_requests for insert to authenticated
  with check (user_id = auth.uid());
create policy "consign: suspended cannot" on public.consign_requests as restrictive for insert to authenticated
  with check (not is_suspended());
create policy "consign: admin updates" on public.consign_requests for update to authenticated
  using (is_admin_user()) with check (is_admin_user());
create trigger consign_requests_ops_log after update on public.consign_requests for each row execute function log_ops_write();

create table public.fee_promo (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  starts_at timestamptz,
  ends_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint fee_promo_window check (not enabled or (starts_at is not null and ends_at is not null and ends_at > starts_at))
);
insert into public.fee_promo (id, enabled) values (true, false) on conflict do nothing;
alter table public.fee_promo enable row level security;
revoke all on public.fee_promo from anon, authenticated;
grant select on public.fee_promo to anon, authenticated;
grant update (enabled, starts_at, ends_at, updated_at) on public.fee_promo to authenticated;
create policy "fee promo: public read" on public.fee_promo for select using (true);
create policy "fee promo: admin updates" on public.fee_promo for update to authenticated
  using (is_admin_user()) with check (is_admin_user());
create trigger fee_promo_ops_log after update on public.fee_promo for each row execute function log_ops_write();

-- ── 되돌리기 ──
-- drop table if exists public.fee_promo; drop table if exists public.consign_requests; drop sequence if exists public.consign_seq;
