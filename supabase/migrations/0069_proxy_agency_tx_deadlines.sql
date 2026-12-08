-- 0069 일본 마켓 대행 주문 = 대행사(재팬비즈·쇼핑월드) 구매 기록 · 직거래 기한(발송 기한 넘김·자동 배송 완료) · 해외 판매 착불 금지 (2026-12-08, Ren 결정 R1~R7·D1~D3 「추천」)
-- 설계: memory/work/tomo/purchase-route-design-20261207.md 2장·3장·7.1 P1. 0067 번호는 쓰지 않았다(레포·운영 어디에도 없음, 0066 다음 0068 로 건너뜀).
-- 돈 함수(create_proxy_order·mark_*_paid·환불·정산·수수료 10%·fee_promo)는 바꾸지 않는다.
--  A. proxy_requests 대행 기록 칸 + 배송 묶음 표 + 기록 함수 2개(운영자·운영 API)
--  B. 일본 마켓 항목 paid → purchasing 은 대행 기록(agency_no)이 있어야만(입찰 낙찰 주문 제외)
--  C. 0066 카드 닫기: 일본 항목이 전부 「대행 기록됨 또는 구매 진행 이후·취소」면 proxy.buy_closed
--  D. proxy.agency_due: 결제(proxy.to_buy) 2시간 뒤에도 대행 기록 없는 주문 1회 알림(10분 크론)
--  E. D1 직거래 발송 기한(listings.ship_days) 넘김 → 판매자 알림 + tx.ship_overdue + 어드민 표시(ship_overdue_at)
--  F. D3 발송 뒤 구매자가 「받았어요」를 안 누르면 국내 shipped 7일·국제 shipped_international 14일 뒤 delivered(2일 전 구매자 알림). 환불 대기는 건너뜀(분쟁은 상태가 disputed 라 대상 밖). 그 뒤 기존 7일 자동 확정 그대로
--  G. D2 해외 판매(cross_border_enabled) 상품의 배송비 부담 = 판매자 고정
set local lock_timeout = '5s';

-- ── A ──
alter table public.proxy_requests
  add column if not exists agency text check (agency is null or agency in ('japanbiz', 'shoppingworld')),
  add column if not exists agency_account text check (agency_account is null or char_length(agency_account) <= 100),
  add column if not exists agency_no text check (agency_no is null or agency_no ~ '^(JB|SW)[0-9]{3,12}$'),
  add column if not exists agency_item_jpy integer check (agency_item_jpy is null or agency_item_jpy >= 0),
  add column if not exists agency_ship_jpy integer check (agency_ship_jpy is null or agency_ship_jpy >= 0),
  add column if not exists agency_paid1_krw integer check (agency_paid1_krw is null or agency_paid1_krw >= 0),
  add column if not exists agency_paid1_at timestamptz,
  add column if not exists agency_recorded_at timestamptz;
alter table public.proxy_requests drop constraint if exists proxy_requests_agency_pair;
alter table public.proxy_requests add constraint proxy_requests_agency_pair check ((agency is null) = (agency_no is null)
  and (agency_no is null or (agency = 'japanbiz') = (agency_no like 'JB%')));
create unique index if not exists proxy_requests_agency_no_key on public.proxy_requests (agency, agency_no) where agency_no is not null;

create table if not exists public.proxy_agency_shipments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.proxy_orders(id),
  agency text not null check (agency in ('japanbiz', 'shoppingworld')),
  ship_no text not null check (char_length(ship_no) between 1 and 40),
  request_ids uuid[] not null default '{}',
  paid2_krw integer check (paid2_krw is null or paid2_krw >= 0),
  paid2_at timestamptz,
  intl_tracking text check (intl_tracking is null or char_length(intl_tracking) <= 100),
  weight_g integer check (weight_g is null or weight_g between 1 and 100000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (agency, ship_no)
);
alter table public.proxy_agency_shipments enable row level security;
drop policy if exists proxy_agency_shipments_admin_read on public.proxy_agency_shipments;
create policy proxy_agency_shipments_admin_read on public.proxy_agency_shipments for select to authenticated using (is_admin_user());
revoke all on public.proxy_agency_shipments from anon;
revoke insert, update, delete on public.proxy_agency_shipments from authenticated;

-- 대행 기록: 같은 값으로 다시 부르면 그대로 성공(멱등). 다른 번호가 이미 있으면 거절
create or replace function public.admin_record_agency_purchase(p_id uuid, p_agency text, p_account text, p_no text,
    p_item_jpy integer, p_ship_jpy integer default 0, p_paid1_krw integer default null, p_expected_status proxy_status default 'paid')
  returns proxy_requests language plpgsql security definer set search_path = public as $$
declare v_r proxy_requests; v_src text; v_no text := upper(trim(coalesce(p_no, ''))); v_pre text;
begin
  if not is_admin_user() then raise exception 'admin only'; end if;
  if p_agency is null or p_agency not in ('japanbiz', 'shoppingworld') then raise exception 'agency must be japanbiz or shoppingworld'; end if;
  v_pre := case p_agency when 'japanbiz' then 'JB' else 'SW' end;
  if v_no !~ ('^' || v_pre || '[0-9]{3,12}$') then raise exception 'agency number format: % then digits', v_pre; end if;
  if p_item_jpy is null or p_item_jpy < 0 or coalesce(p_ship_jpy, 0) < 0 or coalesce(p_paid1_krw, 0) < 0 then raise exception 'invalid amount'; end if;
  select * into v_r from proxy_requests where id = p_id for update;
  if v_r.id is null then raise exception 'not found'; end if;
  select source into v_src from external_items where id = v_r.external_item_id;
  if v_src is null or v_src not in ('mercari', 'yahoo_flea', 'yahoo_auction') then raise exception 'not a japan market item'; end if;
  if v_r.agency_no is not null then
    if v_r.agency = p_agency and v_r.agency_no = v_no then return v_r; end if;   -- 같은 기록 다시 저장 = 성공
    raise exception 'agency already recorded (%)', v_r.agency_no;
  end if;
  if v_r.status is distinct from p_expected_status then raise exception 'status changed (now %)', v_r.status; end if;
  if v_r.status <> 'paid' then raise exception 'only paid items'; end if;
  if v_r.cancel_requested_at is not null then raise exception 'customer requested cancel: handle it in 대행 요청 first'; end if;
  if exists (select 1 from proxy_requests where agency = p_agency and agency_no = v_no and id <> p_id) then
    raise exception 'agency number used by another request';
  end if;
  update proxy_requests set agency = p_agency, agency_account = nullif(left(trim(coalesce(p_account, '')), 100), ''), agency_no = v_no,
      agency_item_jpy = p_item_jpy, agency_ship_jpy = coalesce(p_ship_jpy, 0), agency_paid1_krw = p_paid1_krw,
      agency_paid1_at = case when p_paid1_krw is not null then now() end, agency_recorded_at = now()
    where id = p_id returning * into v_r;
  perform log_admin_action('proxy_agency', 'proxy_request', p_id::text, jsonb_build_object('agency', p_agency, 'no', v_no,
    'account', v_r.agency_account, 'item_jpy', p_item_jpy, 'ship_jpy', coalesce(p_ship_jpy, 0), 'paid1_krw', p_paid1_krw, 'order_id', v_r.order_id));
  return v_r;
end $$;
revoke all on function public.admin_record_agency_purchase(uuid, text, text, text, integer, integer, integer, proxy_status) from public, anon;
grant execute on function public.admin_record_agency_purchase(uuid, text, text, text, integer, integer, integer, proxy_status) to authenticated;

-- 배송 묶음(대행사 배송 신청 = 2차결제 단위). (대행사, 신청 번호)로 덮어쓴다
create or replace function public.admin_record_agency_shipment(p_order_id uuid, p_agency text, p_ship_no text, p_request_ids uuid[],
    p_paid2_krw integer default null, p_intl_tracking text default null, p_weight_g integer default null)
  returns proxy_agency_shipments language plpgsql security definer set search_path = public as $$
declare v_s proxy_agency_shipments; v_ids uuid[] := coalesce(p_request_ids, '{}');
begin
  if not is_admin_user() then raise exception 'admin only'; end if;
  if p_agency is null or p_agency not in ('japanbiz', 'shoppingworld') then raise exception 'agency must be japanbiz or shoppingworld'; end if;
  if char_length(trim(coalesce(p_ship_no, ''))) not between 1 and 40 then raise exception 'ship number required'; end if;
  if cardinality(v_ids) = 0 then raise exception 'request ids required'; end if;
  if coalesce(p_paid2_krw, 0) < 0 then raise exception 'invalid amount'; end if;
  if exists (select 1 from unnest(v_ids) x where not exists (select 1 from proxy_requests r where r.id = x and r.order_id = p_order_id and r.agency = p_agency)) then
    raise exception 'requests must belong to the order and have this agency recorded';
  end if;
  insert into proxy_agency_shipments (order_id, agency, ship_no, request_ids, paid2_krw, paid2_at, intl_tracking, weight_g)
  values (p_order_id, p_agency, trim(p_ship_no), v_ids, p_paid2_krw, case when p_paid2_krw is not null then now() end,
          nullif(left(trim(coalesce(p_intl_tracking, '')), 100), ''), p_weight_g)
  on conflict (agency, ship_no) do update set request_ids = excluded.request_ids,
      paid2_krw = coalesce(excluded.paid2_krw, proxy_agency_shipments.paid2_krw),
      paid2_at = coalesce(proxy_agency_shipments.paid2_at, excluded.paid2_at),
      intl_tracking = coalesce(excluded.intl_tracking, proxy_agency_shipments.intl_tracking),
      weight_g = coalesce(excluded.weight_g, proxy_agency_shipments.weight_g), updated_at = now()
    where proxy_agency_shipments.order_id = excluded.order_id
  returning * into v_s;
  if v_s.id is null then raise exception 'ship number used by another order'; end if;
  perform log_admin_action('proxy_agency_shipment', 'proxy_order', p_order_id::text, jsonb_build_object('agency', p_agency, 'ship_no', v_s.ship_no,
    'requests', to_jsonb(v_ids), 'paid2_krw', p_paid2_krw, 'tracking', v_s.intl_tracking, 'weight_g', p_weight_g));
  return v_s;
end $$;
revoke all on function public.admin_record_agency_shipment(uuid, text, text, uuid[], integer, text, integer) from public, anon;
grant execute on function public.admin_record_agency_shipment(uuid, text, text, uuid[], integer, text, integer) to authenticated;

-- ── B ──
create or replace function public.proxy_agency_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.agency_no is null
     and exists (select 1 from external_items e where e.id = new.external_item_id and e.source in ('mercari', 'yahoo_flea', 'yahoo_auction'))
     and not (new.order_id is not null and exists (select 1 from market_bids b where b.order_id = new.order_id)) then
    raise exception 'agency record required: 재팬비즈·쇼핑월드 대행 기록(JB…/SW…)을 먼저 저장하세요';
  end if;
  return new;
end $$;
revoke all on function public.proxy_agency_guard() from public, anon, authenticated;
drop trigger if exists proxy_requests_agency_guard on public.proxy_requests;
create trigger proxy_requests_agency_guard before update of status on public.proxy_requests
  for each row when (old.status = 'paid' and new.status = 'purchasing') execute function public.proxy_agency_guard();

-- ── C (0066 proxy_buy_ops_close 교체. 적용 전 md5 16cdb4f3b00c10a0e0b135580e4d48a6) ──
create or replace function public.proxy_buy_ops_close() returns trigger
  language plpgsql security definer set search_path = public as $$
declare v_code text; v_bought boolean;
begin
  if new.order_id is null or (new.status in ('requested', 'quoted', 'approved', 'paid') and new.agency_no is null) then return null; end if;
  if not exists (select 1 from ops_outbox where dedupe_key = 'proxy.to_buy:' || new.order_id) then return null; end if;
  if exists (select 1 from proxy_requests r join external_items e on e.id = r.external_item_id
              where r.order_id = new.order_id and e.source in ('mercari', 'yahoo_auction', 'yahoo_flea')
                and r.status in ('requested', 'quoted', 'approved', 'paid') and r.agency_no is null) then return null; end if;
  select code into v_code from proxy_orders where id = new.order_id;
  v_bought := exists (select 1 from proxy_requests where order_id = new.order_id
                and (agency_no is not null or status not in ('cancelled', 'requested', 'quoted', 'approved', 'paid')));
  insert into ops_outbox (type, dedupe_key, code, path, target_type, target_id, summary, dead_at, last_error)
  select 'proxy.buy_closed', 'proxy.buy_closed:' || new.order_id, v_code, '/admin/orders?open=' || new.order_id, 'proxy_order',
         new.order_id::text, case when v_bought then '구매 진행' else '취소' end, o.dead_at, o.last_error
    from ops_outbox o where o.dedupe_key = 'proxy.to_buy:' || new.order_id
  on conflict (dedupe_key) do nothing;
  return null;
exception when others then
  raise warning 'proxy_buy_ops_close: %', sqlerrm;
  return null;
end $$;
revoke all on function public.proxy_buy_ops_close() from public, anon, authenticated;
drop trigger if exists proxy_requests_buy_ops_event on public.proxy_requests;
create trigger proxy_requests_buy_ops_event after update of status, agency_no on public.proxy_requests
  for each row when (new.status is distinct from old.status or new.agency_no is distinct from old.agency_no)
  execute function public.proxy_buy_ops_close();

-- ── 이벤트 종류 (0066 28종 + 2) ──
alter table public.ops_outbox drop constraint ops_outbox_type_check;
alter table public.ops_outbox add constraint ops_outbox_type_check check (type = any (array['order.paid', 'order.cancel_requested',
  'dispute.opened', 'ticket.opened', 'refund.pending', 'payout.requested', 'report.opened', 'errors.spike', 'cron.failed',
  'auction.ended', 'auction.unpaid', 'auction.cancelled', 'auction.flagged', 'bid.requested', 'bid.hold', 'bid.won', 'bid.missed',
  'bid.capture_failed', 'bid.auth_expiring', 'bid.to_place_due', 'bid.worker_down', 'bid.to_buy_due',
  'center.step_due', 'center.step_overdue', 'consign.requested', 'consign.closed', 'proxy.to_buy', 'proxy.buy_closed',
  'proxy.agency_due', 'tx.ship_overdue']::text[]));

-- ── D ──
create or replace function public.cron_proxy_agency_due() returns int
  language plpgsql security definer set search_path = public as $$
declare v_n int := 0; r record;
begin
  for r in select o.target_id::uuid as order_id, o.code, o.amount, o.currency from ops_outbox o
      where o.type = 'proxy.to_buy' and o.dead_at is null and o.occurred_at < now() - interval '2 hours' and o.occurred_at > now() - interval '30 days'
        and not exists (select 1 from ops_outbox d where d.dedupe_key = 'proxy.agency_due:' || o.target_id)
        and exists (select 1 from proxy_requests q join external_items e on e.id = q.external_item_id
                     where q.order_id = o.target_id::uuid and q.status = 'paid' and q.agency_no is null and q.cancel_requested_at is null
                       and e.source in ('mercari', 'yahoo_auction', 'yahoo_flea'))
      limit 200 loop
    perform ops_emit('proxy.agency_due', 'proxy.agency_due:' || r.order_id, r.code, r.amount, r.currency,
      '/admin/orders?open=' || r.order_id, 'proxy_order', r.order_id::text);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke all on function public.cron_proxy_agency_due() from public, anon, authenticated;

-- ── E·F 거래 시각 칸 ──
alter table public.transactions
  add column if not exists paid_at timestamptz,
  add column if not exists shipped_at timestamptz,
  add column if not exists ship_overdue_at timestamptz,
  add column if not exists auto_deliver_reminded_at timestamptz;
update public.transactions set paid_at = updated_at where paid_at is null and status not in ('pending_payment', 'cancelled');
update public.transactions set shipped_at = updated_at where shipped_at is null and status in ('shipped', 'shipped_international');

create or replace function public.tx_stamp_times() returns trigger language plpgsql set search_path = public as $$
begin
  if new.status = 'paid' and old.status = 'pending_payment' then new.paid_at := coalesce(new.paid_at, now()); end if;
  if new.status in ('shipped', 'shipped_international') then new.shipped_at := now(); new.auto_deliver_reminded_at := null; end if;
  return new;
end $$;
revoke all on function public.tx_stamp_times() from public, anon, authenticated;
drop trigger if exists transactions_stamp_times on public.transactions;
create trigger transactions_stamp_times before update of status on public.transactions
  for each row when (new.status is distinct from old.status) execute function public.tx_stamp_times();

-- 발송 기한(일) = 상품 「발송까지」의 끝값
create or replace function public.tx_ship_days(p_listing uuid) returns int language sql stable security definer set search_path = public as $$
  select case (select ship_days from listings where id = p_listing) when '1_2' then 2 when '4_7' then 7 else 3 end
$$;
revoke all on function public.tx_ship_days(uuid) from public, anon, authenticated;

create or replace function public.cron_tx_deadlines() returns int
  language plpgsql security definer set search_path = public as $$
declare r record; v_over int := 0; v_soon int := 0; v_done int := 0; v_fail jsonb := '[]'::jsonb; v_d jsonb;
begin
  -- E. 발송 기한 넘김(택배 거래, 국내·국제 공통) — 판매자 알림·운영 이벤트 1회
  for r in select t.id, t.seller_id, t.code, t.item_price, t.currency, t.listing_id from transactions t
      where t.status = 'paid' and not t.meetup and t.ship_overdue_at is null and t.paid_at is not null
        and t.paid_at + make_interval(days => tx_ship_days(t.listing_id)) < now()
      order by t.paid_at limit 200 for update skip locked loop
    update transactions set ship_overdue_at = now() where id = r.id;
    v_d := jsonb_build_object('title', coalesce((select title from listings where id = r.listing_id), ''), 'listing_id', r.listing_id, 'code', r.code);
    perform notify(r.seller_id, 'tx_ship_overdue', 'tx', r.id::text, v_d);
    perform ops_emit('tx.ship_overdue', 'tx.ship_overdue:' || r.id, r.code, r.item_price, r.currency::text, '/admin/transactions?status=ship_overdue', 'transaction', r.id::text);
    v_over := v_over + 1;
  end loop;

  -- F-1. 자동 배송 완료 2일 전 구매자 알림(국내 5일·국제 12일)
  for r in select t.id, t.buyer_id, t.code, t.listing_id from transactions t
      where t.status in ('shipped', 'shipped_international') and t.auto_deliver_reminded_at is null and t.shipped_at is not null
        and t.shipped_at < now() - case when t.status = 'shipped' then interval '5 days' else interval '12 days' end
        and not coalesce(t.refund_pending, false)
        and not exists (select 1 from refunds f where f.transaction_id = t.id and f.status in ('pending', 'failed'))
      order by t.shipped_at limit 500 for update skip locked loop
    update transactions set auto_deliver_reminded_at = now() where id = r.id;
    v_d := jsonb_build_object('title', coalesce((select title from listings where id = r.listing_id), ''), 'listing_id', r.listing_id, 'code', r.code);
    perform notify(r.buyer_id, 'tx_auto_deliver_soon', 'tx', r.id::text, v_d);
    v_soon := v_soon + 1;
  end loop;

  -- F-2. 국내 7일·국제 14일 → delivered(알림 뒤 최소 1일). delivered_at 은 기존 트리거가 찍고, 7일 뒤 cron_auto_complete 가 확정
  for r in select t.id, t.buyer_id, t.code, t.listing_id, t.status, t.shipped_at from transactions t
      where t.status in ('shipped', 'shipped_international') and t.shipped_at is not null
        and t.shipped_at < now() - case when t.status = 'shipped' then interval '7 days' else interval '14 days' end
        and t.auto_deliver_reminded_at < now() - interval '1 day'
        and not coalesce(t.refund_pending, false)
        and not exists (select 1 from refunds f where f.transaction_id = t.id and f.status in ('pending', 'failed'))
      order by t.shipped_at limit 500 loop
    begin
      update transactions set status = 'delivered' where id = r.id and status = r.status;
      if found then
        v_done := v_done + 1;
        v_d := jsonb_build_object('title', coalesce((select title from listings where id = r.listing_id), ''), 'listing_id', r.listing_id, 'code', r.code);
        perform notify(r.buyer_id, 'tx_auto_delivered', 'tx', r.id::text, v_d);
        begin
          perform log_admin_action('tx_auto_delivered', 'transaction', r.id::text, jsonb_build_object('from', r.status, 'shipped_at', r.shipped_at));
        exception when others then null;
        end;
      end if;
    exception when others then
      v_fail := v_fail || jsonb_build_object('id', r.id, 'error', left(sqlerrm, 200));
    end;
  end loop;

  insert into cron_runs (job, ok, detail) values ('tx_deadlines', jsonb_array_length(v_fail) = 0,
    jsonb_build_object('ship_overdue', v_over, 'deliver_soon', v_soon, 'auto_delivered', v_done, 'failed', v_fail));
  begin   -- 대행 기록 지연 알림. 실패해도 거래 기한 처리 기록은 남긴다
    perform cron_proxy_agency_due();
  exception when others then
    insert into cron_runs (job, ok, detail) values ('proxy_agency_due', false, jsonb_build_object('error', left(sqlerrm, 300)));
  end;
  return v_over + v_soon + v_done;
exception when others then
  insert into cron_runs (job, ok, detail) values ('tx_deadlines', false, jsonb_build_object('error', left(sqlerrm, 300)));
  return -1;
end $$;
revoke all on function public.cron_tx_deadlines() from public, anon, authenticated;

-- ── G ──
create or replace function public.listing_cross_border_payer() returns trigger language plpgsql set search_path = public as $$
begin
  if new.cross_border_enabled then new.shipping_payer := 'seller'; end if;
  return new;
end $$;
revoke all on function public.listing_cross_border_payer() from public, anon, authenticated;
drop trigger if exists listings_cross_border_payer on public.listings;
create trigger listings_cross_border_payer before insert or update of cross_border_enabled, shipping_payer on public.listings
  for each row execute function public.listing_cross_border_payer();
update public.listings set shipping_payer = 'seller' where cross_border_enabled and shipping_payer = 'buyer';

-- ── 크론(10분) ──
select cron.unschedule('tomo_tx_deadlines') where exists (select 1 from cron.job where jobname = 'tomo_tx_deadlines');
select cron.schedule('tomo_tx_deadlines', '*/10 * * * *', 'select public.cron_tx_deadlines()');

-- ── 되돌리기 ──
-- select cron.unschedule('tomo_tx_deadlines');
-- drop trigger listings_cross_border_payer on listings; drop trigger transactions_stamp_times on transactions; drop trigger proxy_requests_agency_guard on proxy_requests;
-- 0066 의 proxy_buy_ops_close·proxy_requests_buy_ops_event(after update of status) 로 다시; ops_outbox_type_check 0066(28종)으로 다시(먼저 proxy.agency_due·tx.ship_overdue 행 삭제)
-- drop function cron_tx_deadlines(), cron_proxy_agency_due(), tx_ship_days(uuid), tx_stamp_times(), listing_cross_border_payer(), proxy_agency_guard(),
--   admin_record_agency_purchase(uuid,text,text,text,integer,integer,integer,proxy_status), admin_record_agency_shipment(uuid,text,text,uuid[],integer,text,integer);
-- drop table proxy_agency_shipments; 칸(proxy_requests.agency*·transactions.paid_at·shipped_at·ship_overdue_at·auto_deliver_reminded_at)은 남겨도 무해
