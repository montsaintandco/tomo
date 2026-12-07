import { NextResponse } from "next/server";

// 위탁 판매 신청(0064)은 2026-12-07 Ren 결정으로 중단 — 새 신청은 받지 않는다(표·어드민 화면은 남김).
// 판매자는 직접 등록하고, 팔린 뒤 결제가 확인되면 센터로 보낸다
export async function POST() {
  return NextResponse.json({ error: "closed" }, { status: 410 });
}