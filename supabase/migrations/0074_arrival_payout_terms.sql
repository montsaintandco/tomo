-- 0074 도착 3일 뒤 자동 확정 · 운영자 도착 입력 · 3영업일 원화 정산(자동 출금 신청) · 해외 판매 전 출금 계좌 필수
-- (2026-12-11, Ren 12/10 T1 ③ · 12/11 「S 추천」 S5 가·S6 나, seller-terms-plan 4번)
-- 1) 한국 센터 국경 간 거래: delivered 3일 뒤 자동 확정(그 밖은 7일 그대로). 도착은 운영자가 admin_mark_delivered 로 입력(시각 지정 가능).
-- 2) kr_holidays(2026·2027 관공서 공휴일·대체공휴일, 우주항공청 월력요항 기준) + add_business_days.
-- 3) cron_payouts(매시): 영업일 10시(KST)에 원화 잔액 있는 판매자(KRW 계좌 등록, 신청 중 없음) 전액 자동 출금 신청.
--    due_at = 아직 출금 신청에 안 들어간 가장 이른 판매 적립 + 3영업일(그날 끝). 수동 신청도 due_at = 신청 + 3영업일.
--    due_at 지나도 requested 면 payout.overdue 운영 이벤트 1회. 이체는 지금처럼 운영자가 하고 sent 처리.
-- 4) 한국 판매자가 해외 판매를 켤 때 KRW 출금 계좌 없으면 거절(운영자·서버는 통과, 이미 켜진 상품 수정은 막지 않음).
-- 함수 본문은 운영 현재 정의에서 고쳤다. 적용 전 md5: cron_auto_complete ed31f8f7… (전체는 커밋 메시지)
set local lock_timeout = '5s';

-- 2. 공휴일 표 · 영업일 더하기
create table if not exists public.kr_holidays (day date primary key, name text not null);
alter table public.kr_holidays enable row level security;   -- 정책 없음 = 서버·관리 함수만
revoke all on public.kr_holidays from anon, authenticated;
insert into public.kr_holidays (day, name) values
  ('2026-01-01','1월 1일'),('2026-02-16','설날 전날'),('2026-02-17','설날'),('2026-02-18','설날 다음 날'),
  ('2026-03-01','3·1절'),('2026-03-02','대체공휴일(3·1절)'),('2026-05-01','노동절'),('2026-05-05','어린이날'),
  ('2026-05-24','부처님 오신 날'),('2026-05-25','대체공휴일(부처님 오신 날)'),('2026-06-03','전국동시지방선거일'),('2026-06-06','현충일'),
  ('2026-07-17','제헌절'),('2026-08-15','광복절'),('2026-08-17','대체공휴일(광복절)'),
  ('2026-09-24','추석 전날'),('2026-09-25','추석'),('2026-09-26','추석 다음 날'),
  ('2026-10-03','개천절'),('2026-10-05','대체공휴일(개천절)'),('2026-10-09','한글날'),('2026-12-25','기독탄신일'),
  ('2027-01-01','1월 1일'),('2027-02-06','설날 전날'),('2027-02-07','설날'),('2027-02-08','설날 다음 날'),('2027-02-09','대체공휴일(설날)'),
  ('2027-03-01','3·1절'),('2027-05-01','노동절'),('2027-05-03','대체공휴일(노동절)'),('2027-05-05','어린이날'),('2027-05-13','부처님 오신 날'),
  ('2027-06-06','현충일'),('2027-07-17','제헌절'),('2027-07-19','대체공휴일(제헌절)'),('2027-08-15','광복절'),('2027-08-16','대체공휴일(광복절)'),
  ('2027-09-14','추석 전날'),('2027-09-15','추석'),('2027-09-16','추석 다음 날'),
  ('2027-10-03','개천절'),('2027-10-04','대체공휴일(개천절)'),('2027-10-09','한글날'),('2027-10-11','대체공휴일(한글날)'),
  ('2027-12-25','기독탄신일'),('2027-12-27','대체공휴일(기독탄신일)')
on conflict (day) do nothing;

-- p_from(KST 날짜) 다음 영업일부터 p_n 번째 영업일의 끝(= 그 다음 날 00:00 KST)
create or replace function public.add_business_days(p_from timestamptz, p_n integer) returns timestamptz
language plpgsql stable security definer set search_path = public as $$
declare d date := (p_from at time zone 'Asia/Seoul')::date; k int := 0;
begin
  while k < greatest(coalesce(p_n, 0), 0) loop
    d := d + 1;
    if extract(isodow from d) < 6 and not exists (select 1 from kr_holidays where day = d) then k := k + 1; end if;
  end loop;
  return (d + 1)::timestamp at time zone 'Asia/Seoul';
end $$;
revoke all on function public.add_business_days(timestamptz, integer) from public, anon, authenticated;

-- 3. 출금 기한·자동 신청
alter table public.payouts
  add column if not exists due_at timestamptz,
  add column if not exists auto boolean not null default false,
  add column if not exists overdue_at timestamptz;

create or replace function public.payout_set_due() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.due_at := coalesce(new.due_at, add_business_days(coalesce(new.requested_at, now()), 3));
  return new;
end $$;
revoke all on function public.payout_set_due() from public, anon, authenticated;
drop trigger if exists payouts_set_due on public.payouts;
create trigger payouts_set_due before insert on public.payouts for each row execute function public.payout_set_due();

alter table public.ops_outbox drop constraint if exists ops_outbox_type_check;
alter table public.ops_outbox add constraint ops_outbox_type_check check (type = any (array['order.paid', 'order.cancel_requested', 'dispute.opened',
  'ticket.opened', 'refund.pending', 'payout.requested', 'report.opened', 'errors.spike', 'cron.failed', 'auction.ended', 'auction.unpaid',
  'auction.cancelled', 'auction.flagged', 'bid.requested', 'bid.hold', 'bid.won', 'bid.missed', 'bid.capture_failed', 'bid.auth_expiring',
  'bid.to_place_due', 'bid.worker_down', 'bid.to_buy_due', 'center.step_due', 'center.step_overdue', 'consign.requested', 'consign.closed',
  'proxy.to_buy', 'proxy.buy_closed', 'proxy.agency_due', 'tx.ship_overdue', 'payout.overdue']::text[]));

create or replace function public.cron_payouts(p_now timestamptz default now()) returns integer
language plpgsql security definer set search_path = public as $$
declare r record; v_kst timestamp := p_now at time zone 'Asia/Seoul'; v_req int := 0; v_over int := 0;
  v_fail jsonb := '[]'::jsonb; v_bal bigint; v_first timestamptz; v_p payouts;
begin
  -- p_now 는 리허설용(크론은 기본값 now())
  -- A. 영업일 10시(KST) 자동 출금 신청(한 번만: 10시대에만, 신청 중이 있으면 건너뜀)
  if extract(hour from v_kst) = 10 and extract(isodow from v_kst) < 6 and not exists (select 1 from kr_holidays where day = v_kst::date) then
    for r in select a.user_id from payout_accounts a
        where a.currency = 'KRW'
          and not exists (select 1 from payouts p where p.user_id = a.user_id and p.currency = 'KRW' and p.status = 'requested')
          and (select coalesce(sum(l.amount), 0) from seller_ledger l where l.user_id = a.user_id and l.currency = 'KRW') > 0
        limit 500 loop
      begin
        perform payout_lock(r.user_id, 'KRW');
        if exists (select 1 from payouts p where p.user_id = r.user_id and p.currency = 'KRW' and p.status = 'requested') then continue; end if;
        select coalesce(sum(amount), 0) into v_bal from seller_ledger where user_id = r.user_id and currency = 'KRW';
        if v_bal <= 0 or v_bal > 2147483647 then continue; end if;
        select min(l.created_at) into v_first from seller_ledger l where l.user_id = r.user_id and l.currency = 'KRW' and l.kind = 'sale'
          and l.created_at > coalesce((select max(h.created_at) from seller_ledger h where h.user_id = r.user_id and h.currency = 'KRW' and h.kind = 'payout_hold'), '-infinity'::timestamptz);
        insert into payouts (user_id, currency, amount, bank_name, account_number, account_holder, auto, due_at)
          select a.user_id, 'KRW', v_bal::int, a.bank_name, a.account_number, a.account_holder, true, add_business_days(coalesce(v_first, now()), 3)
          from payout_accounts a where a.user_id = r.user_id and a.currency = 'KRW'
          returning * into v_p;
        insert into seller_ledger (user_id, currency, amount, kind, payout_id, memo)
          values (r.user_id, 'KRW', -v_bal::int, 'payout_hold', v_p.id, '자동 출금 신청');
        v_req := v_req + 1;
      exception when others then
        v_fail := v_fail || jsonb_build_object('user', r.user_id, 'error', left(sqlerrm, 200));
      end;
    end loop;
  end if;

  -- B. 기한 넘긴 출금 → 운영 이벤트 1회
  for r in select id, amount, currency from payouts
      where status = 'requested' and due_at is not null and due_at < p_now and overdue_at is null
      order by due_at limit 200 for update skip locked loop
    update payouts set overdue_at = now() where id = r.id;
    perform ops_emit('payout.overdue', 'payout.overdue:' || r.id, null, r.amount, r.currency::text, '/admin/payouts', 'payout', r.id::text);
    v_over := v_over + 1;
  end loop;

  if v_req + v_over > 0 or jsonb_array_length(v_fail) > 0 then
    insert into cron_runs (job, ok, detail) values ('payouts', jsonb_array_length(v_fail) = 0,
      jsonb_build_object('auto_requested', v_req, 'overdue', v_over, 'failed', v_fail));
  end if;
  return v_req + v_over;
exception when others then
  insert into cron_runs (job, ok, detail) values ('payouts', false, jsonb_build_object('error', left(sqlerrm, 300)));
  return -1;
end $$;
revoke all on function public.cron_payouts(timestamptz) from public, anon, authenticated;

-- 4. 해외 판매를 켤 때 출금 계좌 필수(한국 판매자)
create or replace function public.listing_require_payout_account() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.country = 'KR' and new.cross_border_enabled
     and (tg_op = 'INSERT' or not coalesce(old.cross_border_enabled, false))
     and auth.uid() is not null and not is_admin_user()
     and not exists (select 1 from payout_accounts a where a.user_id = new.seller_id and a.currency = 'KRW') then
    raise exception 'payout account required';
  end if;
  return new;
end $$;
revoke all on function public.listing_require_payout_account() from public, anon, authenticated;
drop trigger if exists listings_require_payout_account on public.listings;
create trigger listings_require_payout_account before insert or update of cross_border_enabled on public.listings
  for each row execute function public.listing_require_payout_account();

-- 1. 운영자 도착 입력
create or replace function public.admin_mark_delivered(p_tx uuid, p_at timestamptz default null) returns transactions
language plpgsql security definer set search_path = public as $$
declare v_t transactions; v_at timestamptz := coalesce(p_at, now());
begin
  if not is_admin_user() then raise exception 'admin only'; end if;
  select * into v_t from transactions where id = p_tx for update;
  if v_t.id is null then raise exception 'tx not found'; end if;
  if not v_t.is_cross_border or v_t.status <> 'shipped_international' then raise exception 'cannot mark delivered in state %', v_t.status; end if;
  if v_at > now() + interval '5 minutes' or (v_t.shipped_at is not null and v_at < v_t.shipped_at) then raise exception 'invalid arrival time'; end if;
  update transactions set status = 'delivered' where id = p_tx and status = 'shipped_international';
  update transactions set delivered_at = v_at where id = p_tx returning * into v_t;   -- 트리거가 찍은 now() 대신 실제 도착 시각
  perform notify(v_t.buyer_id, 'tx_arrived', 'tx', v_t.id::text, jsonb_build_object(
    'title', coalesce((select title from listings where id = v_t.listing_id), ''), 'listing_id', v_t.listing_id, 'code', v_t.code,
    'due_at', v_t.delivered_at + case when v_t.center = 'SEOUL' then interval '3 days' else interval '7 days' end));
  perform log_admin_action('tx_mark_delivered', 'transaction', p_tx::text, jsonb_build_object('at', v_at));
  return v_t;
end $$;
revoke all on function public.admin_mark_delivered(uuid, timestamptz) from public, anon;
grant execute on function public.admin_mark_delivered(uuid, timestamptz) to authenticated;   -- 안에서 is_admin_user

CREATE OR REPLACE FUNCTION public.cron_auto_complete()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r record; v_ok int := 0; v_fail jsonb := '[]'::jsonb;
begin
  -- 0074: 한국 센터 국경 간 거래는 도착 3일 뒤, 그 밖은 7일 뒤
  for r in select id, delivered_at from transactions
      where status = 'delivered' and not coalesce(refund_pending, false)
        and delivered_at < now() - case when is_cross_border and center = 'SEOUL' then interval '3 days' else interval '7 days' end
      order by delivered_at limit 500 loop
    begin
      perform set_config('tomo.auto_complete', '1', true);
      update transactions set status = 'completed' where id = r.id and status = 'delivered';
      if found then
        v_ok := v_ok + 1;
        begin   -- 기록 실패가 확정을 되돌리지 않게
          perform log_admin_action('tx_auto_complete', 'transaction', r.id::text, jsonb_build_object('delivered_at', r.delivered_at));
        exception when others then null;
        end;
      end if;
      perform set_config('tomo.auto_complete', '', true);
    exception when others then
      perform set_config('tomo.auto_complete', '', true);
      v_fail := v_fail || jsonb_build_object('id', r.id, 'error', left(sqlerrm, 200));
    end;
  end loop;
  insert into cron_runs (job, ok, detail)
    values ('auto_complete', jsonb_array_length(v_fail) = 0, jsonb_build_object('completed', v_ok, 'failed', v_fail));
  delete from cron_runs where created_at < now() - interval '30 days';
  return v_ok;
end $function$;

select cron.unschedule('tomo_payouts') where exists (select 1 from cron.job where jobname = 'tomo_payouts');
select cron.schedule('tomo_payouts', '2 * * * *', 'select public.cron_payouts()');

-- ── 되돌리기 ──
-- select cron.unschedule('tomo_payouts'); drop trigger listings_require_payout_account on listings; drop trigger payouts_set_due on payouts;
-- drop function admin_mark_delivered(uuid, timestamptz), cron_payouts(timestamptz), listing_require_payout_account(), payout_set_due();
-- cron_auto_complete 는 0069 이전 정의(md5 위)로. ops_outbox_type_check 는 payout.overdue 를 빼고 다시. 표·칸은 남겨도 무해.
