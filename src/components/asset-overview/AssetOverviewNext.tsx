'use client';

import { useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Building2, CircleAlert, CircleCheck, CircleDashed, Clock, Package, TriangleAlert, type LucideIcon } from 'lucide-react';
import ReuiRoot from '@/components/reui/ReuiRoot';
import { Badge } from '@/components/reui/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/ui/select';
import type { AssetHealth } from '@/lib/asset-list/row';
import type { AssetOverview, OverviewRow, OverviewSection } from '@/lib/asset-overview/derive';
import { NAV_LABEL } from '@/lib/nav/labels';
import { cn } from '@/lib/utils';

// 新版資產總覽（#889，ADR-0113 決議 2 到 4）：屋主的入口，用清冊的形式。
// 最上方是總數，下面依資產分類分段（不動產、動產），每段有小計；每一列有健康度的燈號與原因、目前的流動。
// 小計與總數用件數，不顯示估值、報酬率與投資建議（P0-20 規則 5）。件數與健康度都由 lib/asset-overview 推導，這裡只排版。
// 服務類列出但不計入件數（data-model 的資產清冊）；不再使用的動產預設不列出。
// 點一列開到資產詳情（#888）。動產沒有自己的詳情頁：放在物件裡的開到那件物件，沒有位置的沒有連結。
// 讀資料庫時（#916）沒有帳號切換與「示範資料」標示；帶示範帳號（網址的 account）時才有，那是示範資料。

const HEALTH_ICON: Record<AssetHealth, LucideIcon> = {
  at_risk: CircleAlert,
  attention: TriangleAlert,
  on_track: CircleCheck,
  no_business: CircleDashed,
  not_established: Clock,
};

// 風險與注意用語意色，其餘用淡色；不單靠顏色，燈號旁一定有字
const HEALTH_TONE: Record<AssetHealth, string> = {
  at_risk: 'text-destructive',
  attention: 'text-foreground',
  on_track: 'text-muted-foreground',
  no_business: 'text-muted-foreground',
  not_established: 'text-muted-foreground',
};

// 讀資料庫時的健康度只判斷租約到期、空置與修繕；其餘的來源還沒有寫入資料庫，寫明，免得「正常」被當成沒有問題的保證
const HEALTH_COVERAGE_NOTE = '健康度目前依租約到期、空置與修繕判斷；租金逾期、押金結算與當事人確認的資料還沒接上。';

const ROW_GRID = 'grid items-center gap-x-4 md:grid-cols-[minmax(0,2fr)_9rem_minmax(0,1.6fr)_minmax(0,1.2fr)]';

function Lamp({ row }: { row: OverviewRow }) {
  const Icon = row.health ? HEALTH_ICON[row.health] : Package;
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-sm', row.health ? HEALTH_TONE[row.health] : 'text-foreground')}>
      <Icon aria-hidden className="size-4 shrink-0" />
      {row.healthLabel}
    </span>
  );
}

function RowBody({ row, category }: { row: OverviewRow; category: OverviewSection['category'] }) {
  const Icon = category === 'property' ? Building2 : Package;
  return (
    <>
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 break-words text-sm font-medium">{row.title}</span>
        </div>
        {row.reasons.length > 0 && <p className="mt-0.5 pl-6 text-xs text-muted-foreground">{row.reasons.join('；')}</p>}
        {row.location && <p className="mt-0.5 pl-6 text-xs text-muted-foreground">{row.location}</p>}
        {!row.counted && row.health === null && <p className="mt-0.5 pl-6 text-xs text-muted-foreground">服務類，不計入件數</p>}
      </div>
      <Lamp row={row} />
      <span className="min-w-0 text-sm">{row.currentFlow}</span>
      <span className="min-w-0 text-sm text-muted-foreground">{row.flowSummary}</span>
    </>
  );
}

function Section({ section, notes }: { section: OverviewSection; notes: string[] }) {
  const headingId = `overview-${section.category}`;
  return (
    <section aria-labelledby={headingId} className="mt-8">
      <div className="flex items-baseline gap-2 border-b pb-2">
        <h2 id={headingId} className="text-sm font-medium">
          {section.label}
        </h2>
        <span className="text-sm text-muted-foreground tabular-nums">
          <span className="font-medium text-foreground">{section.count}</span> 件
        </span>
      </div>
      {section.rows.length === 0 ? (
        <p className="py-4 text-sm text-muted-foreground">沒有使用中的{section.label}。</p>
      ) : (
        <ul>
          {section.rows.map((row) => (
            <li key={row.id} className="border-b last:border-b-0">
              {row.href ? (
                <Link href={row.href} className={cn(ROW_GRID, 'min-h-11 py-2 transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring')}>
                  <RowBody row={row} category={section.category} />
                </Link>
              ) : (
                <div className={cn(ROW_GRID, 'min-h-11 py-2')}>
                  <RowBody row={row} category={section.category} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {notes.map((n) => (
        <p key={n} className="mt-2 text-xs text-muted-foreground">
          {n}
        </p>
      ))}
    </section>
  );
}

function notCountedText({ retired, service, notEstablished }: AssetOverview['notCounted']): string | null {
  const parts = [
    ...(notEstablished > 0 ? [`尚未成立的登錄申請 ${notEstablished} 件`] : []),
    ...(retired > 0 ? [`不再使用的動產 ${retired} 件`] : []),
    ...(service > 0 ? [`服務 ${service} 項`] : []),
  ];
  return parts.length > 0 ? `不計入：${parts.join('、')}` : null;
}

export interface AssetOverviewNextProps {
  overview: AssetOverview;
  /** 示範資料才有：目前看的是哪一個示範帳號，與可切換的帳號。讀資料庫時都沒有。 */
  account?: string;
  accounts?: readonly { email: string; label: string }[];
}

export default function AssetOverviewNext({ overview, account, accounts }: AssetOverviewNextProps) {
  const router = useRouter();
  const [pending, startSwitch] = useTransition();
  const switchAccount = (email: string) => startSwitch(() => router.push(`/owner?ui=next&account=${encodeURIComponent(email)}`));
  const empty = overview.sections.every((s) => s.rows.length === 0);
  const excluded = notCountedText(overview.notCounted);

  return (
    <ReuiRoot className="mx-auto w-full max-w-5xl">
      <header className="flex min-h-12 items-center gap-3 border-b pb-3">
        <h1 className="shrink-0 text-base font-medium">{NAV_LABEL.overview}</h1>
        {accounts && account !== undefined && (
          <>
            <Badge variant="outline">示範資料</Badge>
            <div className="ml-auto min-w-0" aria-busy={pending}>
              <Select value={account} onValueChange={switchAccount}>
                <SelectTrigger size="sm" className="max-w-full" aria-label="示範帳號">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  {accounts.map((a) => (
                    <SelectItem key={a.email} value={a.email}>
                      {a.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </>
        )}
      </header>

      {empty ? (
        <p className="py-10 text-center text-sm text-muted-foreground">目前沒有資產。你的物件與動產，或你受託的物件，會出現在這裡。</p>
      ) : (
        <>
          <div className="pt-6">
            <p className="text-sm text-muted-foreground">資產總數</p>
            <p className="mt-1 flex items-baseline gap-1.5 tabular-nums">
              <span className="text-4xl font-semibold leading-none">{overview.total}</span>
              <span className="text-sm">件</span>
            </p>
            <p className="mt-2 text-xs text-muted-foreground">
              {overview.sections.map((s) => `${s.label} ${s.count} 件`).join('・')}
              {excluded ? `。${excluded}` : ''}
            </p>
            {!accounts && <p className="mt-1 text-xs text-muted-foreground">{HEALTH_COVERAGE_NOTE}</p>}
          </div>
          {overview.sections.map((s) => (
            <Section
              key={s.category}
              section={s}
              notes={s.category === 'movable' && s.rows.some((r) => !r.href) ? ['動產沒有自己的詳情頁：放在物件裡的開到那件物件，沒有位置的沒有連結。'] : []}
            />
          ))}
        </>
      )}
    </ReuiRoot>
  );
}
