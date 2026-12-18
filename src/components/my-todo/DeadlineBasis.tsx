import type { ReactNode } from 'react';
import type { MyTodoBasis } from '@/lib/my-todo/row';

// 期限的依據（#871、#900）：我的待辦的右側摘要與新版案件詳情共用，兩處的字樣必須相同。
// 依法規的期限附條文；組織預設的期限寫「組織預設」與理由，不得寫成法定。

export const BASIS_LIST = 'grid grid-cols-[96px_1fr] gap-x-4 gap-y-2.5 text-sm';

export function BasisItem({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

/** 依據的明細列：來源、規則、起算點、條文、說明或理由。 */
export default function DeadlineBasis({ basis }: { basis: MyTodoBasis }) {
  return (
    <dl className={BASIS_LIST}>
      <BasisItem label="來源">{basis.originLabel}</BasisItem>
      <BasisItem label="規則">{basis.label}</BasisItem>
      <BasisItem label="起算點">{basis.startPoint}</BasisItem>
      {basis.legalBasis.length > 0 && (
        <BasisItem label="條文">
          <ul className="space-y-1">
            {basis.legalBasis.map((article) => (
              <li key={article}>{article}</li>
            ))}
          </ul>
        </BasisItem>
      )}
      {basis.note && <BasisItem label={basis.origin === 'statutory' ? '說明' : '理由'}>{basis.note}</BasisItem>}
    </dl>
  );
}
