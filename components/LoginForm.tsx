"use client";
import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createBrowserSupabase } from "@/lib/supabase/client";
import { Wordmark } from "@/components/Brand";
import { t, type Lang } from "@/lib/i18n";
import Link from "next/link";

type Mode = "signin" | "signup";
// 이메일 가입 스위치 — 2026-12-07 다시 열림(기본 켬, Resend SMTP·이메일 확인 켬·가입 훅 0063 지역 제한+일회용 메일 차단).
// 다시 막을 때는 GitHub Actions 변수 NEXT_PUBLIC_EMAIL_SIGNUP=0 + 훅을 0060 hook_block_email_signup 으로. 로그인은 항상 열림
const emailSignup = process.env.NEXT_PUBLIC_EMAIL_SIGNUP !== "0";
// LINE 로그인 = Supabase 사용자 지정 OIDC 공급자(내장 목록에 LINE 없음). 켜졌는지는 로그인 페이지(서버)가 확인해 line 으로 넘긴다
const LINE = "custom:line";
type OAuthName = "google" | "kakao" | typeof LINE;

export default function LoginForm({ lang, line = false }: { lang: Lang; line?: boolean }) {
  const sp = useSearchParams();
  // ?mode=signup 이면 가입 탭으로 연다. ?error=oauth 는 콜백 실패(app/auth/callback)
  const [mode, setMode] = useState<Mode>(sp.get("mode") === "signup" ? "signup" : "signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  // ?error=confirm 은 메일 확인 링크 실패(app/auth/confirm — 만료·이미 사용)
  const [error, setError] = useState(sp.get("error") === "oauth" ? t(lang, "auth.errOauth") : sp.get("error") === "confirm" ? t(lang, "auth.errConfirmLink") : "");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const next = sp.get("next");
  // 온보딩이 미완이면 보호 경로 진입 시 미들웨어가 다시 온보딩으로 보냄
  const dest = next && /^\/(?![\/\\])/.test(next) ? next : "/onboarding";

  // 구글·카카오 OAuth — 콜백에서 세션 교환 후 dest로 (신규 유저는 온보딩이 받는다)
  async function oauthLogin(provider: OAuthName) {
    setError(""); setBusy(true);
    const supabase = createBrowserSupabase();
    const fail = provider === "kakao" ? "auth.kakaoFail" : provider === LINE ? "auth.lineFail" : "auth.googleFail";
    const pending = provider === "kakao" ? "auth.kakaoPending" : provider === LINE ? "auth.linePending" : "auth.googlePending";
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: provider as "google", // 타입에 custom: 이 없다 — 값은 그대로 authorize?provider= 로 간다
      options: {
        redirectTo: `${location.origin}/auth/callback?next=${encodeURIComponent(dest)}`,
        skipBrowserRedirect: true,
      },
    });
    if (error || !data?.url) {
      setError(t(lang, fail));
      setBusy(false);
      return;
    }
    // 프로바이더 미설정이면 400 JSON 페이지로 떨어지므로 먼저 확인 (설정돼 있으면 redirect라 status 0)
    const probe = await fetch(data.url, { redirect: "manual" }).catch(() => null);
    if (probe?.status === 400) {
      setError(t(lang, pending));
      setBusy(false);
      return;
    }
    window.location.assign(data.url);
  }

  // 의도를 명시적으로: 로그인 실패가 조용히 신규 가입으로 흐르지 않는다
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setBusy(true);
    const supabase = createBrowserSupabase();
    try {
      if (mode === "signin") {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (!error) return router.push(dest);
        if (/invalid login credentials/i.test(error.message)) return setError(t(lang, "auth.errInvalid"));
        if (/not confirmed/i.test(error.message)) return setError(t(lang, "auth.errConfirm"));
        if (/rate limit|too many/i.test(error.message)) return setError(t(lang, "auth.errRate"));
        setError(t(lang, "auth.errGeneric"));
      } else {
        const { data, error } = await supabase.auth.signUp({
          email, password,
          // 이메일 확인을 켜면 메일 링크가 콜백에서 세션 교환 후 온보딩으로 온다(허용 목록에 /auth/callback 있음)
          options: { emailRedirectTo: `${location.origin}/auth/callback?next=/onboarding` },
        });
        if (!error) {
          // 이메일 인증이 켜진 프로젝트면 세션 없이 성공 — 온보딩으로 보내면 로그인으로 튕기므로 안내
          if (!data.session) return setError(t(lang, "auth.errConfirm"));
          return router.push("/onboarding");
        }
        if (/already registered|already exists|user already/i.test(error.message)) return setError(t(lang, "auth.errExists"));
        // 가입 훅(0063) 거절 — 메시지 앞머리로 구분
        if (/signup_region_blocked/.test(error.message)) return setError(t(lang, "auth.errRegion"));
        if (/signup_email_domain_blocked/.test(error.message)) return setError(t(lang, "auth.errDisposable"));
        if (/rate limit/i.test(error.message)) return setError(t(lang, "auth.errRate"));
        setError(t(lang, "auth.errGeneric"));
      }
    } catch {
      setError(t(lang, "auth.errGeneric"));
    } finally {
      setBusy(false);
    }
  }

  const modes: [Mode, string][] = [["signin", t(lang, "auth.signin")], ["signup", t(lang, "auth.signup")]];
  // 보호 경로에서 튕겨 온 경우 왜 여기 왔는지 알려 준다 (/sell 은 판매 전용 문구)
  const notice = next && dest !== "/onboarding" ? t(lang, dest.startsWith("/sell") ? "auth.needLoginSell" : "auth.needLogin") : "";
  const pwInput = "w-full rounded-full bg-white py-3 pl-4 pr-16 text-base shadow-soft placeholder:text-ink-soft";

  return (
    <main className="mx-auto flex min-h-[100dvh] max-w-sm flex-col justify-center gap-4 p-6">
      <div className="mb-1 flex flex-col items-center gap-1">
        <Link href="/" aria-label="TOMO"><Wordmark className="text-3xl" /></Link>
        <p className="text-xs text-ink-soft">{t(lang, "footer.tagline")}</p>
        <h1 className="mt-3 text-[17px] font-extrabold text-ink">{t(lang, mode === "signin" ? "auth.titleSignin" : "auth.titleSignup")}</h1>
      </div>
      {notice && <p role="status" className="rounded-card bg-accent-tint px-4 py-3 text-center text-[13px] font-bold leading-relaxed text-accent-ink">{notice}</p>}
      {/* 한국어는 카카오가 위, 일본어는 구글이 위 */}
      <div className={`flex gap-3 ${lang === "ja" ? "flex-col-reverse" : "flex-col"}`}>
      {/* 카카오 로그인 디자인 가이드: #FEE500 바탕, 검정 85% 글자, 검정 말풍선 심볼 */}
      <button type="button" onClick={() => oauthLogin("kakao")} disabled={busy}
        className="btn flex items-center justify-center gap-2.5 bg-[#FEE500] py-3 text-sm text-black/85 shadow-soft">
        <svg viewBox="0 0 18 18" className="h-4 w-4" aria-hidden>
          <path fill="#000" d="M9 1.5C4.58 1.5 1 4.3 1 7.75c0 2.2 1.46 4.13 3.67 5.24l-.94 3.43c-.08.3.26.54.52.37l4.1-2.71c.21.02.43.03.65.03 4.42 0 8-2.8 8-6.25S13.42 1.5 9 1.5z" />
        </svg>
        {t(lang, "auth.kakao")}
      </button>
      <button type="button" onClick={() => oauthLogin("google")} disabled={busy}
        className="btn flex items-center justify-center gap-2.5 bg-white py-3 text-sm text-ink shadow-soft">
        {/* 구글 공식 4색 G 로고 */}
        <svg viewBox="0 0 18 18" className="h-4 w-4" aria-hidden>
          <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
          <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z" />
          <path fill="#FBBC05" d="M3.97 10.72a5.41 5.41 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z" />
          <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.59A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z" />
        </svg>
        {t(lang, "auth.google")}
      </button>
      {/* LINE 로그인 버튼 가이드: #06C755 바탕, 흰 글자·흰 말풍선 로고. 키가 들어가기 전엔 숨김. 일본어는 맨 위(뒤집힌 순서) */}
      {line && (
        <button type="button" onClick={() => oauthLogin(LINE)} disabled={busy} data-line-login
          className="btn flex items-center justify-center gap-2.5 bg-[#06C755] py-3 text-sm text-white shadow-soft">
          <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden>
            <path fill="#fff" d="M12 2.5C6.48 2.5 2 6.13 2 10.6c0 4 3.55 7.36 8.35 8 .33.07.77.22.88.5.1.25.07.65.03.9l-.14.86c-.04.25-.2 1 .88.54 1.08-.45 5.82-3.43 7.94-5.87C21.4 13.92 22 12.33 22 10.6 22 6.13 17.52 2.5 12 2.5z" />
          </svg>
          {t(lang, "auth.line")}
        </button>
      )}
      </div>
      <p className="text-center text-[11px] text-ink-soft">{t(lang, "auth.or")}</p>
      <div className="flex gap-1.5" role="tablist" aria-label={t(lang, "auth.modeAria")}>
        {modes.map(([v, l]) => (
          <button key={v} type="button" role="tab" aria-selected={mode === v}
            className={`press flex-1 rounded-full py-3 text-[13px] font-bold transition-colors ${
              mode === v ? "bg-tomo-navy text-white shadow-soft" : "bg-white text-ink-soft"}`}
            onClick={() => { setMode(v); setError(""); }}>
            {l}
          </button>
        ))}
      </div>
      {mode === "signup" && !emailSignup ? (
        <p role="status" className="rounded-card bg-accent-tint px-4 py-3 text-center text-[13px] font-bold leading-relaxed text-accent-ink">{t(lang, "auth.googleOnly")}</p>
      ) : (
      <form onSubmit={submit} className="flex flex-col gap-3">
        <label htmlFor="auth-email" className="-mb-1.5 px-1 text-[13px] font-bold text-ink">{t(lang, "auth.email")}</label>
        <input id="auth-email" className="rounded-full bg-white px-4 py-3 text-base shadow-soft placeholder:text-ink-soft" type="email" autoComplete="email"
          placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <label htmlFor="auth-password" className="-mb-1.5 px-1 text-[13px] font-bold text-ink">{t(lang, mode === "signup" ? "auth.passwordHint" : "auth.password")}</label>
        <div className="relative">
          <input id="auth-password" className={pwInput} type={showPw ? "text" : "password"}
            autoComplete={mode === "signin" ? "current-password" : "new-password"}
            value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
          <button type="button" aria-label={t(lang, "auth.showAria")} aria-pressed={showPw} onClick={() => setShowPw(!showPw)}
            className="press absolute inset-y-0 right-1 my-auto h-10 rounded-full px-3 text-[12px] font-bold text-ink-soft">
            {t(lang, showPw ? "auth.hide" : "auth.show")}
          </button>
        </div>
        <button disabled={busy} className="btn bg-tomo-coral-deep py-3 text-sm text-white">
          {busy ? t(lang, "auth.wait") : mode === "signin" ? t(lang, "auth.signin") : t(lang, "auth.signupCta")}
        </button>
      </form>
      )}
      {/* 오류·동의는 폼 밖 — 구글만 가입일 때도 보여야 한다 */}
      {error && <p role="alert" className="text-sm text-tomo-rose">{error}</p>}
      {/* 가입 동의 — 전자상거래·토스 심사 항목 */}
      <p className="text-center text-[11px] leading-relaxed text-ink-soft">
        {t(lang, "auth.consent")} <Link href="/terms" className="underline">{t(lang, "footer.terms")}</Link> · <Link href="/privacy" className="underline">{t(lang, "footer.privacy")}</Link>
      </p>
    </main>
  );
}
