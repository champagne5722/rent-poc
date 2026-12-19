import type { ReactNode } from 'react';

// 資產詳情各區共用的小件：金額格式與區塊標題。

export const money = (n: number) => `$${n.toLocaleString('en-US')}`;

export function Section({ title, count, children }: { title: string; count?: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <div className="flex min-h-9 items-center gap-2 text-sm">
        <h2 className="font-medium">{title}</h2>
        {count && <span className="text-muted-foreground tabular-nums">{count}</span>}
      </div>
      {children}
    </section>
  );
}
