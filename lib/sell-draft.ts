// 비로그인 판매·위탁 입력 보존(2026-12-07). 「등록」을 누르면 여기 저장 → 로그인(이메일 확인 새 탭 포함) → /sell 이 불러온다.
// localStorage(같은 브라우저 모든 탭), 24시간 지나면 버린다. 사진은 줄인 JPEG data URL — 용량이 넘치면 사진만 빼고 저장한다.
export const SELL_DRAFT_KEY = "tomo_sell_draft";
export const CONSIGN_DRAFT_KEY = "tomo_consign_draft";
const TTL_MS = 24 * 3600_000;

export function readDraft<T>(key: string): (T & { at: number }) | null {
  try {
    const d = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!d || typeof d.at !== "number" || Date.now() - d.at > TTL_MS) { localStorage.removeItem(key); return null; }
    return d;
  } catch { return null; }
}

/** 저장. 사진(photos)까지 저장했으면 true, 사진을 빼고 저장했으면 false */
export function saveDraft(key: string, d: Record<string, unknown>): boolean {
  try { localStorage.setItem(key, JSON.stringify({ ...d, at: Date.now() })); return true; }
  catch {
    try { localStorage.setItem(key, JSON.stringify({ ...d, photos: [], at: Date.now() })); } catch { /* 저장 불가(사생활 모드 등) — 입력은 화면에만 */ }
    return false;
  }
}

export const clearDraft = (key: string) => { try { localStorage.removeItem(key); } catch { /* 무시 */ } };
/** 로그인·온보딩 뒤 갈 곳 — 판매·위탁 입력이 남아 있으면 그 화면으로 */
export const afterAuthPath = () => readDraft(CONSIGN_DRAFT_KEY) ? "/sell?mode=consign" : readDraft(SELL_DRAFT_KEY) ? "/sell" : "/";

export const blobToDataUrl = (b: Blob) => new Promise<string>((ok, no) => {
  const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(b);
});
export async function dataUrlToFile(url: string, name: string): Promise<File> {
  const b = await (await fetch(url)).blob();
  return new File([b], name, { type: b.type || "image/jpeg" });
}
