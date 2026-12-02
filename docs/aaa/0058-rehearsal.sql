-- 0058 리허설(tomo 운영 DB, 한 번에 실행 → 끝에서 예외로 전부 롤백). 맨 앞 자리표시자에 0058 본문을 끼워 보낸다.
-- 성공 = "TESTRESULT PASS …", 실패 = "TESTRESULT FAIL …". 시험 상품 제목은 [r58] 로 시작. alice(KR 판매자)·bob(JP 구매자).
-- @@MIGRATION@@
DO $t$
declare
  kr uuid := 'b8804421-2ee1-4044-aa6d-a5340e3217f8';
  jp uuid := '27d41d4e-ad07-4055-8551-a690822f1227';
  c_kr text := json_build_object('role', 'authenticated', 'sub', 'b8804421-2ee1-4044-aa6d-a5340e3217f8')::text;
  c_svc text := '{"role":"service_role"}';
  r text := ''; bad text := ''; n int; st text;
  l1 uuid; l2 uuid; l3 uuid; l4 uuid; t1 uuid; t4 uuid; q_tx record;
begin
  select last_value, is_called into q_tx from tx_code_seq;
  insert into listings (seller_id, title, description, source_language, price, currency, category, trade_method, country, region, status)
    values (kr, '[r58] 결제됨', 'x', 'ko', 10000, 'KRW', 'etc', 'direct', 'KR', 'x', 'reserved') returning id into l1;
  insert into listings (seller_id, title, description, source_language, price, currency, category, trade_method, country, region, status)
    values (kr, '[r58] 취소만', 'x', 'ko', 10000, 'KRW', 'etc', 'direct', 'KR', 'x', 'reserved') returning id into l2;
  insert into listings (seller_id, title, description, source_language, price, currency, category, trade_method, country, region, status)
    values (kr, '[r58] 거래없음', 'x', 'ko', 10000, 'KRW', 'etc', 'direct', 'KR', 'x', 'sold') returning id into l3;
  insert into listings (seller_id, title, description, source_language, price, currency, category, trade_method, country, region, status)
    values (kr, '[r58] 결제대기', 'x', 'ko', 10000, 'KRW', 'etc', 'direct', 'KR', 'x', 'reserved') returning id into l4;
  insert into transactions (listing_id, buyer_id, seller_id, status, is_cross_border, item_price, currency)
    values (l1, jp, kr, 'paid', false, 10000, 'KRW') returning id into t1;
  insert into transactions (listing_id, buyer_id, seller_id, status, is_cross_border, item_price, currency)
    values (l2, jp, kr, 'cancelled', false, 10000, 'KRW');
  insert into transactions (listing_id, buyer_id, seller_id, status, is_cross_border, item_price, currency)
    values (l4, jp, kr, 'pending_payment', false, 10000, 'KRW') returning id into t4;

  -- 판매자 = 클라이언트 직접 update(authenticated). reserved_at 은 열 권한이 없어(0023) 콘솔은 status 만 보낸다
  perform set_config('request.jwt.claims', c_kr, true);
  perform set_config('role', 'authenticated', true);
  -- T1 결제된 거래 상품 → 판매중: 막혀야 한다
  begin update listings set status = 'active' where id = l1; get diagnostics n = row_count;
    bad := bad || 'T1(' || n || ') ';
  exception when others then if sqlerrm like 'listing has transaction%' then r := r || 'T1 '; else bad := bad || 'T1(' || sqlerrm || ') '; end if; end;
  -- T2 → 거래완료로 바꾸기도 막힌다
  begin update listings set status = 'sold' where id = l1; bad := bad || 'T2 ';
  exception when others then if sqlerrm like 'listing has transaction%' then r := r || 'T2 '; else bad := bad || 'T2(' || sqlerrm || ') '; end if; end;
  -- T3 삭제는 FK 가 막는다
  begin delete from listings where id = l1; get diagnostics n = row_count; bad := bad || 'T3(' || n || ') ';
  exception when foreign_key_violation then r := r || 'T3 ';
    when others then bad := bad || 'T3(' || sqlerrm || ') '; end;
  -- T4 취소된 거래만 있으면 판매중으로 되돌릴 수 있다
  begin update listings set status = 'active' where id = l2; get diagnostics n = row_count;
    if n = 1 then r := r || 'T4 '; else bad := bad || 'T4(' || n || ') '; end if;
  exception when others then bad := bad || 'T4(' || sqlerrm || ') '; end;
  -- T5 거래 없는 수동 판매완료 → 판매중, 삭제 가능
  begin update listings set status = 'active' where id = l3; delete from listings where id = l3; get diagnostics n = row_count;
    if n = 1 then r := r || 'T5 '; else bad := bad || 'T5(' || n || ') '; end if;
  exception when others then bad := bad || 'T5(' || sqlerrm || ') '; end;
  perform set_config('role', 'postgres', true);
  select status::text into st from listings where id = l1;
  if st = 'reserved' then r := r || 'T1b '; else bad := bad || 'T1b(' || st || ') '; end if;

  -- T6 서버 결제 확정(mark_tx_paid, security definer)은 거래가 열린 상품을 판매완료로 바꾼다 — 막히면 안 된다
  perform set_config('request.jwt.claims', c_svc, true);
  perform set_config('role', 'service_role', true);
  begin perform mark_tx_paid(t4, 'pi_test_r58');
    select status::text into st from listings where id = l4;
    if st = 'sold' then r := r || 'T6 '; else bad := bad || 'T6(' || st || ') '; end if;
  exception when others then bad := bad || 'T6(' || sqlerrm || ') '; end;
  -- T7 service_role 직접 update 도 통과
  begin update listings set status = 'active' where id = l1; get diagnostics n = row_count;
    if n = 1 then r := r || 'T7 '; else bad := bad || 'T7(' || n || ') '; end if;
  exception when others then bad := bad || 'T7(' || sqlerrm || ') '; end;
  perform set_config('role', 'postgres', true);

  perform setval('tx_code_seq', q_tx.last_value, q_tx.is_called);
  if bad = '' then raise exception 'TESTRESULT PASS %', r;
  else raise exception 'TESTRESULT FAIL bad=% ok=%', bad, r; end if;
end $t$;
