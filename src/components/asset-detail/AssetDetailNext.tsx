'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ChevronDown, CircleCheck, CircleDashed, CircleDot, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/reui/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/reui/ui/tabs';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import CreateCaseDialog from '@/components/case-create/CreateCaseDialog';
import { Button } from '@/components/reui/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/reui/ui/dropdown-menu';
import { hasCreateScreen } from '@/lib/case-create/entries';
import type { NewCaseKind } from '@/lib/property-case-entry';
import AddSubletUnitDialog from './AddSubletUnitDialog';
import ArchiveAssetButton from './ArchiveAssetButton';
import HostedListings from './HostedListings';
import OwnershipRosterSection from './OwnershipRosterSection';
import ListingSection from './ListingSection';
import CaseHistorySection from './CaseHistorySection';
import WholeCases from '@/components/asset-list/WholeCases';
import { Section } from './shared';
import type { AssetDetailView } from '@/lib/asset-detail/view';
import type { TimelineGroup } from '@/lib/asset-detail/timeline';
import { FLOW_STATUS_LABEL } from '@/lib/asset-list/flow';
import { NAV_LABEL } from '@/lib/nav/labels';

// 新版資產詳情（#888，規格 docs/ui/daily-tasks.md 的 T8、docs/ui/linear-patterns.md 的 L9，ADR-0113 決議 5）。
// 版型是工作區加屬性欄（WorkspaceFrame，#877），對應 Linear 的專案頁：中間兩個分頁，右側是屬性（健康度、所有權人、管理方、出租方式、動產）。
// 「租賃單位」分頁寫每個租賃單位的流動狀況、出租方式、案件與放在裡面的動產；「案件」分頁把這件資產的全部案件排成一條時間軸：
// 進行中、即將開始、已結束，不依案件種類分開，每一筆點了開到案件詳情。
// 流動狀況、出租方式與時間軸的分組都由純函式推導（lib/asset-list、lib/asset-detail），這裡只排版。
// 示範站與正式站用同一套畫面（#981）：沒有「示範資料」標示與示範帳號切換，連結不帶 ?account=。
// 屬性欄上方的動作列出能新增的案件（ADR-0113 決議 4）：五種案件都有建立畫面（#946、#947、#948），建立後導到新版文件頁。
// 舊網址 /contracts/new 與申請詳情的擬約連結帶 create 參數進來時，直接開對話框。

export type AssetDetailTab = 'units' | 'cases';

const GROUP_ICON: Record<TimelineGroup, { icon: LucideIcon; className: string }> = {
  in_progress: { icon: CircleDot, className: 'text-primary' },
  upcoming: { icon: CircleDashed, className: 'text-muted-foreground' },
  ended: { icon: CircleCheck, className: 'text-muted-foreground' },
};

/** 資產列表的列選單與資產詳情的動作選單同一個名稱。 */
const FLOW_MENU_LABEL = '發起流動';

const ROW = 'flex min-h-11 items-start gap-2.5 border-b px-1 py-2 text-sm';

export interface AssetDetailNextProps {
  detail: AssetDetailView;
  /** 先開哪個分頁。 */
  tab?: AssetDetailTab;
  /** 進頁就開建立對話框：舊的建立網址（#947）帶來的案件種類與來源申請。 */
  create?: { kind: NewCaseKind; requestId?: string };
}

export default function AssetDetailNext({ detail, tab = 'units', create }: AssetDetailNextProps) {
  const [current, setCurrent] = useState<AssetDetailTab>(tab);
  const [createOpen, setCreateOpen] = useState(create !== undefined);
  // 對話框關閉時只把 open 關掉、留著內容，淡出的過程中字才不會消失
  const [creating, setCreating] = useState<{ kind: NewCaseKind; requestId?: string }>(create ?? { kind: 'lease' });
  const creatable = detail.actions.filter((a) => hasCreateScreen(a.kind));
  const manage = detail.management;

  return (
    <>
      <CreateCaseDialog
        open={createOpen}
        onOpenChange={(next) => {
          setCreateOpen(next);
          // 舊網址帶來的 create 與 request 參數用過就拿掉，重新整理不會再開對話框
          if (!next && create && typeof window !== 'undefined') {
            const url = new URL(window.location.href);
            url.searchParams.delete('create');
            url.searchParams.delete('request');
            window.history.replaceState(window.history.state, '', url);
          }
        }}
        asset={{ id: detail.id, title: detail.title }}
        initialKind={creating.kind}
        initialRequestId={creating.requestId}
        canCreate={detail.canCreateCase}
        occupiedUnitIds={detail.occupiedUnitIds}
      />
      <WorkspaceFrame
        title={detail.title}
        trail={[{ label: NAV_LABEL.properties, href: '/properties' }]}
        tag={
          <>
            <Badge variant="outline">{detail.healthLabel}</Badge>
            {detail.management?.archived && <Badge variant="outline">已封存</Badge>}
          </>
        }
        context={
          <>
            {detail.units.length} 個租賃單位・{detail.caseCount} 件案件
          </>
        }
        aside={{ facts: detail.facts }}
        actions={
          <>
            {creatable.length > 0 && (
              // 和資產列表的列選單同一個名稱與做法（ADR-0113 決議 4）：能新增的案件種類收進一個選單，主要動作只有這一顆
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm">
                    {FLOW_MENU_LABEL}
                    <ChevronDown aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuLabel>{FLOW_MENU_LABEL}</DropdownMenuLabel>
                  {creatable.map((a) => (
                    <DropdownMenuItem
                      key={a.kind}
                      onSelect={() => {
                        setCreating({ kind: a.kind as NewCaseKind });
                        setCreateOpen(true);
                      }}
                    >
                      {a.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {manage?.canManage && !manage.archived && <AddSubletUnitDialog propertyId={detail.id} title={detail.title} />}
            {manage?.canArchive && <ArchiveAssetButton id={detail.id} title={detail.title} archived={manage.archived} />}
          </>
        }
      >
        {detail.healthReasons.length > 0 && (
          <Section title="需要處理">
            <ul className="list-disc space-y-1 border-t pl-6 pt-3 text-sm">
              {detail.healthReasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </Section>
        )}
        <Tabs value={current} onValueChange={(v) => setCurrent(v as AssetDetailTab)} className="gap-4">
          <TabsList variant="line" className="h-10 w-full justify-start border-b">
            <TabsTrigger value="units" className="min-h-9 flex-none px-3 text-sm">
              租賃單位 <span className="ml-1 tabular-nums text-muted-foreground">{detail.units.length}</span>
            </TabsTrigger>
            <TabsTrigger value="cases" className="min-h-9 flex-none px-3 text-sm">
              案件 <span className="ml-1 tabular-nums text-muted-foreground">{detail.caseCount}</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="units" className="flex flex-col gap-8">
            <Section title="租賃單位" count={`${detail.units.length} 個`}>
              <ul className="border-t">
                {detail.units.map((u) => (
                  <li key={u.label} className={`${ROW} flex-col gap-1.5`}>
                    <div className="flex w-full items-baseline justify-between gap-3">
                      <span className="font-medium">{u.label}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{FLOW_STATUS_LABEL[u.flow]}</span>
                    </div>
                    <dl className="grid w-full grid-cols-[6em_1fr] gap-x-3 gap-y-1">
                      {/* legacy-term-ok: 「出租方式」是 ADR-0104 決議 1 的詞，不是舊用詞「出租方」 */}
                      <dt className="text-muted-foreground">出租方式</dt>
                      <dd>{u.rentalMode ?? '還沒有出租安排'}</dd>
                      <dt className="text-muted-foreground">案件</dt>
                      <dd className="min-w-0 break-words">
                        {u.cases.length === 0 ? (
                          <span className="text-muted-foreground">沒有進行中的案件</span>
                        ) : (
                          u.cases.map((c) => `${c.caseName}（${c.stateLabel}）`).join('、')
                        )}
                      </dd>
                    </dl>
                  </li>
                ))}
              </ul>
            </Section>

            {detail.wholeCases && <WholeCases cases={detail.wholeCases} />}

            {detail.listing && <ListingSection view={detail.listing} />}

            {detail.hostedListings && <HostedListings listings={detail.hostedListings} />}

            <Section title="動產" count={`${detail.movables.filter((m) => !m.service).length} 項`}>
              {detail.movables.length === 0 ? (
                <p className="border-t pt-3 text-sm text-muted-foreground">這件資產裡沒有你登記的動產。</p>
              ) : (
                <ul className="border-t">
                  {detail.movables.map((m, i) => (
                    <li key={`${m.name}-${m.place}-${i}`} className={ROW}>
                      <span className="min-w-0 flex-1 break-words">
                        {m.name}
                        {m.quantity && m.quantity > 1 ? ` ×${m.quantity}` : ''}
                        {m.service && <span className="text-muted-foreground">（服務）</span>}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {m.place}・{m.holding}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            {manage && <OwnershipRosterSection roster={manage.ownershipRoster} />}
          </TabsContent>

          <TabsContent value="cases" className="flex flex-col gap-8">
            {detail.timeline.length === 0 ? (
              <p className="text-sm text-muted-foreground">這件資產目前沒有你看得到的案件。</p>
            ) : (
              detail.timeline.map((g) => {
                const { icon: Icon, className } = GROUP_ICON[g.group];
                return (
                  <Section key={g.group} title={g.label} count={`${g.entries.length} 件`}>
                    <ol className="border-t">
                      {g.entries.map((e) => (
                        <li key={e.id} className="border-b">
                          <Link href={`/cases/${encodeURIComponent(e.id)}`} className="flex min-h-11 items-start gap-2.5 rounded-sm px-1 py-2 text-sm hover:bg-accent/60">
                            <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${className}`} />
                            <span className="min-w-0 flex-1">
                              <span className="flex flex-wrap items-baseline gap-x-2">
                                <span className="font-medium">{e.caseName}</span>
                                <span className="text-xs text-muted-foreground">{e.stateLabel}</span>
                              </span>
                              <span className="mt-0.5 block break-words text-xs text-muted-foreground">
                                {e.term ?? '期間還沒有定'}・主辦：{e.host}・{e.units.join('、')}
                              </span>
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ol>
                  </Section>
                );
              })
            )}
            <CaseHistorySection propertyId={detail.id} />
          </TabsContent>
        </Tabs>
      </WorkspaceFrame>
    </>
  );
}
