// 비로그인 장바구니(쿠키 tomo_cart) — 서버(/cart·/api/cart)·브라우저(헤더 배지·삭제) 양쪽에서 쓰는 순수 함수. "use client" 를 붙이지 않는다.
// 줄 = [external_items.id, variant_id]. 가격·이름은 담지 않는다 — 화면은 external_items(서버가 마켓에서 다시 읽은 값)에서 읽는다.
// 로그인하면 HeaderCounts 가 /api/cart/merge 로 서버 장바구니(cart_items)에 옮기고 쿠키를 지운다.
export const GUEST_CART_COOKIE = "tomo_cart";
export const GUEST_CART_MAX = 30; // 쿠키 4KB 안(한 줄 최대 약 85자)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VARIANT = /^([A-Za-z0-9]{8,40})?$/;

export type GuestLine = [itemId: string, variantId: string];

export function parseGuestCart(raw: string | undefined | null): GuestLine[] {
  if (!raw) return [];
  try {
    let s = raw;
    for (let i = 0; i < 3 && s.startsWith("%"); i++) s = decodeURIComponent(s); // 한 번 또는 두 번 인코딩된 값 모두 받는다(Next 쿠키 API 는 값을 다시 인코딩한다)
    const v: unknown = JSON.parse(s);
    if (!Array.isArray(v)) return [];
    const seen = new Set<string>();
    return v.flatMap((x): GuestLine[] => {
      if (!Array.isArray(x) || typeof x[0] !== "string" || typeof x[1] !== "string" || !UUID.test(x[0]) || !VARIANT.test(x[1])) return [];
      const k = guestLineId(x[0], x[1]);
      if (seen.has(k)) return [];
      seen.add(k);
      return [[x[0], x[1]]];
    }).slice(0, GUEST_CART_MAX);
  } catch { return []; }
}

/** 쿠키 값(브라우저 document.cookie 용, 한 번 인코딩). Next res.cookies.set 에는 guestCartJson 을 넘긴다(Next 가 인코딩한다) */
export const guestCartJson = (lines: GuestLine[]) => JSON.stringify(lines.slice(0, GUEST_CART_MAX));
export const serializeGuestCart = (lines: GuestLine[]) => encodeURIComponent(guestCartJson(lines));

/** 화면 줄 번호(비로그인) — cart_items.id 대신 쓴다 */
export const guestLineId = (itemId: string, variantId: string) => `${itemId}~${variantId}`;

/** 같은 줄이 있으면 그대로, 없으면 맨 앞에 넣는다(최근 담은 순). 가득 차면 가장 오래된 줄을 뺀다 */
export function addGuestLine(lines: GuestLine[], itemId: string, variantId: string): GuestLine[] {
  if (lines.some(([i, v]) => i === itemId && v === variantId)) return lines;
  return [[itemId, variantId] as GuestLine, ...lines].slice(0, GUEST_CART_MAX);
}

/** 쿠키 속성 — 30일, 사이트 전체. 브라우저(삭제)가 고쳐 써야 하므로 httpOnly 아님 */
export const GUEST_CART_MAX_AGE = 30 * 24 * 3600;

/** 브라우저: document.cookie 에서 읽기 */
export function readGuestCartCookie(cookie: string): GuestLine[] {
  const hit = cookie.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${GUEST_CART_COOKIE}=`));
  return parseGuestCart(hit?.slice(GUEST_CART_COOKIE.length + 1));
}

/** 브라우저: 쿠키 다시 쓰기(빈 목록이면 지운다) */
export function writeGuestCartCookie(lines: GuestLine[]) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = lines.length
    ? `${GUEST_CART_COOKIE}=${serializeGuestCart(lines)}; Path=/; Max-Age=${GUEST_CART_MAX_AGE}; SameSite=Lax${secure}`
    : `${GUEST_CART_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}
