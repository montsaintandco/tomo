import { describe, it, expect } from "vitest";
import { koJaInline, fixJaTranslation, splitKoJaQuery } from "../../lib/ko-ja-terms";
import { fixKoTranslation, segmentByGlossary } from "../../lib/goods-glossary";

// 2026-12-07 상품명 번역 고유명사 — 한→일은 번역 전 치환, 일→한은 번역 뒤 오역 교정
describe("상품명 번역 사전", () => {
  it("한→일: 사전 말·판매 문구를 일본어로 바꿔 넣는다", () => {
    expect(koJaInline("치이카와 하치와레 인형 팝니다")).toBe("ちいかわ ハチワレ 인형 売ります");
    expect(koJaInline("먼작귀 우사기 키링")).toBe("ちいかわ うさぎ 키링");
    expect(koJaInline("미니소 치이카와 배스볼 낱개 판매")).toBe("MINISO ちいかわ バスボール バラ売り");
    expect(koJaInline("치이카와인형\n2개")).toBe("ちいかわ 인형\n2개");
  });
  it("한→일: 「뮤」는 떨어진 낱말일 때만", () => {
    expect(koJaInline("포켓몬 뮤 카드")).toBe("ポケモン ミュウ 카드");
    expect(koJaInline("뮤지컬 티켓")).toBe("뮤지컬 티켓");
    expect(splitKoJaQuery("뮤지컬")).toBeNull();
  });
  it("한→일: 남은 오역 교정", () => {
    expect(fixJaTranslation("千川人形がポップします", "치이카와 인형 팝니다")).toBe("ちいかわ人形が売ります");
    expect(fixJaTranslation("ポケモンミューカード", "포켓몬 뮤 카드")).toBe("ポケモンミュウカード");
  });
  it("일→한: 목록 일괄 번역 오역 교정", () => {
    expect(fixKoTranslation("치이카와 꿀벌 봉제 장미 판매", "ちいかわ ハチワレ ぬいぐるみ バラ売り")).toBe("치이카와 하치와레 인형 낱개 판매");
    expect(fixKoTranslation("MINISO 미니소 치이카와 농구", "MINISO ミニソ ちいかわ バスボール")).toBe("MINISO 미니소 치이카와 배스볼");
    expect(fixKoTranslation("치이카와 토끼 키 체인", "ちいかわ うさぎ キーホルダー")).toBe("치이카와 우사기 키링");
    expect(fixKoTranslation("토끼 인형", "うさぎ ぬいぐるみ")).toBe("토끼 인형");
  });
  it("일→한 용어집: 새 용어", () => {
    expect(segmentByGlossary("ミニソ バスボール ミュウ").filter((s) => s.ko).map((s) => s.ko)).toEqual(["미니소", "배스볼", "뮤"]);
  });
});
