-- 0078 예약 작업 감시·실행 기록 정리 (2026-12-22)
-- 전: cron_runs 에 ok=false 를 남기는 작업만 알림이 갔다. 함수가 통째로 실패하거나, 멈추거나, 앱이 오류를 돌려주면 아무도 몰랐다.
--     cron.job_run_details 는 지우는 곳이 없어 25일에 61MB(15만 줄)가 쌓였다(무료 요금제 한도 500MB).
-- 후: 10분마다 cron_watch() 가 ① 실패한 작업 ② 꺼졌거나 멈춘 작업 ③ 앱 호출 오류 3건 이상(15분) ④ 환율·마켓 점검 기록의 나이 ⑤ DB 용량 400MB 를 보고
--     cron.failed 로 알린다(같은 내용은 6시간에 한 번). 실행 기록은 10일만 둔다(주간 작업의 마지막 실행이 남는 길이).
-- 한계: DB 나 앱이 통째로 죽으면 이 감시도 못 보낸다(보내는 쪽이 앱이다).
set local lock_timeout = '5s';

create or replace function public.cron_watch() returns text[]
language plpgsql security definer set search_path to 'public' as $$
declare
  v_codes text[] := '{}';
  v_slot bigint := floor(extract(epoch from now()) / 21600);
  v_n int; v_c text;
begin
  if to_regclass('cron.job_run_details') is not null then
    v_codes := v_codes || array(
      select distinct 'watch:job_failed:' || j.jobname from cron.job_run_details d join cron.job j on j.jobid = d.jobid
       where d.start_time > now() - interval '15 minutes' and d.status = 'failed');
    -- 실행 기록이 아예 없는 켜진 작업은 새로 만든 것으로 보고 넘긴다
    v_codes := v_codes || array(
      select 'watch:job_stopped:' || j.jobname
        from cron.job j left join lateral (select max(d.start_time) at from cron.job_run_details d where d.jobid = j.jobid) l on true
       where j.jobname like 'tomo\_%' and (not j.active or l.at < now() - case
         when j.schedule ~ '^\d+ \* \* \* \*$' then interval '3 hours'
         when j.schedule ~ '^\S+ \* \* \* \*$' then interval '30 minutes'
         when j.schedule ~ '^\d+ \d+ \* \* \*$' then interval '26 hours'
         else interval '8 days' end));
  end if;
  if to_regclass('net._http_response') is not null then
    -- 배포 중 한두 번은 정상이라 3건부터
    select count(*) into v_n from net._http_response
     where created > now() - interval '15 minutes' and (timed_out or error_msg is not null or status_code >= 400);
    if v_n >= 3 then v_codes := v_codes || 'watch:http_errors'::text; end if;
  end if;
  v_codes := v_codes || array(
    select 'watch:stale:' || x.job from (values ('rates', interval '26 hours'), ('market_health', interval '8 hours')) x(job, lim)
     where (select max(created_at) from cron_runs r where r.job = x.job) < now() - x.lim);
  if pg_database_size(current_database()) > 400 * 1024 * 1024::bigint then v_codes := v_codes || 'watch:db_size'::text; end if;

  foreach v_c in array v_codes loop
    perform ops_emit('cron.failed', v_c || ':' || v_slot, v_c, null, null, '/admin', 'cron_run', null);
  end loop;
  return v_codes;
end $$;
revoke all on function public.cron_watch() from public, anon, authenticated;
grant execute on function public.cron_watch() to service_role;

-- 작업마다 마지막 기록 한 줄. 운영 API 가 최근 300줄만 읽어 하루 한 번 도는 rates 가 빠졌다(1분 작업 두 개가 2시간이면 300줄을 채운다)
create or replace function public.cron_latest() returns table (job text, ok boolean, created_at timestamptz)
language sql stable security definer set search_path to 'public' as $$
  select distinct on (r.job) r.job, r.ok, r.created_at from cron_runs r order by r.job, r.created_at desc
$$;
revoke all on function public.cron_latest() from public, anon, authenticated;
grant execute on function public.cron_latest() to service_role;

do $$ begin
  if to_regnamespace('cron') is null then raise notice 'cron 스키마 없음 — 예약 건너뜀'; return; end if;
  perform cron.schedule('tomo_cron_watch', '*/10 * * * *', 'select public.cron_watch()');
  perform cron.schedule('tomo_cron_prune', '40 18 * * *', $job$delete from cron.job_run_details where start_time < now() - interval '10 days'$job$);
end $$;

-- 되돌리기: select cron.unschedule('tomo_cron_watch'); select cron.unschedule('tomo_cron_prune');
--           drop function if exists cron_watch(); drop function if exists cron_latest();  (lib/ops-api.ts health 도 함께 되돌린다)
