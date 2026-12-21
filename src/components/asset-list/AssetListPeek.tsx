'use client';

import { useState } from 'react';
import Link from 'next/link';
import { FLOW_STATUS_LABEL, FLOW_STATUS_ORDER, nextFlowFilter, onlyWithFlow, type FlowStatus } from '@/lib/asset-list/flow';
import type { AssetFact, AssetListRow, AssetUnit, MovableAssetRow, PropertyAssetRow } from '@/lib/asset-list/row';
import { cn } from '@/lib/utils';
import WholeCases from './WholeCases';

// 資產列表的右側摘要（#873）。物件：基本資料、持有、健康度與原因、租賃單位（每個單位的流動狀況、出租方式、案件與放在那裡的動產）。
// 動產：類別、數量、位置、持有、使用狀態。文字都由列帶來，這裡只排版；唯一的狀態是「租賃單位」段的流動狀況篩選。

const LIST = 'grid grid-cols-[96px_1fr] gap-x-4 gap-y-2.5 text-sm';

function Facts({ facts }: { facts: readonly AssetFact[] }) {
  return (
    <dl className={LIST}>
      {facts.map((f, i) => (
        <div key={i} className="contents">
          <dt className="text-muted-foreground">{f.label}</dt>
          <dd className="min-w-0 break-words">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 text-sm font-medium">{title}</h2>
      {children}
    </section>
  );
}

function UnitItem({ unit }: { unit: AssetUnit }) {
  return (
    <li className="space-y-2 border-b py-3 text-sm last:border-b-0">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium">{unit.label}</span>
        <span className={cn('shrink-0 text-xs', unit.flow === 'idle' ? 'text-muted-foreground' : 'text-foreground')}>{FLOW_STATUS_LABEL[unit.flow]}</span>
      </div>
      <dl className={LIST}>
        {/* legacy-term-ok: 「出租方式」是 ADR-0104 決議 1 的詞，不是舊用詞「出租方」 */}
        <dt className="text-muted-foreground">出租方式</dt>
        <dd>{unit.rentalMode ?? '還沒有出租安排'}</dd>
        <dt className="text-muted-foreground">案件</dt>
        <dd className="min-w-0 break-words">
          {unit.cases.length === 0 ? (
            <span className="text-muted-foreground">沒有進行中的案件</span>
          ) : (
            <ul className="space-y-1">
              {unit.cases.map((c, i) => (
                <li key={i}>
                  {c.caseName}（{c.stateLabel}）<span className="text-muted-foreground">，{c.host}{c.term ? `，${c.term}` : ''}</span>
                </li>
              ))}
            </ul>
          )}
        </dd>
        {unit.movables.length > 0 && (
          <>
            <dt className="text-muted-foreground">放在這裡的動產</dt>
            <dd className="min-w-0 break-words">{unit.movables.map((m) => (m.quantity && m.quantity > 1 ? `${m.name} ×${m.quantity}` : m.name)).join('、')}</dd>
          </>
        )}
      </dl>
    </li>
  );
}

function PropertyPeek({ row, timelineHref, initialFlow }: { row: PropertyAssetRow; timelineHref?: string; initialFlow: FlowStatus | null }) {
  // 段首的狀況數字是篩選按鈕：點了只留該狀況的租賃單位，再點取消
  const [only, setOnly] = useState<FlowStatus | null>(initialFlow);
  const units = onlyWithFlow(row.units, only);
  return (
    <div className="space-y-8">
      <Section title="基本資料">
        <Facts facts={row.basics} />
      </Section>

      {row.established && (
        <Section title="持有">
          <Facts facts={[{ label: '持有方式', value: row.holding.text }, ...row.holding.lines]} />
        </Section>
      )}

      <Section title="健康度">
        <p className="text-sm font-medium">{row.stateText}</p>
        {row.healthReasons.length > 0 ? (
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
            {row.healthReasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">沒有需要處理的事。</p>
        )}
      </Section>

      {row.established && (
        <section>
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            <h2 className="text-sm font-medium">租賃單位</h2>
            <div role="group" aria-label="依流動狀況篩選租賃單位" className="flex flex-wrap items-center gap-1.5">
              {FLOW_STATUS_ORDER.filter((s) => row.flowCounts[s] > 0).map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={only === s}
                  onClick={() => setOnly(nextFlowFilter(only, s))}
                  className={cn('min-h-7 rounded-md border px-2 text-xs transition-colors', only === s ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}
                >
                  {FLOW_STATUS_LABEL[s]} <span className="tabular-nums">{row.flowCounts[s]}</span>
                </button>
              ))}
            </div>
          </div>
          <ul>
            {units.map((u) => (
              <UnitItem key={u.label} unit={u} />
            ))}
          </ul>
          {row.wholeCases && row.wholeCases.length > 0 && (
            <div className="mt-6">
              <WholeCases cases={row.wholeCases} />
            </div>
          )}
          {timelineHref && (
            <Link href={timelineHref} className="mt-3 inline-flex min-h-6 items-center text-sm underline underline-offset-2">
              看這件資產的全部案件（時間軸）
            </Link>
          )}
        </section>
      )}
    </div>
  );
}

function MovablePeek({ row }: { row: MovableAssetRow }) {
  return (
    <div className="space-y-8">
      <Section title="基本資料">
        <Facts facts={row.facts} />
      </Section>
    </div>
  );
}

/** timelineHref：這件資產的詳情頁「案件」分頁（#888）；沒有詳情頁的列不給。initialFlow：從列表的流動狀況數字點進來時，租賃單位先只留該狀況（#1111）。 */
export default function AssetListPeek({ row, timelineHref, initialFlow = null }: { row: AssetListRow; timelineHref?: string; initialFlow?: FlowStatus | null }) {
  return row.view === 'property' ? <PropertyPeek row={row} timelineHref={timelineHref} initialFlow={initialFlow} /> : <MovablePeek row={row} />;
}
