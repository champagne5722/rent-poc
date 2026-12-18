'use client';

import { useState, useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronDown, CircleCheck, CircleDashed, CircleDot, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/reui/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/reui/ui/tabs';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import type { AssetDetailView } from '@/lib/asset-detail/view';
import type { TimelineGroup } from '@/lib/asset-detail/timeline';
import { FLOW_STATUS_LABEL } from '@/lib/asset-list/flow';
import type { AssetFlowAction } from '@/lib/asset-list/row';
import { NAV_LABEL } from '@/lib/nav/labels';

// 新版資產詳情（#888，規格 docs/ui/daily-tasks.md 的 T8、docs/ui/linear-patterns.md 的 L9，ADR-0113 決議 5）。
// 版型是工作區加屬性欄（WorkspaceFrame，#877），對應 Linear 的專案頁：中間兩個分頁，右側是屬性（健康度、所有權人、管理方、出租方式、動產）。
// 「租賃單位」分頁寫每個租賃單位的流動狀況、出租方式、案件與放在裡面的動產；「案件」分頁把這件資產的全部案件排成一條時間軸：
// 進行中、即將開始、已結束，不依案件種類分開，每一筆點了開到案件詳情。主要動作是「新增案件」，資產自動帶入。
// 流動狀況、出租方式與時間軸的分組都由純函式推導（lib/asset-list、lib/asset-detail），這裡只排版。
// 資料有兩種來源。示範資料（網址的物件代號是示範代號）：標「示範資料」、能切換示範帳號，選了「新增」只說明不寫入。
// 資料庫（#915，網址的編號是物件的營運資料編號）：不標示範、不切換帳號，看得到的範圍由資料庫的讀取政策依登入者決定；
// 建立案件的畫面還沒搬到新版，選了「新增」說明並連到舊版物件頁。畫面兩者共用，差別只在 account 與 accounts 有沒有傳入。

export type AssetDetailTab = 'units' | 'cases';

const GROUP_ICON: Record<TimelineGroup, { icon: LucideIcon; className: string }> = {
  in_progress: { icon: CircleDot, className: 'text-primary' },
  upcoming: { icon: CircleDashed, className: 'text-muted-foreground' },
  ended: { icon: CircleCheck, className: 'text-muted-foreground' },
};

function Section({ title, count, children }: { title: string; count?: string; children: ReactNode }) {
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

const ROW = 'flex min-h-11 items-start gap-2.5 border-b px-1 py-2 text-sm';

export interface AssetDetailNextProps {
  detail: AssetDetailView;
  /** 目前看的是哪一個示範帳號。資料來自資料庫時不傳。 */
  account?: string;
  /** 看得到這件資產的示範帳號。資料來自資料庫時不傳。 */
  accounts?: readonly { email: string; label: string }[];
  /** 先開哪個分頁。 */
  tab?: AssetDetailTab;
}

export default function AssetDetailNext({ detail, account, accounts, tab = 'units' }: AssetDetailNextProps) {
  const router = useRouter();
  const [pending, startSwitch] = useTransition();
  const [current, setCurrent] = useState<AssetDetailTab>(tab);
  // 對話框關閉時只把 open 關掉、留著內容，淡出的過程中字才不會消失
  const [initiating, setInitiating] = useState<AssetFlowAction | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const demoView = account !== undefined && accounts !== undefined ? { account, accounts } : null;
  const demo = demoView !== null;
  const query = (email: string) => `ui=next&account=${encodeURIComponent(email)}`;
  const withQuery = (path: string) => (demoView ? `${path}?${query(demoView.account)}` : path);
  const switchAccount = (email: string) => startSwitch(() => router.push(`/properties/${encodeURIComponent(detail.id)}?${query(email)}${current === 'cases' ? '&tab=cases' : ''}`));
  const caseName = initiating?.label.replace(/^新增/, '') ?? '';

  return (
    <>
      <WorkspaceFrame
        title={detail.title}
        trail={[{ label: NAV_LABEL.properties, href: withQuery('/properties') }]}
        tag={
          <>
            <Badge variant="outline">{detail.healthLabel}</Badge>
            {demo && <Badge variant="outline">示範資料</Badge>}
          </>
        }
        context={
          <>
            {detail.units.length} 個租賃單位・{detail.caseCount} 件案件
          </>
        }
        actions={
          <div className="flex min-w-0 flex-wrap items-center gap-2" aria-busy={pending}>
            {detail.actions.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm">
                    新增案件
                    <ChevronDown aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuLabel>這件資產能新增的案件</DropdownMenuLabel>
                  {detail.actions.map((a) => (
                    <DropdownMenuItem
                      key={a.kind}
                      onSelect={() => {
                        setInitiating(a);
                        setDialogOpen(true);
                      }}
                    >
                      {a.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {demoView && (
              <Select value={demoView.account} onValueChange={switchAccount}>
                <SelectTrigger size="sm" className="max-w-full" aria-label="示範帳號">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  {demoView.accounts.map((a) => (
                    <SelectItem key={a.email} value={a.email}>
                      {a.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        }
        aside={{ facts: detail.facts }}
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
          </TabsContent>

          <TabsContent value="cases" className="flex flex-col gap-8">
            {detail.timeline.length === 0 ? (
              <p className="text-sm text-muted-foreground">這件資產目前沒有你看得到的案件。{detail.actions.length > 0 && '要新增，用上方的「新增案件」。'}</p>
            ) : (
              detail.timeline.map((g) => {
                const { icon: Icon, className } = GROUP_ICON[g.group];
                return (
                  <Section key={g.group} title={g.label} count={`${g.entries.length} 件`}>
                    <ol className="border-t">
                      {g.entries.map((e) => (
                        <li key={e.id} className="border-b">
                          <Link href={withQuery(`/cases/${encodeURIComponent(e.id)}`)} className="flex min-h-11 items-start gap-2.5 rounded-sm px-1 py-2 text-sm hover:bg-accent/60">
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
          </TabsContent>
        </Tabs>
      </WorkspaceFrame>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{initiating?.label}</DialogTitle>
            <DialogDescription>
              {demo
                ? `這是示範資料，不會寫入任何東西。正式版會開啟建立${caseName}的畫面，並自動帶入「${detail.title}」這件資產。`
                : `新版還沒有建立${caseName}的畫面。請到舊版物件頁的「案件」區新增，「${detail.title}」這件資產會自動帶入。`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            {!demo && (
              <Button size="sm" variant="secondary" asChild>
                <Link href={`/properties/${encodeURIComponent(detail.id)}`}>開啟舊版物件頁</Link>
              </Button>
            )}
            <DialogClose asChild>
              <Button size="sm" variant="outline">{demo ? '知道了' : '關閉'}</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
