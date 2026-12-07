-- 0065 위탁 판매 신청 → 운영 센터(에어쉽) 결정 대기함 (2026-12-07, Ren)
-- 신청이 들어오면 ops_outbox 에 consign.requested, 등록 완료·반송·취소로 바뀌면 consign.closed 를 쓴다.
-- 기존 outbox → /api/cron/ops-outbox → 에어쉽 /api/site-hook/tomo 경로 그대로. 에어쉽은 이 두 종류를 대기함 카드로 받는다(열기·닫기).
-- summary: 물건 요약 60자(메일·전화번호 같은 숫자줄은 지움). 연락처(contact)는 보내지 않는다.
-- 트리거 오류는 신청 쓰기를 막지 않는다(ops_emit 과 같은 원칙, 경고만).
set local lock_timeout = '5s';

alter table public.ops_outbox add column if not exists summary text check (summary is null or char_length(summary) <= 120);

alter table public.ops_outbox drop constraint ops_outbox_type_check;
alter table public.ops_outbox add constraint ops_outbox_type_check check (type = any (array['order.paid', 'order.cancel_requested',
  'dispute.opened', 'ticket.opened', 'refund.pending', 'payout.requested', 'report.opened', 'errors.spike', 'cron.failed',
  'auction.ended', 'auction.unpaid', 'auction.cancelled', 'auction.flagged', 'bid.requested', 'bid.hold', 'bid.won', 'bid.missed',
  'bid.capture_failed', 'bid.auth_expiring', 'bid.to_place_due', 'bid.worker_down', 'bid.to_buy_due',
  'center.step_due', 'center.step_overdue', 'consign.requested', 'consign.closed']::text[]));

create or replace function public.consign_ops_event() returns trigger
  language plpgsql security definer set search_path = public as $$
declare v_sum text;
begin
  if tg_op = 'INSERT' then
    v_sum := regexp_replace(btrim(new.item_desc), '[^[:space:]@]+@[^[:space:]@]+', '…', 'g');
    v_sum := regexp_replace(v_sum, '\+?[0-9][0-9[:space:]().-]{6,}[0-9]', '…', 'g');
    v_sum := left(regexp_replace(v_sum, '[[:space:]]+', ' ', 'g'), 60) || ' ×' || new.qty;
    insert into ops_outbox (type, dedupe_key, code, amount, currency, path, target_type, target_id, summary)
    values ('consign.requested', 'consign.requested:' || new.id, new.code, new.expected_price, new.currency,
            '/admin/consign', 'consign', new.id::text, v_sum)
    on conflict (dedupe_key) do nothing;
  elsif new.status in ('listed', 'returned', 'cancelled') and old.status not in ('listed', 'returned', 'cancelled') then
    insert into ops_outbox (type, dedupe_key, code, path, target_type, target_id, summary)
    values ('consign.closed', 'consign.closed:' || new.id || ':' || new.status, new.code, '/admin/consign', 'consign', new.id::text,
            case new.status when 'listed' then '등록 완료' when 'returned' then '반송' else '취소' end)
    on conflict (dedupe_key) do nothing;
  end if;
  return new;
exception when others then
  raise warning 'consign_ops_event: %', sqlerrm;
  return new;
end $$;
revoke all on function public.consign_ops_event() from public, anon, authenticated;

drop trigger if exists consign_requests_ops_event on public.consign_requests;
create trigger consign_requests_ops_event after insert or update of status on public.consign_requests
  for each row execute function public.consign_ops_event();

-- ── 되돌리기 ──
-- drop trigger if exists consign_requests_ops_event on public.consign_requests; drop function if exists public.consign_ops_event();
-- delete from public.ops_outbox where type like 'consign.%'; 0057 의 ops_outbox_type_check(24종)으로 다시;
-- alter table public.ops_outbox drop column if exists summary;
