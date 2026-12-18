import { DOCUMENT_STATUS_LABELS, SPINE_STEPS, SPINE_STEP_LABELS } from '@/lib/case-model';
import type { CaseListRow } from '@/lib/case-list/row';
import { statusPresentation } from '@/lib/status-presentation';
import { cn } from '@/lib/utils';

// 案件列表的右側摘要（#872）：六步走到哪一步、被哪一件前提擋住、到簽約的文件項目，以及案件的基本資料。
// 步驟、前提與項目狀態都由 case-model 推導後放在列上，這裡只顯示。

const LIST = 'grid grid-cols-[96px_1fr] gap-x-4 gap-y-2.5 text-sm';

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

export default function CaseListPeek({ row, caseName }: { row: CaseListRow; caseName: string }) {
  const current = SPINE_STEPS.indexOf(row.step);
  return (
    <div className="space-y-8">
      <dl className={LIST}>
        <Item label="案件">{caseName}</Item>
        <Item label="狀態">{statusPresentation('case', row.state).label}</Item>
        {row.source === 'demo' && <Item label="資料">示範資料，還沒寫進資料庫</Item>}
        {row.blockedBy.length > 0 && <Item label="被擋住">等{row.blockedBy.join('、')}生效</Item>}
        {row.facts.map((fact) => (
          <Item key={fact.label} label={fact.label}>
            {fact.value}
          </Item>
        ))}
      </dl>

      <section>
        <h2 className="mb-3 text-sm font-medium">走到哪一步</h2>
        <ol className="space-y-1.5 text-sm">
          {SPINE_STEPS.map((step, i) => (
            <li key={step} aria-current={i === current ? 'step' : undefined} className={cn('flex items-center gap-2', i > current && 'text-muted-foreground', i === current && 'font-medium')}>
              <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', i <= current ? 'bg-foreground' : 'bg-border')} />
              {SPINE_STEP_LABELS[step]}
              {i === current && <span className="sr-only">（目前）</span>}
            </li>
          ))}
        </ol>
      </section>

      {row.documents.length > 0 && (
        <section>
          <h2 className="mb-3 text-sm font-medium">
            到簽約的進度 <span className="tabular-nums text-muted-foreground">{row.progress.done}/{row.progress.total}</span>
          </h2>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2.5 text-sm">
            {row.documents.map((d, i) => (
              <div key={i} className="contents">
                <dt className="min-w-0 break-words">
                  {d.title}
                  {!d.required && <span className="text-muted-foreground">（選填）</span>}
                </dt>
                <dd className={cn('text-right', d.status !== 'done' && 'text-muted-foreground')}>{DOCUMENT_STATUS_LABELS[d.status]}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}
