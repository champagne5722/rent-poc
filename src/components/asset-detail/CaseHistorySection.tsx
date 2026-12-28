'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { CaseEndReason, CaseHistoryEntry } from '@/lib/case-history';
import { statusPresentation } from '@/lib/status-presentation';
import { Section } from './shared';

// 資產詳情「案件」分頁的出租履歷區（#1178，#1028 使用者故事 14、ADR-0094「結束：把結果寫回資產」）。
// 資料來自 GET /api/properties/[id]/case-history（#1038）：每次結束的出租案件一列，新的在前。
// 自己組織的案件（caseId 不是 null）能點進案件詳情；別的組織的案件只顯示內容，不給連結。唯讀，沒有任何按鈕。

export const END_REASON_LABEL: Record<CaseEndReason, string> = {
  expiry: '到期',
  early_termination: '提前終止',
  renewal: '續約',
  before_start_cancellation: '起租前解除（沒有起租）',
  owner_release: '屋主結束此案件',
  handover: '舊制移交',
  unspecified: '未說明',
};

function periodText(e: CaseHistoryEntry): string {
  if (!e.periodStart && !e.periodEnd) return '期間未記錄';
  return `${e.periodStart ?? '未記錄'} 至 ${e.periodEnd ?? '未記錄'}`;
}

function Entry({ entry }: { entry: CaseHistoryEntry }) {
  const kind = statusPresentation('caseKind', entry.caseKind).label;
  const body = (
    <span className="min-w-0 flex-1">
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium">{kind}</span>
        <span className="text-xs text-muted-foreground">{END_REASON_LABEL[entry.endReason]}</span>
      </span>
      <span className="mt-0.5 block break-words text-xs text-muted-foreground">
        {periodText(entry)}・結束日 {entry.endedOn}
      </span>
      {entry.endReasonText && <span className="mt-0.5 block break-words text-xs">原因：{entry.endReasonText}</span>}
    </span>
  );
  const row = 'flex min-h-11 items-start gap-2.5 px-1 py-2 text-sm';
  return (
    <li className="border-b">
      {entry.own && entry.caseId ? (
        <Link href={`/cases/${encodeURIComponent(entry.caseId)}`} className={`${row} rounded-sm hover:bg-accent/60`}>
          {body}
        </Link>
      ) : (
        <div className={row}>{body}</div>
      )}
    </li>
  );
}

export function CaseHistoryList({ entries }: { entries: CaseHistoryEntry[] }) {
  if (entries.length === 0) {
    return <p className="border-t pt-3 text-sm text-muted-foreground">還沒有出租履歷。案件結案、終止或到期後，會自動寫進這裡。</p>;
  }
  return (
    <ol className="border-t">
      {entries.map((e, i) => (
        <Entry key={`${e.caseId ?? 'other'}-${e.endedOn}-${i}`} entry={e} />
      ))}
    </ol>
  );
}

type Loaded = { status: 'loading' } | { status: 'error' } | { status: 'ready'; entries: CaseHistoryEntry[] };

export default function CaseHistorySection({ propertyId }: { propertyId: string }) {
  const [state, setState] = useState<Loaded>({ status: 'loading' });
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/properties/${encodeURIComponent(propertyId)}/case-history`)
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        return (await res.json()) as { data: CaseHistoryEntry[] };
      })
      .then((body) => !cancelled && setState({ status: 'ready', entries: body.data }))
      .catch(() => !cancelled && setState({ status: 'error' }));
    return () => {
      cancelled = true;
    };
  }, [propertyId]);

  return (
    <Section title="出租履歷" count={state.status === 'ready' ? `${state.entries.length} 筆` : undefined}>
      {state.status === 'loading' && <p className="border-t pt-3 text-sm text-muted-foreground">讀取中…</p>}
      {state.status === 'error' && <p role="alert" className="border-t pt-3 text-sm text-destructive">讀不到出租履歷，請重新整理頁面再試一次。</p>}
      {state.status === 'ready' && <CaseHistoryList entries={state.entries} />}
    </Section>
  );
}
