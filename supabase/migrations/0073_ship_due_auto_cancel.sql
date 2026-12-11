-- 0073 해외 판매(한국 센터) 3일 발송 · 송장 필수 · 마감 24시간 전 알림 · 넘기면 자동 취소·환불 (2026-12-11, Ren 12/10 T1 ② · 12/11 「S 추천」 S3 나·S4 나, seller-terms-plan 3번)
-- 마감(S3 나) = 결제일(KST) + 3일 23:59:59 = 결제일 + 4일 00:00 KST. 한국 센터(SEOUL) 국경 간 택배 거래만(일본 센터·국내·만남 거래는 기존 규칙).
-- 마감이 지나면 cron_tx_deadlines 가 system_cancel_unshipped: 거래 취소 + 상품은 판매 중·숨김(S4 나, 판매자가 「다시 보이기」로 연다) + 전액 환불 행.
-- 환불 행은 /api/cron/tx-jobs(pg_cron 5분)가 Stripe 로 실행한다. 실패는 /admin/refunds 대기열(failed)에 남는다.
-- 함수 본문은 운영 현재 정의(pg_get_functiondef)에서 고쳤다. 적용 전 md5:
--   tx_stamp_times 315543e4… · advance_transaction 92ed56b8… · cron_tx_deadlines 3c4ffb56… (전체 값은 커밋 메시지·보고)
set local lock_timeout = '5s';

alter table public.transactions
  add column if not exists ship_due_at timestamptz,
  add column if not exists ship_due_reminded_at timestamptz;
alter table public.notifications add column if not exists mailed_at timestamptz;
create index if not exists notifications_mail_queue on public.notifications (created_at)
  where mailed_at is null and kind in ('tx_paid', 'tx_ship_due_soon', 'tx_ship_cancelled');

-- 1. 해외 판매(한국 상품) 「발송까지 4~7일」 금지 → 2~3일로
create or replace function public.listing_cross_border_ship_days() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.country = 'KR' and new.cross_border_enabled and new.ship_days = '4_7' then new.ship_days := '2_3'; end if;
  return new;
end $$;
drop trigger if exists listings_cross_border_ship_days on public.listings;
create trigger listings_cross_border_ship_days before insert or update of cross_border_enabled, ship_days on public.listings
  for each row execute function public.listing_cross_border_ship_days();
update public.listings set ship_days = '2_3' where country = 'KR' and cross_border_enabled and ship_days = '4_7';

-- 2. 결제 때 발송 마감 시각
CREATE OR REPLACE FUNCTION public.tx_stamp_times()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if new.status = 'paid' and old.status = 'pending_payment' then
    new.paid_at := coalesce(new.paid_at, now());
    -- 0073: 한국 센터 국경 간 택배 거래 = 결제일(KST) + 3일 23:59:59 까지 발송
    if new.is_cross_border and not new.meetup and new.center = 'SEOUL' and new.ship_due_at is null then
      new.ship_due_at := ((new.paid_at at time zone 'Asia/Seoul')::date + 4)::timestamp at time zone 'Asia/Seoul';
    end if;
  end if;
  if new.status in ('shipped', 'shipped_international') then new.shipped_at := now(); new.auto_deliver_reminded_at := null; end if;
  return new;
end $function$;

-- 3. 국경 간 센터 발송은 송장 필수(영숫자 8자 이상)
CREATE OR REPLACE FUNCTION public.advance_transaction(p_tx_id uuid, p_to tx_status, p_tracking text DEFAULT NULL::text)
 RETURNS transactions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_t transactions; v_uid uuid := auth.uid(); v_admin boolean := false;
  v_role text; v_from tx_status; v_ok boolean := false;
begin
  if v_uid is null then raise exception 'unauthorized'; end if;
  select * into v_t from transactions where id = p_tx_id;
  if v_t is null then raise exception 'tx not found'; end if;
  v_admin := is_admin_user();
  v_role := case
    when v_uid = v_t.buyer_id then 'buyer'
    when v_uid = v_t.seller_id then 'seller'
    when v_admin then 'admin' else null end;
  if v_role is null then raise exception 'not authorized for this transaction'; end if;
  v_from := v_t.status;

  if v_t.meetup then
    v_ok :=
         (v_from = 'paid'      and p_to = 'delivered' and v_role = 'buyer')
      or (v_from = 'delivered' and p_to = 'completed' and v_role = 'buyer');
  elsif not v_t.is_cross_border then
    v_ok :=
         (v_from = 'paid'      and p_to = 'shipped'   and v_role = 'seller')
      or (v_from = 'shipped'   and p_to = 'delivered' and v_role = 'buyer')
      or (v_from = 'delivered' and p_to = 'completed' and v_role = 'buyer');
  else
    v_ok :=
         (v_from = 'paid'                  and p_to = 'shipped_to_center'     and v_role = 'seller')
      or (v_from = 'shipped_to_center'     and p_to = 'center_received'       and v_role = 'admin')
      or (v_from = 'center_received'       and p_to = 'shipped_international' and v_role = 'admin')
      or (v_from = 'shipped_international' and p_to = 'delivered'             and v_role = 'buyer')
      or (v_from = 'delivered'             and p_to = 'completed'             and v_role = 'buyer');
  end if;

  v_ok := v_ok
    or (v_from = 'pending_payment' and p_to = 'cancelled' and v_role in ('buyer','seller'))
    or (v_from = 'paid'            and p_to = 'disputed'  and v_role in ('buyer','seller'));
  if not v_ok then raise exception 'illegal transition % -> % by %', v_from, p_to, v_role; end if;
  -- 0073: 센터로 보낼 때 송장 없으면 거절(자동 취소 판정·센터 입고 대조의 근거)
  if v_t.is_cross_border and p_to = 'shipped_to_center'
     and length(regexp_replace(coalesce(p_tracking, ''), '[^0-9A-Za-z]', '', 'g')) < 8 then
    raise exception 'tracking required';
  end if;

  update transactions set
    status = p_to,
    domestic_tracking = case when p_to in ('shipped','shipped_to_center') then coalesce(p_tracking, domestic_tracking) else domestic_tracking end,
    intl_tracking = case when p_to = 'shipped_international' then coalesce(p_tracking, intl_tracking) else intl_tracking end
    where id = p_tx_id and status = v_from
    returning * into v_t;
  if not found then raise exception 'state changed concurrently'; end if;

  if p_to = 'cancelled' then
    update listings set status = 'active', reserved_at = null where id = v_t.listing_id and status = 'reserved';
  end if;
  return v_t;
end $function$;

-- 4. 마감 넘긴 거래 시스템 취소(서버·크론 전용)
create or replace function public.system_cancel_unshipped(p_tx uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_t transactions; v_refund uuid; v_amount int;
begin
  update transactions set status = 'cancelled', cancel_reason = '발송 기한 초과 자동 취소(결제일 + 3일 23:59 KST)'
    where id = p_tx and status = 'paid' and ship_due_at is not null and ship_due_at <= now()
    returning * into v_t;
  if not found then return false; end if;
  -- S4 나: 판매 중으로 되돌리되 숨김. 판매자가 「다시 보이기」로 연다(hidden_by_admin 은 건드리지 않는다)
  update listings set status = 'active', reserved_at = null, held_at = null, held_tx_id = null, hidden = true
    where id = v_t.listing_id;
  v_amount := tx_refundable(v_t);
  if v_t.stripe_payment_intent_id is not null and v_amount > 0 then
    insert into refunds (kind, transaction_id, user_id, payment_key, amount, currency, is_full, reason, created_by)
      values ('tx', v_t.id, v_t.buyer_id, v_t.stripe_payment_intent_id, v_amount, v_t.currency, true, '발송 기한 초과 자동 취소', null)
      on conflict do nothing returning id into v_refund;
  end if;
  perform notify(v_t.seller_id, 'tx_ship_cancelled', 'tx', v_t.id::text,
    jsonb_build_object('title', coalesce((select title from listings where id = v_t.listing_id), ''), 'listing_id', v_t.listing_id, 'code', v_t.code));
  begin
    perform log_admin_action('tx_auto_cancel_unshipped', 'transaction', v_t.id::text,
      jsonb_build_object('ship_due_at', v_t.ship_due_at, 'refund_id', v_refund, 'amount', v_amount, 'currency', v_t.currency));
  exception when others then null;
  end;
  return true;
end $$;
revoke all on function public.system_cancel_unshipped(uuid) from public, anon, authenticated;
revoke all on function public.listing_cross_border_ship_days() from public, anon, authenticated;

-- 5. 크론: 24시간 전 알림 · 마감 지나면 자동 취소. 옛 E(상품 「발송까지」 기준 넘김 알림)는 마감 시각이 있는 거래를 뺀다
CREATE OR REPLACE FUNCTION public.cron_tx_deadlines()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r record; v_over int := 0; v_soon int := 0; v_done int := 0; v_fail jsonb := '[]'::jsonb; v_d jsonb;
  v_due int := 0; v_cancel int := 0;
begin
  -- E-0 (0073). 한국 센터 거래 발송 마감 24시간 전 판매자 알림 1회(앱 알림 + 메일은 /api/cron/tx-jobs)
  for r in select t.id, t.seller_id, t.code, t.listing_id, t.ship_due_at from transactions t
      where t.status = 'paid' and t.ship_due_at is not null and t.ship_due_reminded_at is null
        and now() >= t.ship_due_at - interval '24 hours' and now() < t.ship_due_at
      order by t.ship_due_at limit 200 for update skip locked loop
    update transactions set ship_due_reminded_at = now() where id = r.id;
    v_d := jsonb_build_object('title', coalesce((select title from listings where id = r.listing_id), ''), 'listing_id', r.listing_id, 'code', r.code, 'due_at', r.ship_due_at);
    perform notify(r.seller_id, 'tx_ship_due_soon', 'tx', r.id::text, v_d);
    v_due := v_due + 1;
  end loop;

  -- E-1 (0073). 마감 지남 → 시스템 취소·상품 숨김·환불 행
  for r in select t.id from transactions t
      where t.status = 'paid' and t.ship_due_at is not null and t.ship_due_at <= now()
      order by t.ship_due_at limit 100 loop
    begin
      if system_cancel_unshipped(r.id) then v_cancel := v_cancel + 1; end if;
    exception when others then
      v_fail := v_fail || jsonb_build_object('id', r.id, 'error', left(sqlerrm, 200));
    end;
  end loop;

  -- E. 발송 기한 넘김(택배 거래, 국내·국제 공통) — 판매자 알림·운영 이벤트 1회. 0073: 마감 시각이 있는 거래는 위 E-0·E-1 이 맡는다
  for r in select t.id, t.seller_id, t.code, t.item_price, t.currency, t.listing_id from transactions t
      where t.status = 'paid' and not t.meetup and t.ship_overdue_at is null and t.paid_at is not null and t.ship_due_at is null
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
    jsonb_build_object('ship_overdue', v_over, 'deliver_soon', v_soon, 'auto_delivered', v_done,
      'ship_due_soon', v_due, 'auto_cancelled', v_cancel, 'failed', v_fail));
  begin   -- 대행 기록 지연 알림. 실패해도 거래 기한 처리 기록은 남긴다
    perform cron_proxy_agency_due();
  exception when others then
    insert into cron_runs (job, ok, detail) values ('proxy_agency_due', false, jsonb_build_object('error', left(sqlerrm, 300)));
  end;
  return v_over + v_soon + v_done + v_due + v_cancel;
exception when others then
  insert into cron_runs (job, ok, detail) values ('tx_deadlines', false, jsonb_build_object('error', left(sqlerrm, 300)));
  return -1;
end $function$;

-- 6. 환불 실행·메일 크론(서버 라우트, 5분)
select cron.unschedule('tomo_tx_jobs') where exists (select 1 from cron.job where jobname = 'tomo_tx_jobs');
select cron.schedule('tomo_tx_jobs', '*/5 * * * *', $cron$
    select net.http_post(
      url := 'https://tomomarket.net/api/cron/tx-jobs',
      headers := jsonb_build_object('content-type', 'application/json',
        'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'tomo_cron_secret')),
      body := '{}'::jsonb, timeout_milliseconds := 60000)
  $cron$);

-- ── 되돌리기 ──
-- select cron.unschedule('tomo_tx_jobs');
-- drop trigger listings_cross_border_ship_days on listings; drop function listing_cross_border_ship_days(); drop function system_cancel_unshipped(uuid);
-- tx_stamp_times·advance_transaction·cron_tx_deadlines 는 0069·0071 이전 정의(md5 위)로 다시. 칸(ship_due_at·ship_due_reminded_at·mailed_at)은 남겨도 무해.
