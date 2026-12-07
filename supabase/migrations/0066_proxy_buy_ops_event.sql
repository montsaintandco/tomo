-- 0066 일본 마켓 대행 주문 구매 필요 → 운영 센터(에어쉽) 결정 대기함 카드 (2026-12-07, Ren 임시 조치)
-- Ren 결정: 일본 마켓 대행 주문은 TOMO 운영자 계정으로 직접 사지 않고 에어쉽과 같은 경로(쇼핑월드·재팬비즈)로 산다.
-- 설계 확정 전까지, 결제 완료된 일본 마켓(메루카리·야후옥션·야후 플리마) 대행 주문마다 proxy.to_buy 를 outbox 에 쓴다.
-- 주문의 일본 항목이 전부 구매 진행 이후·취소가 되면 proxy.buy_closed → 에어쉽이 카드를 닫는다.
-- 경로: 0065 와 같다(ops_outbox → /api/cron/ops-outbox → 에어쉽 /api/site-hook/tomo → decision_upsert / decision_close).
-- detail(jsonb): 상품 줄(마켓·상품 ID·URL·제목 60자·옵션·수량·가격 엔). 고객 이름·연락처·주소·요청 메모는 넣지 않는다.
-- 결제 확정과 같은 트랜잭션 끝(커밋 직전)에 읽도록 지연 트리거로 둔다(주문 paid → 항목 paid·입찰 연결이 같은 트랜잭션에서 끝난 뒤).
-- 입찰 대행 낙찰 주문(market_bids.order_id)은 이미 낙찰로 산 물건이라 뺀다. 시험 계정 주문은 0059 처럼 바로 포기(dead).
-- 기존 order.paid 이벤트(즉시 알림)는 그대로 둔다. 돈·금액 계산은 바꾸지 않는다. 트리거 오류는 결제 쓰기를 막지 않는다(경고만).
set local lock_timeout = '5s';

alter table public.ops_outbox add column if not exists detail jsonb check (detail is null or pg_column_size(detail) <= 8000);

alter table public.ops_outbox drop constraint ops_outbox_type_check;
alter table public.ops_outbox add constraint ops_outbox_type_check check (type = any (array['order.paid', 'order.cancel_requested',
  'dispute.opened', 'ticket.opened', 'refund.pending', 'payout.requested', 'report.opened', 'errors.spike', 'cron.failed',
  'auction.ended', 'auction.unpaid', 'auction.cancelled', 'auction.flagged', 'bid.requested', 'bid.hold', 'bid.won', 'bid.missed',
  'bid.capture_failed', 'bid.auth_expiring', 'bid.to_place_due', 'bid.worker_down', 'bid.to_buy_due',
  'center.step_due', 'center.step_overdue', 'consign.requested', 'consign.closed', 'proxy.to_buy', 'proxy.buy_closed']::text[]));

-- 구매 필요: 주문이 paid 가 된 트랜잭션 끝에 한 번
create or replace function public.proxy_buy_ops_open() returns trigger
  language plpgsql security definer set search_path = public as $$
declare v_o proxy_orders; v_items jsonb; v_n int; v_test boolean;
begin
  select * into v_o from proxy_orders where id = new.id;
  if v_o.status is distinct from 'paid' then return null; end if;
  if exists (select 1 from market_bids b where b.order_id = v_o.id) then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object('market', g.source, 'item_id', g.source_id, 'url', g.url, 'title', g.title,
           'option', g.variant_name, 'qty', g.qty, 'price_jpy', g.price) order by g.first_at), '[]'::jsonb), count(*)
    into v_items, v_n
    from (select e.source, e.source_id, e.url, left(e.title, 60) as title, r.variant_name,
                 count(*)::int as qty, max(coalesce(r.quote_item_price, e.price)) as price, min(r.created_at) as first_at
            from proxy_requests r join external_items e on e.id = r.external_item_id
           where r.order_id = v_o.id and e.source in ('mercari', 'yahoo_auction', 'yahoo_flea')
             and r.status in ('requested', 'quoted', 'approved', 'paid')
           group by e.source, e.source_id, e.url, left(e.title, 60), r.variant_name) g;
  if v_n = 0 then return null; end if;
  v_test := exists (select 1 from test_accounts t where t.profile_id = v_o.user_id);
  insert into ops_outbox (type, dedupe_key, code, amount, currency, path, target_type, target_id, summary, detail, dead_at, last_error)
  values ('proxy.to_buy', 'proxy.to_buy:' || v_o.id, v_o.code, coalesce(v_o.paid_krw, v_o.total), case when v_o.paid_krw is not null then 'KRW' else v_o.currency::text end,
          '/admin/orders?open=' || v_o.id, 'proxy_order', v_o.id::text, v_n || '개 상품', v_items,
          case when v_test then now() end, case when v_test then 'test account' end)
  on conflict (dedupe_key) do nothing;
  return null;
exception when others then
  raise warning 'proxy_buy_ops_open: %', sqlerrm;
  return null;
end $$;
revoke all on function public.proxy_buy_ops_open() from public, anon, authenticated;

drop trigger if exists proxy_orders_buy_ops_event on public.proxy_orders;
create constraint trigger proxy_orders_buy_ops_event after update of status on public.proxy_orders
  deferrable initially deferred
  for each row when (new.status = 'paid' and old.status is distinct from 'paid')
  execute function public.proxy_buy_ops_open();

-- 종료: 카드를 연 주문의 일본 항목이 더 이상 구매 대기(requested~paid)가 아니면 한 번
create or replace function public.proxy_buy_ops_close() returns trigger
  language plpgsql security definer set search_path = public as $$
declare v_code text; v_bought boolean;
begin
  if new.order_id is null or new.status in ('requested', 'quoted', 'approved', 'paid') then return null; end if;
  if not exists (select 1 from ops_outbox where dedupe_key = 'proxy.to_buy:' || new.order_id) then return null; end if;
  if exists (select 1 from proxy_requests r join external_items e on e.id = r.external_item_id
              where r.order_id = new.order_id and e.source in ('mercari', 'yahoo_auction', 'yahoo_flea')
                and r.status in ('requested', 'quoted', 'approved', 'paid')) then return null; end if;
  select code into v_code from proxy_orders where id = new.order_id;
  v_bought := exists (select 1 from proxy_requests where order_id = new.order_id and status not in ('cancelled', 'requested', 'quoted', 'approved', 'paid'));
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
create trigger proxy_requests_buy_ops_event after update of status on public.proxy_requests
  for each row when (new.status is distinct from old.status) execute function public.proxy_buy_ops_close();

-- ── 되돌리기 ──
-- drop trigger if exists proxy_orders_buy_ops_event on public.proxy_orders; drop trigger if exists proxy_requests_buy_ops_event on public.proxy_requests;
-- drop function if exists public.proxy_buy_ops_open(); drop function if exists public.proxy_buy_ops_close();
-- delete from public.ops_outbox where type like 'proxy.%'; 0065 의 ops_outbox_type_check(26종)으로 다시;
-- alter table public.ops_outbox drop column if exists detail;
