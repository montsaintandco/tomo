-- 0061 주소 이전(2026-12-03): pg_cron 의 HTTP 작업이 부르는 주소 tomo.airship.click → tomomarket.net
-- 대상: tomo_rates(0042) · tomo_ops_outbox(0043) · tomo_market_bids_stripe(0052). 운영 cron.job 을 읽어 URL 문자열만 바꾼다
-- (스케줄·헤더·Vault tomo_cron_secret 그대로). 옛 주소도 /api/** 는 계속 받으므로 적용 순서가 어긋나도 끊기지 않는다.
do $$
declare j record; n int := 0;
begin
  for j in select jobid, jobname, command from cron.job
           where command like '%https://tomo.airship.click/%' loop
    perform cron.alter_job(job_id := j.jobid, command := replace(j.command, 'https://tomo.airship.click/', 'https://tomomarket.net/'));
    n := n + 1;
  end loop;
  if exists (select 1 from cron.job where command like '%tomo.airship.click%') then
    raise exception '0061: 옛 주소가 남은 작업이 있다';
  end if;
  raise notice '0061: % 개 작업 주소 교체', n;
end $$;

-- 되돌리기(같은 방식, 방향만 반대):
-- do $$ declare j record; begin
--   for j in select jobid, command from cron.job where command like '%https://tomomarket.net/%' loop
--     perform cron.alter_job(job_id := j.jobid, command := replace(j.command, 'https://tomomarket.net/', 'https://tomo.airship.click/'));
--   end loop; end $$;