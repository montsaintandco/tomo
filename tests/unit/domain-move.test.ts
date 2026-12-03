import { describe, it, expect, vi, afterEach } from "vitest";
import { hostRedirect } from "../../proxy";

// 주소 이전(2026-12-03 tomo.airship.click → tomomarket.net)
const SITE = "https://tomomarket.net";
const req = (host: string | null, path = "/", o: Partial<{ method: string; search: string; rsc: boolean }> = {}) =>
  hostRedirect({ host, path, method: o.method ?? "GET", search: o.search ?? "", rsc: o.rsc ?? false }, SITE);

describe("옛 주소·www 301", () => {
  it("옛 주소 화면은 같은 경로·쿼리로 새 주소", () => {
    expect(req("tomo.airship.click", "/listings/abc", { search: "?lang=ja" })).toBe("https://tomomarket.net/listings/abc?lang=ja");
    expect(req("tomo.airship.click", "/")).toBe("https://tomomarket.net/");
    expect(req("TOMO.airship.click:443", "/robots.txt")).toBe("https://tomomarket.net/robots.txt");
    expect(req("www.tomomarket.net", "/global", { method: "HEAD" })).toBe("https://tomomarket.net/global");
  });
  it("API·OAuth 콜백·POST·RSC 는 옛 주소에서도 그대로", () => {
    expect(req("tomo.airship.click", "/api/stripe/webhook")).toBeNull();
    expect(req("tomo.airship.click", "/api")).toBeNull();
    expect(req("tomo.airship.click", "/auth/callback", { search: "?code=x" })).toBeNull();
    expect(req("tomo.airship.click", "/sell", { method: "POST" })).toBeNull();
    expect(req("tomo.airship.click", "/listings/abc", { rsc: true })).toBeNull();
  });
  it("새 주소·내부 점검·모르는 호스트는 그대로(반복 이동 없음)", () => {
    expect(req("tomomarket.net", "/")).toBeNull();
    expect(req("localhost:3000", "/robots.txt")).toBeNull();
    expect(req("0.0.0.0:3000", "/")).toBeNull();
    expect(req(null, "/")).toBeNull();
    expect(req("evil.example", "/")).toBeNull();
    expect(hostRedirect({ host: "tomo.airship.click", path: "/", method: "GET", search: "", rsc: false }, "https://tomo.airship.click")).toBeNull();
  });
});

describe("결제 세션 앱 표시(APP_TAG) 호환", () => {
  const prev = process.env.NEXT_PUBLIC_SITE_URL;
  afterEach(() => { process.env.NEXT_PUBLIC_SITE_URL = prev; vi.resetModules(); });
  it("운영 빌드는 새·옛 표시 둘 다 우리 것", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = SITE; vi.resetModules();
    const { isOwnApp, APP_TAG } = await import("../../lib/stripe");
    expect(APP_TAG).toBe("tomo:https://tomomarket.net");
    expect(isOwnApp("tomo:https://tomomarket.net")).toBe(true);
    expect(isOwnApp("tomo:https://tomo.airship.click")).toBe(true);
    expect(isOwnApp("tomo:local")).toBe(false);
    expect(isOwnApp(undefined)).toBe(false);
    expect(isOwnApp("airship")).toBe(false);
  });
  it("로컬 빌드는 운영 옛 표시를 인정하지 않는다", async () => {
    delete process.env.NEXT_PUBLIC_SITE_URL; vi.resetModules();
    const { isOwnApp } = await import("../../lib/stripe");
    expect(isOwnApp("tomo:local")).toBe(true);
    expect(isOwnApp("tomo:https://tomo.airship.click")).toBe(false);
  });
});