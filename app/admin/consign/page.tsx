import { createServerSupabase } from "@/lib/supabase/server";
import { PageHeader, Panel, Table, Pill, FilterTabs, fmtDate, money, type Tone } from "@/components/admin/ui";
import ConsignStatus from "@/components/admin/ConsignStatus";

const CONSIGN_META: Record<string, { label: string; tone: Tone }> = {
  requested: { label: "접수", tone: "red" }, received: { label: "센터 도착", tone: "amber" }, listed: { label: "등록 완료", tone: "green" },
  returned: { label: "반송", tone: "gray" }, cancelled: { label: "취소", tone: "gray" },
};

// 위탁 판매 신청(0064) — 판매자가 한국 센터로 보낸 물건. 상자 받는 사람 칸의 「(CS…)」로 맞춘다.
// 도착하면 「센터 도착」, 센터가 상품을 올리면 「등록 완료」. 수수료·정산 규칙은 아직 없다(신청자에게 개별 연락)
export default async function AdminConsignPage(props: { searchParams: Promise<{ status?: string }> }) {
  const { status = "open" } = await props.searchParams;
  const supabase = await createServerSupabase();
  let q = supabase.from("consign_requests")
    .select("id, code, contact, item_desc, qty, expected_price, currency, ship_date, status, admin_note, created_at, profiles(nickname, country)")
    .order("created_at", { ascending: false }).limit(200);
  if (status === "open") q = q.in("status", ["requested", "received"]);
  else if (status !== "all") q = q.eq("status", status);
  const { data, error } = await q;
  const rows = (data ?? []) as unknown as {
    id: string; code: string; contact: string; item_desc: string; qty: number; expected_price: number | null; currency: string; ship_date: string | null;
    status: string; admin_note: string | null; created_at: string; profiles: { nickname: string; country: string } | null;
  }[];

  return (
    <>
      <PageHeader title="위탁 신청" sub="판매 화면 「위탁 판매」로 들어온 신청이에요. 상자 받는 사람 칸의 (CS 번호)로 맞추고 상태를 바꿔 주세요" />
      <FilterTabs base="/admin/consign" param="status" current={status}
        options={[{ value: "open", label: "처리 중" }, { value: "listed", label: "등록 완료" }, { value: "returned", label: "반송" }, { value: "cancelled", label: "취소" }, { value: "all", label: "전체" }]} />
      {error && <p className="mb-2 text-tomo-rose">목록을 읽지 못했어요: {error.message}</p>}
      <Panel>
        <Table head={["번호", "접수", "신청자", "연락처", "물건", "희망가", "발송 예정", "상태", ""]} empty="위탁 신청이 없어요">
          {rows.map((r) => (
            <tr key={r.id} className="align-top">
              <td className="tnum whitespace-nowrap font-semibold">{r.code}</td>
              <td className="a-faint tnum whitespace-nowrap">{fmtDate(r.created_at)}</td>
              <td className="whitespace-nowrap">{r.profiles?.nickname ?? "—"}<span className="a-faint ml-1 text-[11px]">{r.profiles?.country}</span></td>
              <td className="select-all whitespace-nowrap">{r.contact}</td>
              <td className="max-w-[360px]"><p className="whitespace-pre-wrap">{r.item_desc}</p><p className="a-faint text-[12px]">{r.qty}개</p>
                {r.admin_note && <p className="mt-1 rounded-md bg-[var(--a-active)] px-2 py-1 text-[12px]">메모: {r.admin_note}</p>}</td>
              <td className="tnum whitespace-nowrap">{r.expected_price != null ? money(r.expected_price, r.currency) : "—"}</td>
              <td className="tnum whitespace-nowrap">{r.ship_date ?? "—"}</td>
              <td><Pill tone={CONSIGN_META[r.status]?.tone ?? "gray"}>{CONSIGN_META[r.status]?.label ?? r.status}</Pill></td>
              <td className="text-right"><ConsignStatus id={r.id} status={r.status} note={r.admin_note ?? ""} /></td>
            </tr>
          ))}
        </Table>
      </Panel>
    </>
  );
}
