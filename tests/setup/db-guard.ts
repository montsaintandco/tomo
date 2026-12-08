// T11 + 2026-12-08: DB 시험(alice·bob 공용 계정)은 운영 DB(zftztnkczlblnkgaijzc)에서 돌리지 않는다.
// 12/08 로컬 .env.local 이 운영을 가리킨 채 `npm test` 를 돌려 운영에 시험 행이 생겼다(T000064 등). 그래서 로컬에서도 막는다.
// 시험 파일이 import 때 .env.local 을 읽으므로, 여기서 먼저 같은 파일을 읽어 실제로 붙을 주소를 본다.
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const PROD_REF = "zftztnkczlblnkgaijzc";
if (url.includes(PROD_REF) || url.includes("tomomarket.net")) {
  throw new Error(`db-guard: 운영 Supabase(${PROD_REF})로 DB 시험을 돌리려 함. 로컬 Supabase(supabase start)나 시험용 프로젝트 주소를 쓰세요.`);
}
if (process.env.CI && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(url)) {
  throw new Error(`db-guard: CI 에서 로컬 Supabase 가 아닌 주소로 DB 테스트를 돌리려 함 (${url || "비어 있음"})`);
}