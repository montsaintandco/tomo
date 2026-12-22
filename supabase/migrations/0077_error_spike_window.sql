-- 0077 오류 급증 알림이 누적 횟수를 세던 문제 수정 (2026-12-22)
-- 전: ops_outbox_claim 이 error_events.count(처음부터 누적)를 더했다 → 누적 500인 오류가 15분 안에 1번만 다시 나도 「500건 급증」.
--     12/08~12/22 errors.spike 114건, 대부분 「market gone」(삭제된 상품, 정상 상황).
-- 후: 행마다 15분 창의 횟수(window_count)를 따로 세고 그것만 더한다. 「market gone」은 뺀다(기록은 그대로 남는다).
-- 본문은 운영 현재 정의(pg_get_functiondef)에서 해당 줄만 바꿨다.
--   적용 전 md5: ops_outbox_claim 474f13a7ec3eec7f7bf35872300b03c8 · record_error_event b8785725c146924153e10febe2ee15d6
set local lock_timeout = '5s';

alter table public.error_events
  add column if not exists window_at timestamptz not null default now(),
  add column if not exists window_count integer not null default 1;

create or replace function public.record_error_event(
  p_source text, p_digest text, p_message text, p_stack text, p_path text, p_user uuid
) returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  delete from error_events where last_at < now() - interval '30 days';
  insert into error_events (source, digest, message, stack, path, user_id)
  values (p_source, left(p_digest, 128), left(p_message, 1000), left(p_stack, 4000), left(p_path, 300), p_user)
  on conflict (source, digest) do update
    set count = error_events.count + 1,
        window_count = case when error_events.window_at > now() - interval '15 minutes' then error_events.window_count + 1 else 1 end,
        window_at = case when error_events.window_at > now() - interval '15 minutes' then error_events.window_at else now() end,
        last_at = now(),
        message = excluded.message,
        stack = coalesce(excluded.stack, error_events.stack),
        path = coalesce(excluded.path, error_events.path),
        user_id = coalesce(excluded.user_id, error_events.user_id)
  returning count into n;
  return n;
end $$;

-- ponytail: 창이 15분 고정이라 두 창에 걸친 5건은 놓칠 수 있다. 정확한 이동 창이 필요해지면 발생 기록 표를 따로 둔다.
create or replace function public.ops_outbox_claim(p_limit integer default 50) returns setof ops_outbox
language plpgsql security definer set search_path to 'public' as $$
declare v_n int;
begin
  select coalesce(sum(window_count), 0) into v_n from error_events
   where source = 'server' and last_at > now() - interval '15 minutes' and message not like 'market gone %';
  if v_n >= 5 then
    perform ops_emit('errors.spike', 'errors.spike:' || to_char(now() at time zone 'UTC', 'YYYYMMDDHH24'), null, v_n, null, '/admin/errors', 'error_events', null);
  end if;
  update ops_outbox set dead_at = now() where sent_at is null and dead_at is null and occurred_at < now() - interval '24 hours';
  return query
    update ops_outbox o set next_at = now() + interval '2 minutes'
     where o.id in (select id from ops_outbox where sent_at is null and dead_at is null and next_at <= now()
                     order by id limit greatest(1, least(p_limit, 200)) for update skip locked)
    returning o.*;
end $$;

-- 되돌리기: 두 함수를 0032·0043 정의로 다시 만든다. 칸(window_at·window_count)은 남겨도 무해.