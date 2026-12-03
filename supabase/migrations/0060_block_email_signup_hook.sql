-- 0060 이메일 가입 차단 (2026-12-03, Ren 「TOMO 2」)
-- 12/03 봇이 /auth/v1/signup 을 직접 불러 계정을 만들었다. 메일 서버(SMTP)가 없어 이메일 확인을 켤 수 없으므로
-- 이메일 가입만 막고 구글 가입·기존 이메일 회원 로그인은 그대로 둔다.
-- Auth Hook 「Before User Created」(Postgres 함수)로 건다. 설정은 대시보드 Auth > Hooks 또는 Management API:
--   hook_before_user_created_enabled=true, hook_before_user_created_uri='pg-functions://postgres/public/hook_block_email_signup'
-- 예외: 관리자가 만든 계정은 app_metadata.allow_email_signup=true 를 붙이면 통과(공개 가입은 app_metadata 를 못 정한다).

create or replace function public.hook_block_email_signup(event jsonb)
returns jsonb
language plpgsql
stable
as $$
begin
  if event->'user'->'app_metadata'->>'provider' = 'email'
     and coalesce(event->'user'->'app_metadata'->>'allow_email_signup', '') <> 'true' then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403,
      'message', 'Email sign-up is disabled. Please sign up with Google.'));
  end if;
  return '{}'::jsonb;
end;
$$;

grant execute on function public.hook_block_email_signup(jsonb) to supabase_auth_admin;
revoke execute on function public.hook_block_email_signup(jsonb) from authenticated, anon, public;

-- 되돌리기(이메일 가입 다시 열기 — 메일 서버를 붙이고 이메일 확인을 켠 뒤):
--   1) Management API PATCH /v1/projects/<ref>/config/auth {"hook_before_user_created_enabled": false}
--      (또는 대시보드 Auth > Hooks 에서 Before User Created 끄기)
--   2) GitHub 저장소 Actions 변수 NEXT_PUBLIC_EMAIL_SIGNUP=1 넣고 master 재빌드(server-image.yml)(가입 화면 이메일 폼)
--   3) 필요하면 drop function public.hook_block_email_signup(jsonb);
