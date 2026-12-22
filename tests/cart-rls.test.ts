// tests/cart-rls.test.ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { config } from "dotenv";
config({ path: ".env.local" });
const TEST_PASSWORD = process.env.TEST_PASSWORD ?? "test-pass-1234"; // 운영 테스트 계정 비번은 .env.local (git 밖)

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

let alice: SupabaseClient, bob: SupabaseClient;
let aliceId: string;
let itemId: string;
let itemFetchedAt = "";

async function signIn(tag: string): Promise<[SupabaseClient, string]> {
  const c = createClient(url, anonKey, { auth: { persistSession: false } });
  const { data, error } = await c.auth.signInWithPassword({ email: `tomo.test.${tag}@gmail.com`, password: TEST_PASSWORD });
  if (error) throw error;
  return [c, data.user!.id];
}

beforeAll(async () => {
  [alice, aliceId] = await signIn("alice");
  [bob] = await signIn("bob");
  // external_items는 admin/service_role만 쓴다 — 기존 시드된 아무 항목을 빌린다
  // create_proxy_order는 15분 지난 캐시를 거부(stale guard, 0035 — 이전 24h) — 가장 최근 항목을 빌리고, 그마저 오래됐으면 주문 테스트만 건너뛴다
  const { data } = await alice.from("external_items").select("id, fetched_at").eq("status", "active")
    .order("fetched_at", { ascending: false }).limit(1).maybeSingle();
  if (!data) throw new Error("external_items가 비어 있음 — /global에서 상품 하나 열어 캐시를 만들고 재실행");
  itemId = data.id;
  itemFetchedAt = data.fetched_at;
  await alice.from("cart_items").delete().eq("user_id", aliceId);
});

afterAll(async () => { await alice.from("cart_items").delete().eq("user_id", aliceId); });

describe("cart_items RLS", () => {
  it("owner can insert and read own row", async () => {
    const { error } = await alice.from("cart_items").insert({ user_id: aliceId, external_item_id: itemId, note: "M" });
    expect(error).toBeNull();
    const { data } = await alice.from("cart_items").select("note").eq("user_id", aliceId);
    expect(data?.map((r) => r.note)).toEqual(["M"]);
  });
  it("others see nothing and cannot insert for someone else", async () => {
    const { data } = await bob.from("cart_items").select("*").eq("user_id", aliceId);
    expect(data).toEqual([]);
    const { error } = await bob.from("cart_items").insert({ user_id: aliceId, external_item_id: itemId });
    expect(error).not.toBeNull();
  });
});

describe("proxy_orders", () => {
  it("cannot be inserted directly", async () => {
    const { error } = await alice.from("proxy_orders").insert({
      user_id: aliceId, currency: "KRW", subtotal: 1, intl_shipping: 0, service_fee: 0, total: 1, rate: 1,
      payment_method: "card", ship_name: "a", ship_phone: "0", ship_postal: "0", ship_address: "x",
    });
    expect(error).not.toBeNull();
  });
  it("create_proxy_order builds an order with per-item requests and saves address", async (ctx) => {
    if (Date.now() - new Date(itemFetchedAt).getTime() > 14 * 60 * 1000) {
      console.warn("cart test: 캐시가 15분 넘게 오래됨(0035) — 15분 경계는 tests/price-check.db.test.ts 가 본다 — /global에서 상품 하나 열어 갱신 후 재실행하면 주문 테스트도 돈다");
      ctx.skip();
    }
    const { data: o, error } = await alice.rpc("create_proxy_order", {
      p_item_ids: [itemId], p_method: "card",
      p_ship_name: "앨리스", p_ship_phone: "01000000000", p_ship_postal: "04000", p_ship_address: "서울 마포구 1", p_ship_note: "",
    });
    expect(error).toBeNull();
    expect(o.status).toBe("pending_payment");
    expect(o.total).toBe(o.subtotal + o.intl_shipping + o.service_fee);
    expect(o).toMatchObject({ fee_model: "v2", service_fee: 0, intl_shipping: 0 }); // 0070: 한국 고객 × 일본 마켓은 1차에 상품가만, 수수료·배송비는 2차
    const { data: reqs } = await alice.from("proxy_requests").select("id, status").eq("order_id", o.id);
    expect(reqs?.length).toBe(1);
    expect(reqs?.[0].status).toBe("requested");
    // 0028 이후 profiles.ship_* 는 본인도 열 단위로 못 읽는다 — 주문 스냅샷으로 확인
    const { data: p } = await alice.from("proxy_orders").select("ship_name").eq("id", o.id).single();
    expect(p?.ship_name).toBe("앨리스");
    // 정리: 대기 주문 취소 → 하위 요청도 cancelled
    const { data: c } = await alice.rpc("cancel_proxy_order", { p_id: o.id });
    expect(c.status).toBe("cancelled");
    const { data: after } = await alice.from("proxy_requests").select("status").eq("order_id", o.id);
    expect(after?.every((r) => r.status === "cancelled")).toBe(true);
  });
});
