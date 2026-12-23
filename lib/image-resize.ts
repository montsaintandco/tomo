// 업로드 전 클라이언트 변환 — 긴 변 1600px, JPEG 0.85 (~200–400KB). 폰 사진 3~8MB가 2열 그리드 썸네일로 그대로 내려가는 것도 막는다.
// 크기와 상관없이 항상 새로 그린다: 휴대폰 원본에는 촬영 위치(EXIF GPS)가 있어 판매자 집이 드러난다(에어쉽·럭스재팬 후기에서 실제로 있었다, 2026-12-22).
// 못 그리면(HEIC 디코드 실패 등) 던진다 — 원본을 대신 올리지 않는다. GIF 는 움직임이 사라지지 않게 그대로(EXIF 가 없는 형식).
export async function resizeImage(file: File, maxSide = 1600, quality = 0.85): Promise<Blob> {
  if (file.type === "image/gif") return file;
  // 옛 사파리는 from-image 값을 모른다(기본 동작이 회전 반영)
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => createImageBitmap(file));
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const g = canvas.getContext("2d");
  if (!g) throw new Error("photo canvas unavailable");
  g.fillStyle = "#fff"; g.fillRect(0, 0, canvas.width, canvas.height); // 투명 PNG 가 검게 나오지 않게
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
  if (!blob) throw new Error("photo encode failed");
  return blob;
}
type PhotoLike = { name: string; size: number; type: string; lastModified?: number };

/** 판매 폼 사진 합치기 — 이미지만, 같은 파일 중복 제거, 최대 max장. dropped = 넘쳐서 버린 수 */
export function mergePhotos<T extends PhotoLike>(prev: T[], incoming: T[], max = 5): { files: T[]; dropped: number } {
  const key = (f: T) => `${f.name}|${f.size}|${f.lastModified ?? 0}`;
  const seen = new Set(prev.map(key));
  const fresh = incoming.filter((f) => f.type.startsWith("image/") && !seen.has(key(f)) && !!seen.add(key(f)));
  const all = [...prev, ...fresh];
  return { files: all.slice(0, max), dropped: Math.max(0, all.length - max) };
}
