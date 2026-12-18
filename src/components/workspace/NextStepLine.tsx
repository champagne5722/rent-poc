// 標題下的一行狀態：現在卡在哪一步、誰負責（#877）。取代詳情頁的「下一步」卡片，動作移到屬性欄上方。
// 只排文字。內容由各頁的純函式決定（case-next-step、contract-next-step）。

import type { ReactNode } from 'react';
import type { StatusTone } from '@/lib/status-presentation';
import { cn } from '@/lib/utils';

export interface NextStepLineProps {
  headline: string;
  /** 負責的人；還沒有人負責（例如等前提案件生效）時不寫。 */
  owner?: string | null;
  detail?: string | null;
  tone: StatusTone;
  /** 跟著這一步的輔助操作，例如簽署連結。不放主要動作。 */
  children?: ReactNode;
}

const DOT: Record<StatusTone, string> = {
  neutral: 'bg-muted-foreground',
  progress: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-status-warn',
  error: 'bg-destructive',
};

export default function NextStepLine({ headline, owner, detail, tone, children }: NextStepLineProps) {
  return (
    <section aria-label="下一步" className="flex flex-col gap-1 text-sm">
      <div className="flex flex-wrap items-center gap-x-2">
        <span aria-hidden className={cn('size-2 shrink-0 rounded-full', DOT[tone])} />
        <h2 className="font-medium">{headline}</h2>
        {owner && <span className="text-muted-foreground">負責人：{owner}</span>}
      </div>
      {detail && <p className="text-muted-foreground">{detail}</p>}
      {children && <div className="mt-2">{children}</div>}
    </section>
  );
}
