import type { ReactNode } from 'react';

// 案件詳情概況各區共用的小零件：狀態標籤的樣式對照，與「標籤加值」的一列。
// 通知出租人（#1050）、轉租同意確認書的交付與更正 email 的確認（#1051）都用它，狀態的外觀與列的版型才一致。

/** 狀態的語氣對應 Badge 的樣式。文字另寫，不只靠顏色。 */
export const BADGE_VARIANT = { done: 'secondary', current: 'outline', todo: 'outline', error: 'destructive' } as const;

/** 標籤加值的一列：標籤在左，值在右；長值（email、地址）能換行。 */
export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-9 items-baseline gap-3 border-b px-1 py-1.5 text-sm">
      <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
    </div>
  );
}
