import { Suspense } from "react";
import { getRequestLang } from "@/lib/locale";
import LoginForm from "@/components/LoginForm";

export const metadata = { title: "로그인 · ログイン", robots: { index: false } };

// LINE 로그인(Supabase 사용자 지정 OIDC 공급자 custom:line) 이 켜졌나 — 꺼져 있거나 없으면 authorize 가 400, 켜져 있으면 LINE 으로 302.
// 키가 대시보드에 들어가기 전에는 버튼을 숨긴다. 5분 캐시(켜고 나서 최대 5분 뒤 버튼이 보인다). 확인 실패면 숨긴다
const LINE_PROVIDER = "custom:line";
async function lineEnabled(): Promise<boolean> {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) return false;
  try {
    const r = await fetch(`${base}/auth/v1/authorize?provider=${encodeURIComponent(LINE_PROVIDER)}`, {
      redirect: "manual", headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "" },
      next: { revalidate: 300 }, signal: AbortSignal.timeout(3000),
    });
    return r.status >= 300 && r.status < 400;
  } catch { return false; }
}

// 서버에서 뷰어 언어를 정하고 클라이언트 폼에 넘긴다. useSearchParams는 Suspense 경계 안에서만 프리렌더 가능
export default async function LoginPage() {
  const [lang, line] = await Promise.all([getRequestLang(), lineEnabled()]);
  return <Suspense><LoginForm lang={lang} line={line} /></Suspense>;
}
