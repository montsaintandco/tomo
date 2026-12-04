import { describe, it, expect, vi, beforeEach } from "vitest";

// 2026-12-03 사고: 운영에서 야후 상세를 못 읽으면 조용히 404 화면이 됐다. 일시 오류와 「없는 상품」을 가르고, 일시 오류는 기록한다.
vi.mock("next/cache", () => ({ unstable_cache: (fn: () => unknown) => fn }));
const fetchWithRetry = vi.fn();
vi.mock("../../lib/market/http", async (orig) => ({ ...(await orig<object>()), fetchWithRetry: (...a: unknown[]) => fetchWithRetry(...a) }));
const report = vi.fn();
vi.mock("../../lib/observe", () => ({ report: (...a: unknown[]) => report(...a) }));

import { loadItemResult, isGoneError, detailHits, detailBudget } from "../../lib/market/item";
import { fleaPause } from "../../lib/market/yahoo-flea";

const html = (body: string, status = 200) => ({ ok: status < 400, status, text: async () => body, json: async () => ({ items: [] }) });
// 플리마 상품 페이지 모양(2026-12-03 z738546624 실측의 필요한 칸만)
const FLEA_PAGE = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
  props: { initialState: { itemsState: { items: { item: { id: "z738546624", title: "ポケモンカード BOX", price: 7300, status: "OPEN", description: "未開封", media: [{ content: { url: "https://img/1.jpg" } }], seller: { id: "s1", nickname: "n" } } } } } },
})}</script></html>`;

beforeEach(() => { fetchWithRetry.mockReset(); report.mockReset(); fleaPause.until = 0; detailHits.clear(); });

describe("상세 실패 종류", () => {
  it("플리마 표본은 정상 파싱", async () => {
    fetchWithRetry.mockImplementation(async (url: string) => (url.includes("/api/v1/search") ? html("") : html(FLEA_PAGE)));
    const r = await loadItemResult("yahoo_flea", "z738546624");
    expect(r.item?.title).toBe("ポケモンカード BOX");
    expect(r.item?.price).toBe(7300);
    expect(report).not.toHaveBeenCalled();
  });

  it("마켓 404 는 없는 상품(조용히 기록, 본문 단서 포함)", async () => {
    fetchWithRetry.mockResolvedValue(html("<html><title>ページが見つかりません</title></html>", 404));
    expect(await loadItemResult("yahoo_flea", "z738546624")).toEqual({ item: null, gone: true });
    expect(report.mock.calls[0][0]).toMatchObject({ quiet: true });
    expect(String(report.mock.calls[0][0].message)).toContain("ページが見つかりません");
  });

  it("차단 화면·403·네트워크 오류는 일시 오류 + 기록(제목 단서 포함)", async () => {
    fetchWithRetry.mockResolvedValue(html("<html><title>Access Denied</title></html>"));
    expect(await loadItemResult("yahoo_flea", "z1234567")).toEqual({ item: null, gone: false });
    expect(report.mock.calls[0][0]).toMatchObject({ quiet: false });
    expect(String(report.mock.calls[0][0].message)).toContain("Access Denied");

    fetchWithRetry.mockResolvedValue(html("", 403));
    expect((await loadItemResult("yahoo_flea", "z1234567")).gone).toBe(false);

    fetchWithRetry.mockRejectedValue(Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } }));
    expect((await loadItemResult("yahoo_flea", "z1234567")).gone).toBe(false);
    expect(String(report.mock.calls.at(-1)![0].message)).toContain("ECONNRESET");
  });

  it("429(과다 요청 차단) 뒤 10분은 야후를 다시 부르지 않는다", async () => {
    fetchWithRetry.mockResolvedValue(html("<title>Yahoo! JAPAN - ご覧になろうとしているページは現在表示できません。</title>", 429));
    expect((await loadItemResult("yahoo_flea", "z1234567")).gone).toBe(false);
    expect(await loadItemResult("yahoo_flea", "z7654321")).toEqual({ item: null, gone: false });
    expect(fetchWithRetry).toHaveBeenCalledTimes(1);
    // 같은 차단 화면은 한 행으로 묶인다(본문 길이를 메시지에 넣지 않음)
    expect(String(report.mock.calls[0][0].message)).toBe("market detail yahoo_flea: Yahoo Flea 429 (Yahoo! JAPAN - ご覧になろうとしているページは現在表示できません。)");
  });

  it("판정 문구", () => {
    expect(isGoneError("Mercari API 404")).toBe(true);
    expect(isGoneError("Yahoo Flea 404 (len 35000, title x)")).toBe(true);
    expect(isGoneError("상품 정보를 찾을 수 없어요 (삭제됐을 수 있어요)")).toBe(true);
    expect(isGoneError("Mercari API 400")).toBe(true);
    expect(isGoneError("Yahoo Flea 403")).toBe(false);
    expect(isGoneError("Yahoo Flea 429 (x)")).toBe(false);
    expect(isGoneError("This operation was aborted")).toBe(false);
    // 2026-12-04: 메루카리 삭제 상품은 403 + InvisibleItemException — 「없음」. 코드 없는 403 은 차단(일시 오류)
    expect(isGoneError("Mercari API 403 (InvisibleItemException)")).toBe(true);
    expect(isGoneError("Mercari API 403")).toBe(false);
  });

  it("쉬는 동안(차단 대기 중) 들어온 요청은 기록하지 않는다 — 429 한 번만", async () => {
    fetchWithRetry.mockResolvedValue(html("<title>x</title>", 429));
    await loadItemResult("yahoo_flea", "z1234567");
    for (let i = 0; i < 5; i++) await loadItemResult("yahoo_flea", "z7654321");
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("마켓별 분당 상한 — 넘으면 마켓을 안 부르고 일시 오류(기록 없음), 1분 뒤 풀림", async () => {
    fetchWithRetry.mockImplementation(async (url: string) => (url.includes("/api/v1/search") ? html("") : html(FLEA_PAGE)));
    for (let i = 0; i < 12; i++) expect((await loadItemResult("yahoo_flea", "z738546624")).item).not.toBeNull();
    const calls = fetchWithRetry.mock.calls.length;
    expect(await loadItemResult("yahoo_flea", "z738546624")).toEqual({ item: null, gone: false });
    expect(fetchWithRetry.mock.calls.length).toBe(calls);
    expect(report).not.toHaveBeenCalled();
    expect(detailBudget("yahoo_flea", Date.now() + 61_000)).toBe(true);
    expect(detailBudget("daangn")).toBe(true); // 상한 없는 소스
  });
});
