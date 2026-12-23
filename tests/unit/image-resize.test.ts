import { afterEach, describe, expect, it, vi } from "vitest";
import { resizeImage } from "../../lib/image-resize";

// 원본에는 촬영 위치가 있을 수 있다 — 어떤 경우에도 원본을 돌려주지 않는지 본다(움직이는 GIF 만 예외)
const photo = (size: number, type = "image/jpeg") => new File([new Uint8Array(size)], "a.jpg", { type });
const copy = new Blob(["copy"], { type: "image/jpeg" });
function browser(w: number, h: number, out: Blob | null = copy) {
  const canvas = { width: 0, height: 0, getContext: () => ({ fillRect() {}, drawImage() {} }), toBlob: (cb: (b: Blob | null) => void) => cb(out) };
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: w, height: h, close() {} })));
  vi.stubGlobal("document", { createElement: () => canvas });
  return canvas;
}
afterEach(() => vi.unstubAllGlobals());

describe("resizeImage — 올리는 사진에 촬영 위치를 남기지 않는다", () => {
  it("이미 작은 사진도 원본이 아니라 새로 그린 사본을 준다", async () => {
    const c = browser(800, 600);
    expect(await resizeImage(photo(1000))).toBe(copy);
    expect([c.width, c.height]).toEqual([800, 600]);
  });
  it("큰 사진은 긴 변 1600px 로 줄인다", async () => {
    const c = browser(3024, 4032);
    expect(await resizeImage(photo(1000))).toBe(copy);
    expect([c.width, c.height]).toEqual([1200, 1600]);
  });
  it("읽지 못하거나 그리지 못하면 원본을 주지 않고 던진다", async () => {
    browser(800, 600, null);
    await expect(resizeImage(photo(1000))).rejects.toThrow();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => { throw new Error("decode"); }));
    await expect(resizeImage(photo(1000, "image/heic"))).rejects.toThrow();
    await expect(resizeImage(photo(1000, ""))).rejects.toThrow();
  });
  it("GIF 는 움직임을 지키려고 그대로 둔다", async () => {
    const gif = photo(1000, "image/gif");
    expect(await resizeImage(gif)).toBe(gif);
  });
});