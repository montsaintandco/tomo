// T1 판매자 조건(2026-12-11, memory/work/tomo/seller-terms-plan-20261210.md) 문자열. 형식: "키": ["한국어", "日本語"]. lib/i18n.ts 의 D 에 펼쳐 들어간다.
export const SELLER_TERMS_I18N = {
  // 1. 국경 간 직거래 배송지(결제 전 필수)
  "pay.err.needAddress": ["해외 배송 결제에는 배송지가 필요해요. 배송지를 골라 주세요.", "海外配送の決済にはお届け先が必要です。お届け先を選んでください。"],
  "pay.err.addressGone": ["고른 배송지를 찾지 못했어요. 다시 골라 주세요.", "選んだお届け先が見つかりませんでした。もう一度選んでください。"],
  "addrpick.title": ["배송지 선택", "お届け先の選択"],
  "addrpick.help": ["이 주소로 보내요. 판매자에게는 보이지 않아요(센터가 보내요).", "この住所へお届けします。出品者には表示されません（センターから発送します）。"],
  "addrpick.empty": ["저장된 배송지가 없어요.", "登録済みのお届け先がありません。"],
  "addrpick.add": ["배송지 추가하기", "お届け先を追加する"],
  "addrpick.pay": ["이 주소로 결제하기", "この住所で決済へ進む"],
  "addrpick.cancel": ["닫기", "閉じる"],
  "tx.shipTo": ["배송지", "お届け先"],
} as const satisfies Record<string, readonly [string, string]>;
