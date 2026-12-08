import type { MetadataRoute } from "next";
import { SITE_URL } from "../lib/site";

// 색인 허용: 홈·상품·정보·법적 페이지. 차단: 개인 화면·API·결제 흐름·검색 결과.
// 외부 상품 상세(/global/<마켓>/<id>)는 막지 않는다 — 페이지의 noindex,follow 를 구글이 읽어야 URL 만 색인되는 일이 없다(08-seo-tech).
// 검색 결과(?q=)는 질의마다 끝없이 생기는 얇은 페이지 — 크롤 예산만 쓴다. `?lang=ja` 변형은 막지 않는다.
// 규칙을 넓히면 상품 상세까지 막힌다 → tests/unit/seo-rules.test.ts 가 허용·차단 주소를 고정한다.
const DISALLOW = [
  "/admin", "/mypage", "/chat", "/api", "/order", "/transactions", "/cart", "/login", "/onboarding", "/sell", "/proxy", "/profile",
  "/*?q=", "/*&q=",
];

// AI 학습·대량 수집 봇: 해외 마켓 상품 상세(/global/<마켓>/<id>)만 막는다(Ren 2026-12-04 「AI 봇 ㄱ」). 12/04 실측 GPTBot·ClaudeBot 이 상세를 6시간에 약 48,000건 받아 갔다.
// 우리 글(안내·FAQ·직거래 상품·/global 목록)은 계속 읽게 둔다. AI 검색 봇(OAI-SearchBot·ChatGPT-User·PerplexityBot·Claude-SearchBot)은 * 규칙 그대로.
// 전용 그룹은 * 의 Disallow 를 물려받지 않으므로 DISALLOW 를 같이 넣는다.
const BULK_BOTS = ["GPTBot", "ClaudeBot", "anthropic-ai", "CCBot", "Bytespider", "Amazonbot", "Applebot-Extended", "meta-externalagent", "meta-webindexer", "GoogleOther", "GoogleOther-Image", "GoogleOther-Video", "Diffbot", "ImagesiftBot", "PetalBot"];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: DISALLOW },
      { userAgent: BULK_BOTS, allow: "/", disallow: [...DISALLOW, "/global/"] },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}