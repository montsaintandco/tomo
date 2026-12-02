-- 0059 시험 계정 운영 알림 차단 (2026-12-02, Ren 승인 「시험 알림 차단 ㄱ」)
-- 시험 계정끼리만 얽힌 이벤트는 ops_outbox 에 남기되 바로 포기(dead_at = now(), last_error 'test account') → 센터 훅(에어쉽 어드민·텔레그램)에 안 나간다.
-- 당사자 중 하나라도 실제 회원이면 그대로 보낸다. 당사자를 모르는 이벤트(시스템·대상 없음·조회 실패)는 그대로 보낸다.
-- 당사자: 거래 = 구매자·판매자 / 경매 = 판매자·선두·낙찰자·입찰자 / 대행 주문·대행 신청·문의·출금 = 신청 회원 / 환불 = 받는 사람 / 신고 = 작성자.
-- 입찰 대행(market_bid)은 판정하지 않고 늘 보낸다: 시험 계정 신청도 메루카리 실입찰·실결제로 이어지기 때문(워커 큐도 그대로).
-- 고객 인앱 알림(notifications)은 바꾸지 않는다. ops_emit 만 바꾼다(다른 함수 그대로).
begin;

create table if not exists test_accounts (
  profile_id uuid primary key references profiles(id) on delete cascade,
  note text,
  created_at timestamptz not null default now()
);
alter table test_accounts enable row level security;
drop policy if exists "admin manages test accounts" on test_accounts;
create policy "admin manages test accounts" on test_accounts for all using (is_admin_user()) with check (is_admin_user());
revoke all on test_accounts from anon;
grant select, insert, update, delete on test_accounts to authenticated, service_role;

insert into test_accounts (profile_id, note)
select p.id, '시험 계정 ' || split_part(lower(u.email), '@', 1)
  from auth.users u join profiles p on p.id = u.id
 where lower(u.email) in ('tomo.test.alice@gmail.com', 'tomo.test.bob@gmail.com', 'tomo.test.center@gmail.com')
on conflict do nothing;

-- 이벤트 한 건 쓰기. 어떤 오류도 업무 쓰기를 막지 않는다. 당사자가 전부 시험 계정이면 바로 포기
create or replace function ops_emit(p_type text, p_dedupe text, p_code text, p_amount int, p_currency text,
  p_path text, p_target_type text, p_target_id text) returns void
  language plpgsql security definer set search_path = public as $$
declare v_p uuid[]; v_test boolean := false;
begin
  begin
    v_p := case p_target_type
      when 'transaction' then (select array[buyer_id, seller_id] from transactions where id = p_target_id::uuid)
      when 'auction' then (select array[a.seller_id, a.leader_id, a.winner_id]
          || array(select m.bidder_id from auction_max_bids m where m.auction_id = a.id) from auctions a where a.id = p_target_id::uuid)
      when 'proxy_order' then (select array[user_id] from proxy_orders where id = p_target_id::uuid)
      when 'proxy_request' then (select array[user_id] from proxy_requests where id = p_target_id::uuid)
      when 'support_ticket' then (select array[user_id] from support_tickets where id = p_target_id::uuid)
      when 'refund' then (select array[user_id] from refunds where id = p_target_id::uuid)
      when 'payout' then (select array[user_id] from payouts where id = p_target_id::uuid)
      when 'report' then (select array[reporter_id] from reports where id = p_target_id::uuid)
    end;
    v_test := exists (select 1 from unnest(v_p) x where x is not null)
      and not exists (select 1 from unnest(v_p) x where x is not null and not exists (select 1 from test_accounts t where t.profile_id = x));
  exception when others then v_test := false;
  end;
  insert into ops_outbox (type, dedupe_key, code, amount, currency, path, target_type, target_id, dead_at, last_error)
  values (p_type, p_dedupe, p_code, p_amount, p_currency, p_path, p_target_type, p_target_id,
    case when v_test then now() end, case when v_test then 'test account' end)
  on conflict (dedupe_key) do nothing;
exception when others then
  raise warning 'ops_emit % 실패: %', p_type, sqlerrm;
end $$;
revoke all on function ops_emit(text, text, text, int, text, text, text, text) from public, anon, authenticated;

commit;

-- ── 되돌리기 ──
-- 0043 의 ops_emit 본문(insert … on conflict do nothing, 예외는 warning)으로 다시 만들고 drop table if exists test_accounts;
