import { unstable_cache } from "next/cache";
import { curatedJa, splitKoJaQuery, koJaInline, fixJaTranslation } from "./ko-ja-terms";
import { fixKoTranslation } from "./goods-glossary";
// 번역: 구글 무료 엔드포인트(clients5, dict-chrome-ex 클라이언트) 사용 — API 키 불필요.
// 실패 시 null 반환으로 graceful (발송·등록은 항상 성공, 스펙 §9). 검색어는 MyMemory 2차 폴백.

type Lang = "ko" | "ja";

// 여러 문자열을 한 요청으로 번역. 응답은 입력 순서대로의 배열.
async function googleTranslate(texts: string[], from: Lang, to: Lang): Promise<string[] | null> {
  try {
    const body = new URLSearchParams();
    for (const t of texts) body.append("q", t);
    const res = await fetch(
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${from}&tl=${to}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      }
    );
    if (!res.ok) return null;
    const j: unknown = await res.json();
    if (!Array.isArray(j)) return null;
    // 항목은 보통 문자열, sl=auto 계열 변형에선 [번역, 감지언어] 배열일 수 있음
    const out = j.map((item) =>
      typeof item === "string" ? item : Array.isArray(item) && typeof item[0] === "string" ? item[0] : ""
    );
    if (out.length !== texts.length) return null;
    // 일부 항목만 빈 문자열로 오는 경우가 있다 — 배치 전체를 버리면 10개 중 1개 때문에
    // 나머지 9개도 원문으로 남는다. 빈 항목만 원문 유지하고, 전부 비었을 때만 실패로 본다.
    const filled = out.map((s, i) => s.trim() || texts[i]);
    if (out.every((s) => s.trim().length === 0)) return null;
    return filled;
  } catch {
    return null;
  }
}

// 상품 글 번역은 고유명사 사전을 거친다: 한→일은 사전 말을 일본어로 바꿔 넣고 번역(치이카와→千川 막기),
// 일→한은 번역 뒤 알려진 오역을 고친다(ハチワレ→꿀벌). 일→한 보호·복원은 한 건씩이라 상세 제목(product-title)만 한다
async function translateGoods(texts: string[], from: Lang, to: Lang): Promise<string[] | null> {
  if (from === to) return texts;
  if (from === "ja") return (await googleTranslate(texts, from, to))?.map((s, i) => fixKoTranslation(s, texts[i])) ?? null;
  const out = await googleTranslate(texts.map(koJaInline), from, to);
  if (!out) return null;
  // 일본어가 대부분인 원문은 번역기가 한국어로 돌려보낸다(「ポケモン ミュウ 카드 売ります」→「포켓몬 뮤우 카드 팔아요」) — 그 줄만 원문 그대로 다시 번역하고 교정
  const redo = out.map((s, i) => (HANGUL.test(s) && HANGUL.test(texts[i]) ? i : -1)).filter((i) => i >= 0);
  const again = redo.length ? await googleTranslate(redo.map((i) => texts[i]), from, to) : null;
  redo.forEach((i, k) => { if (again && !HANGUL.test(again[k])) out[i] = again[k]; });
  return out.map((s, i) => fixJaTranslation(s, texts[i]));
}

export async function translateListing(input: {
  title: string; description: string; from: Lang;
}): Promise<{ title: string; description: string } | null> {
  const to = input.from === "ko" ? "ja" : "ko";
  const out = await translateGoods([input.title, input.description], input.from, to);
  return out ? { title: out[0], description: out[1] } : null;
}

export async function translateMessage(body: string, from: Lang): Promise<string | null> {
  const to = from === "ko" ? "ja" : "ko";
  const out = await googleTranslate([body], from, to);
  return out ? out[0] : null;
}

const HANGUL = /[가-힣]/;
const JAPANESE = /[ぁ-んァ-ヶ一-龯]/;

// 2차 폴백 (MyMemory 무료 티어). 검색어처럼 짧은 문자열에만 사용
async function translateQueryFallback(q: string, to: Lang): Promise<string | null> {
  const pair = to === "ja" ? "ko|ja" : "ja|ko";
  try {
    const res = await fetch(
      `https://api.mymemory.translated.net/get?q=${encodeURIComponent(q)}&langpair=${pair}`,
      { signal: AbortSignal.timeout(6000), next: { revalidate: 86400 } }
    );
    if (!res.ok) return null;
    const j = await res.json();
    const out = String(j?.responseData?.translatedText ?? "").trim();
    // 실패 시 원문·경고 문자열이 돌아옴 — 목표 언어 문자가 있어야 채택
    const expect = to === "ja" ? JAPANESE : HANGUL;
    if (!out || out === q || !expect.test(out)) return null;
    return out;
  } catch {
    return null;
  }
}

// 검색어 번역 (외부 마켓 검색용). 이미 목표 언어면 그대로 반환.
// 구글 무료 번역 → MyMemory 폴백 → 원문 순.
export async function translateQueryTo(q: string, to: Lang): Promise<string> {
  const from = to === "ja" ? "ko" : "ja";
  const sourceScript = from === "ko" ? HANGUL : JAPANESE;
  if (!sourceScript.test(q)) return q; // 번역할 원문 문자가 없으면 그대로 (영어 등)
  if (to === "ja") {
    // 고유명사 사전 먼저 — 번역기가 음역으로 망가뜨리는 말(치이카와→千川)을 막는다
    const whole = curatedJa(q);
    if (whole) return whole;
    const pieces = splitKoJaQuery(q);
    if (pieces) {
      const parts = await Promise.all(pieces.map((p) => ("ja" in p ? p.ja : translateRaw(p.ko, from, to))));
      return parts.join(" ");
    }
  }
  return translateRaw(q, from, to);
}

async function translateRaw(q: string, from: Lang, to: Lang): Promise<string> {

  // 같은 인기 검색어는 하루 한 번만 번역 — 검색 요청의 직렬 홉 하나를 없앤다. 실패는 throw로 캐시하지 않음
  const g = await unstable_cache(async () => { const r = await googleTranslate([q], from, to); if (!r) throw new Error("translate"); return r[0]; },
    ["tq", "v1", to, q], { revalidate: 86400 })().catch(() => null);
  if (g) return g;
  return (await translateQueryFallback(q, to)) ?? q;
}

// 하위 호환 별칭 (일본 마켓 검색)
export const translateQueryToJa = (q: string) => translateQueryTo(q, "ja");

// 외부 마켓 상품 제목 일괄 번역 (홈 인기 섹션). 실패 시 null — 호출부는 원문 유지
export async function translateTexts(texts: string[], from: Lang, to: Lang): Promise<string[] | null> {
  if (texts.length === 0) return [];
  return translateGoods(texts, from, to);
}
