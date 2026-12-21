import Link from 'next/link';
import { Section } from '@/components/asset-detail/shared';
import { WHOLE_CASES_SCOPE, WHOLE_CASES_TITLE, type AssetWholeCase } from '@/lib/asset-list/row';

// 「整戶上的案件」一區（#1258）：整戶被分租單位取代、不再列成租賃單位之後，掛在整戶上的案件。
// 資產列表的摘要與資產詳情共用這一個元件，兩頁的字與連結一致。每一件寫明涵蓋整戶，點了開到案件詳情。標題列用詳情既有的 Section。

export default function WholeCases({ cases }: { cases: readonly AssetWholeCase[] }) {
  if (cases.length === 0) return null;
  return (
    <Section title={WHOLE_CASES_TITLE} count={`${cases.length} 件`}>
      <ul className="border-t">
        {cases.map((c) => (
          <li key={c.id} className="border-b">
            <Link href={`/cases/${encodeURIComponent(c.id)}`} className="flex min-h-11 flex-col justify-center gap-0.5 rounded-sm px-1 py-2 text-sm hover:bg-accent/60">
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{c.caseName}</span>
                <span className="text-xs text-muted-foreground">{c.stateLabel}</span>
              </span>
              <span className="break-words text-xs text-muted-foreground">
                {WHOLE_CASES_SCOPE}・主辦：{c.host}
                {c.term ? `・${c.term}` : ''}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  );
}
