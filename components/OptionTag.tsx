import { t, type Lang } from "@/lib/i18n";

// 고른 옵션 표시(메루카리 Shops) — 원문 그대로(번역하지 않는다: 운영자·고객이 마켓 화면과 같은 글자로 맞춰 본다)
export default function OptionTag({ lang, name, className = "" }: { lang: Lang; name: string; className?: string }) {
  return (
    <p className={`mt-0.5 text-[12px] font-bold text-tomo-coral-deep ${className}`} data-option>
      {t(lang, "option.label")}: <span lang="ja">{name}</span>
    </p>
  );
}
