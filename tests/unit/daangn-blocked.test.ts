// 2026-12-22: 당근이 자동 조회 확인 절차(AWS WAF, 202 + 빈 본문)를 켜자 「0건」으로 보였다. 차단으로 가른다
import { describe, it, expect, vi } from "vitest";
const fetchWithRetry = vi.fn();
vi.mock("../../lib/market/http", async (orig) => ({ ...(await orig<object>()), fetchWithRetry: (...a: unknown[]) => fetchWithRetry(...a) }));
import { daangnSearch } from "../../lib/market/daangn";
import { classify } from "../../lib/market/health";

describe("당근 차단", () => {
  it("202 확인 절차는 빈 결과가 아니라 차단 오류다", async () => {
    fetchWithRetry.mockResolvedValue(new Response("", { status: 202, headers: { "x-amzn-waf-action": "challenge" } }));
    const e = await daangnSearch("아이폰").catch((x: Error) => x);
    expect(e).toBeInstanceOf(Error);
    expect(classify((e as Error).message)).toBe("blocked");
  });
  it("정상 응답의 빈 목록은 그대로 0건이다", async () => {
    fetchWithRetry.mockResolvedValue(new Response("<html></html>", { status: 200 }));
    expect(await daangnSearch("없는말")).toEqual([]);
  });
});
