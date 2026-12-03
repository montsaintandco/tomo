// 사이트 절대 URL — canonical·OG·sitemap·결제 리다이렉트의 기준. 운영 주소가 바뀌면 NEXT_PUBLIC_SITE_URL만 바꾼다.
// 기본값은 운영 주소(2026-12-03 tomomarket.net 으로 이전). 옛 Vercel 주소는 되돌리기용이라 기본값에 두지 않는다.
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://tomomarket.net").replace(/\/$/, "");

// 옛 운영 주소. 서버는 계속 받는다: 사람이 여는 페이지는 proxy.ts 가 SITE_URL 로 301, /api/**·/auth/** 는 그대로 동작
// (크론·웹훅·에어쉽 운영 API·전환 전에 연 결제창 복귀가 끊기지 않게).
export const LEGACY_SITE_URLS = ["https://tomo.airship.click"] as const;
export const LEGACY_HOSTS: readonly string[] = LEGACY_SITE_URLS.map((u) => new URL(u).host);
