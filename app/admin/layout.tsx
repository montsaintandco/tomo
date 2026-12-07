import { createServerSupabase } from "@/lib/supabase/server";
import { getViewer } from "@/lib/listings";
import AdminNav from "@/components/admin/AdminNav";
import OpsBanner from "@/components/admin/OpsBanner";
import { redirect } from "next/navigation";
import { nowMs } from "@/lib/admin-aging";

export const metadata = { robots: { index: false }, title: "운영" };

// 어드민 셸 — 권한 가드 한 곳 + Linear식 사이드바. 사용자 앱 크롬(GNB·푸터·탭바)은 /admin에서 숨긴다
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createServerSupabase();
  const viewer = await getViewer(supabase);
  if (!viewer) redirect("/login?next=/admin");
  if (!viewer.isAdmin) redirect("/");

  // 환불·출금 표(0025·0026)가 아직 없으면 오류 → count null → 0
  // 신고(0033)·오류(0032) 표가 없어도 같은 방식으로 0. 오류는 24시간 안에 다시 난 서버 오류 종류 수
  const dayAgo = new Date(nowMs() - 86_400_000).toISOString();
  // 경매(0048): 의심 표시 + 크론이 늦은 것(마감·미결제 확정 지연). 함수가 없으면 0
  const [disputes, proxy, center, support, me, refunds, payouts, cancelReq, reports, errors, auc, mbc, consign] = await Promise.all([
    supabase.from("transactions").select("id", { count: "exact", head: true }).eq("status", "disputed"),
    supabase.from("proxy_requests").select("id", { count: "exact", head: true }).in("status", ["requested", "approved", "paid", "purchasing", "center_received"]),
    supabase.from("transactions").select("id", { count: "exact", head: true }).in("status", ["shipped_to_center", "center_received"]),
    supabase.from("support_tickets").select("id", { count: "exact", head: true }).eq("status", "open"),
    supabase.from("profiles").select("nickname").eq("id", viewer.id).single(),
    supabase.from("refunds").select("id", { count: "exact", head: true }).in("status", ["pending", "failed"]),
    supabase.from("payouts").select("id", { count: "exact", head: true }).eq("status", "requested"),
    supabase.from("proxy_requests").select("id", { count: "exact", head: true }).eq("status", "paid").not("cancel_requested_at", "is", null),
    supabase.from("reports").select("id", { count: "exact", head: true }).eq("status", "open"),
    supabase.from("error_events").select("id", { count: "exact", head: true }).eq("source", "server").gte("last_at", dayAgo),
    supabase.rpc("auction_ops_counts"),
    supabase.rpc("market_bid_ops_counts"),   // 0052 입찰 대행: 입찰 필요·보류·낙찰 구매 필요·매입 실패. 함수가 없으면 0
    supabase.from("consign_requests").select("id", { count: "exact", head: true }).eq("status", "requested"),   // 0064 위탁 신청 접수
  ]);
  const ac = (auc.data ?? {}) as Record<string, number>;
  const mc = (mbc.data ?? {}) as Record<string, number>;

  return (
    <div className="admin md:flex">
      <AdminNav nickname={me.data?.nickname ?? "운영자"}
        counts={{ disputes: disputes.count ?? 0, proxy: (proxy.count ?? 0) + (cancelReq.count ?? 0), center: center.count ?? 0, support: support.count ?? 0,
          refunds: refunds.count ?? 0, payouts: payouts.count ?? 0, reports: reports.count ?? 0, errors: errors.count ?? 0,
          auctions: (ac.flagged ?? 0) + (ac.live_overdue ?? 0) + (ac.pay_overdue ?? 0),
          marketBids: (mc.to_place ?? 0) + (mc.hold ?? 0) + (mc.to_buy ?? 0) + (mc.capture_failed ?? 0), consign: consign.count ?? 0 }} />
      <main className="min-w-0 flex-1 px-4 py-5 md:px-8 md:py-7">
        <div className="mx-auto max-w-6xl"><OpsBanner />{children}</div>
      </main>
    </div>
  );
}
