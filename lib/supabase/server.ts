import { cache } from "react";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";

// 요청당 하나 — 레이아웃·페이지·컴포넌트가 같은 클라이언트를 쓰면 auth.getUser() 왕복이 겹치지 않는다 (React cache = 렌더 단위 메모)
// 모바일 앱 Bearer 토큰 요청도 지원 — 쿠키 대신 Authorization: Bearer <jwt> 가 오면 해당 토큰으로 RLS/auth 를 검증한다.
export const createServerSupabase = cache(async (): Promise<SupabaseClient> => {
  const authHeader = (await headers()).get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) {
      const client = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        {
          global: { headers: { Authorization: `Bearer ${token}` } },
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        }
      );
      const origGetUser = client.auth.getUser.bind(client.auth);
      client.auth.getUser = (jwt?: string) => origGetUser(jwt ?? token);
      return client;
    }
  }
  const cookieStore = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (list) =>
          list.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options)
          ),
      },
    }
  );
});
