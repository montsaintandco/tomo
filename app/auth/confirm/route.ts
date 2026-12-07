import { createServerClient } from "@supabase/ssr";
import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { SITE_URL } from "@/lib/site";

// 이메일 확인 링크(가입 확인 메일 템플릿 → /auth/confirm?token_hash=…&type=email&next=/onboarding).
// /auth/callback(코드 교환)은 가입한 그 브라우저에서 5분 안에 눌러야 해서(PKCE flow_state 만료, 2026-12-07 운영 실측 422)
// 메일 링크는 token_hash 검증으로 받는다 — 다른 기기·늦게 눌러도 된다(메일 링크 유효 1시간).
const TYPES: EmailOtpType[] = ["email", "signup", "recovery", "email_change", "invite", "magiclink"];

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;
  const next = url.searchParams.get("next");
  const dest = next && /^\/(?![\/\\])/.test(next) ? next : "/onboarding";
  if (!tokenHash || !type || !TYPES.includes(type)) return NextResponse.redirect(new URL("/login?error=confirm", SITE_URL));

  const res = NextResponse.redirect(new URL(dest, SITE_URL));
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => req.cookies.getAll(),
      setAll: (list) => list.forEach(({ name, value, options }) => res.cookies.set(name, value, options)),
    },
  });
  const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
  if (error) return NextResponse.redirect(new URL("/login?error=confirm", SITE_URL));
  return res;
}
