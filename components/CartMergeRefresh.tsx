"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

// 로그인 직후 HeaderCounts 가 비로그인 장바구니를 서버로 옮기면(tomo:cart-merged) 장바구니 화면을 다시 그린다
export default function CartMergeRefresh() {
  const router = useRouter();
  useEffect(() => {
    const on = () => router.refresh();
    window.addEventListener("tomo:cart-merged", on);
    return () => window.removeEventListener("tomo:cart-merged", on);
  }, [router]);
  return null;
}
