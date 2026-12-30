'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { CircleAlertIcon, CircleCheckIcon, CircleDashedIcon, CircleDotIcon } from 'lucide-react';
import type { AppSidebarData } from '@/components/reui/blocks/sidebar-07/app-sidebar';
import { EMPTY_SIDEBAR, PageShell, sidebarFromPreview } from '@/components/reui/blocks/sidebar-07/page-shell';
import type { AccountActions } from '@/components/reui/blocks/sidebar-07/nav-user';
import { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import type { ShellPreviewData } from '@/components/reui/blocks/sidebar-07/shell-data';
import { Alert, AlertDescription } from '@/components/reui/official/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/reui/official/ui/alert-dialog';
import { Button } from '@/components/reui/official/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/reui/official/ui/empty';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/reui/official/ui/item';
import { Separator } from '@/components/reui/official/ui/separator';
import { Skeleton } from '@/components/reui/official/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/official/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/reui/official/ui/tabs';
import { visibleSections } from './detail-sections';

// 詳情頁的版型（#1353、ADR-0119）：和 DashboardListTemplate 同一層，外框是官方的 sidebar-07（blocks/sidebar-07/page-shell.tsx）。
// 由上而下：頁首（標題、狀態標籤、一行脈絡、右端的主要動作）、下一步、屬性、頁籤、分區。
// 下一步排在屬性前面：一眼看到現在要做什麼，和正式頁 components/case-detail/CaseDetailNext.tsx 的主欄相同。
// 內容一律以資料傳入：分區是幾種固定的區塊（項目列、表格、成對的欄位、要再次確認的動作、一句話），換一頁詳情只換資料。
// 元件全部是官方工具裝的（official/ui），這裡只排版，不寫顏色與尺寸的值。
// 不能復原的動作一律先開官方的確認對話框。原型不寫入資料：確認後只在頁首下方顯示結果（result）。
// 換成官方外觀的正式頁（#1394，docs/agents/ui.md 的「正式頁登記使用官方外框」）傳 sidebar（真實的選單與登入身分），
// 並用 actionNode、項目的 extra、頁籤的 after 與 content 放真實的動作元件與頁籤內容；版面與原型相同。

type Status = React.ComponentProps<typeof StatusTag>['status'];

/** 要再次確認的動作。主要動作與危險動作共用。 */
export interface DetailConfirm {
  label: string;
  variant: 'primary' | 'danger';
  /** 不能按時寫原因，按鈕停用，原因寫在旁邊。 */
  disabledReason?: string;
  dialog: { title: string; description: string; lines?: readonly string[]; confirm: string; cancel: string };
  /** 確認後顯示的結果。 */
  result: string;
}

export type DetailTone = 'done' | 'current' | 'todo' | 'error';

/** 項目列的一列，例如文件項目、前提案件。 */
export interface DetailItem {
  id: string;
  title: string;
  /** 標題後面的補充，例如「（選填）」「（簽署中）」。 */
  suffix?: string;
  /** 下一行的說明。 */
  note?: string | null;
  /** 右端的狀態字。 */
  meta: string;
  tone: DetailTone;
  /** 有網址時標題是連結。 */
  href?: string;
  /** 這一列輪到使用者處理的事：右端多一顆按鈕，按下先開確認對話框（和頁首的主要動作同一個元件）。 */
  action?: DetailConfirm;
  /** 正式頁：這一列底下的真實動作元件（例如重送、撤回）。 */
  extra?: ReactNode;
}

export type DetailBlock =
  | { kind: 'items'; items: readonly DetailItem[] }
  | { kind: 'table'; columns: readonly { key: string; label: string }[]; rows: readonly { id: string; cells: Record<string, string>; muted?: boolean }[] }
  | { kind: 'pairs'; groups: readonly { id: string; pairs: readonly { label: string; value: string | readonly string[] }[] }[] }
  | { kind: 'confirm'; lines: readonly string[]; action: DetailConfirm }
  | { kind: 'text'; text: string };

export interface DetailSection {
  id: string;
  title: string;
  /** 標題旁的數字，例如 1/2。 */
  count?: string;
  block: DetailBlock;
}

export interface DetailTab {
  key: string;
  label: string;
  /** 頁籤名稱旁的筆數，例如文件的份數。 */
  count?: number;
  /** 有分區時畫分區；沒有時寫 pending（還沒做的頁籤）。 */
  sections?: readonly DetailSection[];
  pending?: string;
  /** 正式頁：分區之後的真實元件（例如案件成員、放棄案件）。 */
  after?: ReactNode;
  /** 正式頁：整個頁籤的內容是現成的元件（例如帳務）。有這一項時不畫 sections。 */
  content?: ReactNode;
}

export type DetailState =
  | { kind: 'loading' }
  | { kind: 'error'; text: string; retry: { label: string; href: string } }
  | { kind: 'unavailable'; title: string; text: string; back: { label: string; href: string } };

export interface DashboardDetailTemplateProps {
  title: string;
  status?: Status;
  /** 一頁同時有好幾種狀況時用（例如等過戶又有查封，#1709）。有這一項時不畫 status。 */
  statuses?: readonly Status[];
  /** 標題下一行。 */
  context?: string;
  /** 頁首右端的一個關鍵數字（#1709）。link 按下就切到說明這個數字的頁籤。 */
  figure?: { label: string; value: string; note?: string; link?: { label: string; tab: string } };
  /** 屬性。值是空字串時寫「—」。 */
  facts?: readonly { label: string; value: string }[];
  /** 主要動作：頁首右端，至多一個。 */
  action?: DetailConfirm;
  /** 正式頁的主要動作改成自己的元件（例如送簽按鈕）。有這一項時不畫 action。 */
  actionNode?: ReactNode;
  /** 動作的結果改成自己的元件（例如帶「改回來」的結果，#1709）。放在同一個狀態區。有這一項時不畫 result。 */
  resultNode?: ReactNode;
  /** 頁籤之前、不會被頁籤收起來的內容（例如待辦清單，#1709）。 */
  main?: ReactNode;
  /** 下一步：要做什麼；有負責人時寫「負責人：」，沒有時不顯示那一行。 */
  lead?: { headline: string; owner?: string | null; detail?: string | null; link?: { label: string; href: string; /** 連到這一頁的某個頁籤時，按下就切到那個頁籤。 */ tab?: string } };
  /**
   * 頁籤至少兩個時才畫頁籤列；只有一個時直接畫 sections。
   * param 是網址上記頁籤的參數：切換頁籤時寫回網址，重新整理後停在同一個頁籤。
   */
  tabs?: { label: string; current: string; items: readonly DetailTab[]; param?: string };
  sections?: readonly DetailSection[];
  state?: DetailState;
  /** 沒有權限時的原因。有這一項時不顯示任何資料。 */
  notice?: string;
  /** 展示站與原型的側欄（示範內容）。有 sidebar 時不用。 */
  shell?: ShellPreviewData;
  /** 正式頁的側欄：真實的選單與登入身分。 */
  sidebar?: AppSidebarData;
  account?: AccountActions;
  parent: { label: string; href: string };
  banner?: ReactNode;
}

export const EMPTY_FACT = '—';

/**
 * 把頁籤寫進網址，不重新載入伺服器資料。
 * 第一個參數必須是 null：history.state 帶 Next.js 的內部鍵時，Next.js 會把這個呼叫當成自己發出的，之後用舊網址洗掉參數。
 */
function writeTabToUrl(param: string, key: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set(param, key);
  window.history.replaceState(null, '', url);
}

const TONE_ICON = {
  done: CircleCheckIcon,
  current: CircleDotIcon,
  todo: CircleDashedIcon,
  error: CircleAlertIcon,
} as const satisfies Record<DetailTone, unknown>;

function ConfirmButton({ action, onDone }: { action: DetailConfirm; onDone: (result: string) => void }) {
  const reasonId = useId();
  const variant = action.variant === 'danger' ? 'destructive' : 'default';
  if (action.disabledReason) {
    return (
      <div className="flex flex-col items-start gap-2">
        <Button variant={variant} disabled aria-describedby={reasonId}>
          {action.label}
        </Button>
        <p id={reasonId} className="text-sm text-muted-foreground">
          {action.disabledReason}
        </p>
      </div>
    );
  }
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant={variant}>{action.label}</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{action.dialog.title}</AlertDialogTitle>
          <AlertDialogDescription>{action.dialog.description}</AlertDialogDescription>
        </AlertDialogHeader>
        {action.dialog.lines?.map((line) => (
          <p key={line} className="text-sm break-words">
            {line}
          </p>
        ))}
        <AlertDialogFooter>
          <AlertDialogCancel>{action.dialog.cancel}</AlertDialogCancel>
          <AlertDialogAction variant={variant} onClick={() => onDone(action.result)}>
            {action.dialog.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function Block({ block, onDone }: { block: DetailBlock; onDone: (result: string) => void }) {
  switch (block.kind) {
    case 'items':
      return (
        <ItemGroup>
          {block.items.map((item) => {
            const Icon = TONE_ICON[item.tone];
            return (
              <Item key={item.id} role="listitem" size="sm" variant="outline" data-tone={item.tone}>
                <ItemMedia variant="icon">
                  <Icon aria-hidden />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle className="break-words">
                    {item.href ? (
                      <Link href={item.href} className="underline underline-offset-4">
                        {item.title}
                      </Link>
                    ) : (
                      item.title
                    )}
                    {item.suffix && <span className="font-normal text-muted-foreground">{item.suffix}</span>}
                  </ItemTitle>
                  {item.note && <ItemDescription className="break-words">{item.note}</ItemDescription>}
                  {item.extra}
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground">{item.meta}</span>
                  {item.action && <ConfirmButton action={item.action} onDone={onDone} />}
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
      );
    case 'table':
      return (
        <Table>
          <TableHeader>
            <TableRow>
              {block.columns.map((column) => (
                <TableHead key={column.key}>{column.label}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {block.rows.map((row) => (
              <TableRow key={row.id} data-muted={row.muted || undefined}>
                {block.columns.map((column) => (
                  // 長姓名與長 Email 換行，不撐出橫向捲動
                  <TableCell key={column.key} className={`whitespace-normal break-all ${row.muted ? 'text-muted-foreground' : ''}`}>
                    {row.cells[column.key] || EMPTY_FACT}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      );
    case 'pairs':
      return (
        <div className="flex flex-col gap-4">
          {block.groups.map((group) => (
            <dl key={group.id} className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
              {group.pairs.map((pair) => (
                <div key={pair.label} className="contents">
                  <dt className="text-muted-foreground">{pair.label}</dt>
                  <dd className="min-w-0 break-words sm:col-span-3">
                    {typeof pair.value === 'string' ? (
                      pair.value || EMPTY_FACT
                    ) : (
                      <ul className="flex flex-col gap-1">
                        {pair.value.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          ))}
        </div>
      );
    case 'confirm':
      return (
        <div className="flex flex-col items-start gap-3 text-sm">
          {block.lines.map((line) => (
            <p key={line} className="break-words text-muted-foreground">
              {line}
            </p>
          ))}
          <ConfirmButton action={block.action} onDone={onDone} />
        </div>
      );
    case 'text':
      return <p className="text-sm text-muted-foreground">{block.text}</p>;
  }
}

// 分區容器的字級是 text-sm，和分頁內容（TabsContent 的 text-sm）相同：只有一個頁籤時不畫頁籤列，內文仍是同一個字級（#1379）。
// data-slot 給設計系統驗收量內文用（scripts/ci/demo-acceptance-design-system.mjs 的 measureInBrowser）。
function Sections({ sections, after, onDone }: { sections: readonly DetailSection[]; after?: ReactNode; onDone: (result: string) => void }) {
  return (
    <div data-slot="detail-body" className="flex flex-col gap-8 text-sm">
      {visibleSections(sections).map((section) => (
        <section key={section.id} aria-labelledby={`detail-${section.id}`} data-slot="detail-section" className="flex flex-col gap-3">
          <div className="flex items-baseline gap-2">
            <h2 id={`detail-${section.id}`} className="text-base font-medium">
              {section.title}
            </h2>
            {section.count && <span className="text-sm text-muted-foreground tabular-nums">{section.count}</span>}
          </div>
          <Block block={section.block} onDone={onDone} />
        </section>
      ))}
      {after}
    </div>
  );
}

function Pending({ text }: { text: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function Loading() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <div role="progressbar" aria-label="載入中" className="sr-only" />
      {/* 順序和載入後相同：頁首、下一步、屬性（欄數同 detail-facts）、頁籤列、分區 */}
      <Skeleton className="h-8 w-1/2" />
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-24" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {['a', 'b', 'c', 'd'].map((id) => (
          <Skeleton key={id} className="h-10" />
        ))}
      </div>
      <Skeleton className="h-8 w-1/2" />
      <Skeleton className="h-40" />
    </div>
  );
}

export default function DashboardDetailTemplate({ title, status, statuses = status ? [status] : [], context, figure, facts = [], action, actionNode, resultNode, main, lead, tabs, sections = [], state, notice, shell, sidebar, account, parent, banner }: DashboardDetailTemplateProps) {
  const [result, setResult] = useState<string | null>(null);
  // 換頁（換案件或換狀況）時，PrototypeTemplate 用 key 重新掛載，結果與頁籤從頭開始
  const [tab, setTab] = useState(tabs?.current);
  // 網址在頁內換掉（上一頁、下一步的連結）時，跟著傳進來的頁籤走。變了就在這次渲染內改，不用 effect
  const [seenCurrent, setSeenCurrent] = useState(tabs?.current);
  if (seenCurrent !== tabs?.current) {
    setSeenCurrent(tabs?.current);
    setTab(tabs?.current);
  }
  const tabsRef = useRef<HTMLDivElement>(null);
  const side = sidebar ?? (shell ? sidebarFromPreview(shell, account) : EMPTY_SIDEBAR);
  if (notice) {
    return (
      <PageShell sidebar={sidebar ?? EMPTY_SIDEBAR} parent={parent} title={title} template="detail">
        <Empty>
          <EmptyHeader>
            <EmptyDescription>{notice}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </PageShell>
    );
  }

  const body = (() => {
    if (state?.kind === 'loading') return <Loading />;
    if (state?.kind === 'error')
      return (
        <Empty role="alert">
          <EmptyHeader>
            <EmptyDescription>{state.text}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild variant="outline">
              <Link href={state.retry.href}>{state.retry.label}</Link>
            </Button>
          </EmptyContent>
        </Empty>
      );
    if (state?.kind === 'unavailable')
      return (
        <>
          <div data-slot="page-heading" className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight">{state.title}</h1>
          </div>
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{state.title}</EmptyTitle>
              <EmptyDescription>{state.text}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button asChild variant="outline">
                <Link href={state.back.href}>{state.back.label}</Link>
              </Button>
            </EmptyContent>
          </Empty>
        </>
      );
    const shownTabs = tabs && tabs.items.length > 1 ? tabs : undefined;
    // 頁籤的內容會跟著動作增減（例如簽約之後才有文件）：記住的頁籤不在時，用第一個
    const keyOf = (key?: string) => shownTabs?.items.find((item) => item.key === key)?.key;
    const activeTab = keyOf(tab) ?? keyOf(shownTabs?.current) ?? shownTabs?.items[0].key;
    const pickTab = (key: string) => {
      setTab(key);
      if (shownTabs?.param) writeTabToUrl(shownTabs.param, key);
    };
    return (
      <>
        {/* 頁首與結果區包在一起：結果區一直留在頁面上（報讀器才唸得到之後放進來的結果），空的時候高度是 0，也不多出一段間距 */}
        <div className="flex flex-col">
          <div data-slot="page-heading" className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="min-w-0 text-2xl font-semibold tracking-tight break-words">{title}</h1>
                {statuses.map((item) => (
                  <StatusTag key={item.label} status={item} />
                ))}
              </div>
              {context && <p className="break-words text-muted-foreground">{context}</p>}
            </div>
            {figure && (
              <div data-slot="page-figure" className="flex w-full flex-col items-start gap-1 text-sm sm:w-auto">
                <span className="text-muted-foreground">{figure.label}</span>
                <span className="text-base font-medium tabular-nums">{figure.value}</span>
                {figure.note && <span className="text-muted-foreground tabular-nums">{figure.note}</span>}
                {figure.link && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      pickTab(figure.link!.tab);
                      tabsRef.current?.scrollIntoView({ block: 'start' });
                    }}
                  >
                    {figure.link.label}
                  </Button>
                )}
              </div>
            )}
            {(actionNode ?? action) && (
              <div data-slot="page-actions" className="shrink-0">
                {actionNode ?? (action && <ConfirmButton action={action} onDone={setResult} />)}
              </div>
            )}
          </div>
          <div role="status" aria-live="polite" className="not-empty:mt-6">
            {resultNode ??
              (result && (
                <Alert role="note">
                  <AlertDescription>{result}</AlertDescription>
                </Alert>
              ))}
          </div>
        </div>
        {lead && (
          <>
            <Separator />
            <section aria-label="下一步" data-slot="detail-lead" className="flex flex-col gap-1 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <h2 className="text-base font-medium break-words">{lead.headline}</h2>
                {lead.owner && <span className="text-muted-foreground">負責人：{lead.owner}</span>}
              </div>
              {lead.detail && <p className="break-words text-muted-foreground">{lead.detail}</p>}
              {lead.link && (
                <Link href={lead.link.href} scroll={false} onClick={() => lead.link?.tab && setTab(lead.link.tab)} className="w-fit underline underline-offset-4">
                  {lead.link.label}
                </Link>
              )}
            </section>
            <Separator />
          </>
        )}
        {facts.length > 0 && (
          <dl data-slot="detail-facts" className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            {facts.map((fact, i) => (
              // 同一個標籤可能有好幾列（例如好幾位承租人）
              <div key={`${fact.label}-${i}`} className="flex min-w-0 flex-col gap-1">
                <dt className="text-muted-foreground">{fact.label}</dt>
                <dd className="break-words">{fact.value || EMPTY_FACT}</dd>
              </div>
            ))}
          </dl>
        )}
        {main}
        {shownTabs ? (
          <Tabs ref={tabsRef} value={activeTab} onValueChange={pickTab}>
            <TabsList aria-label={shownTabs.label}>
              {shownTabs.items.map((tab) => (
                <TabsTrigger key={tab.key} value={tab.key}>
                  {tab.label}
                  {tab.count !== undefined && <span className="text-muted-foreground tabular-nums">{tab.count}</span>}
                </TabsTrigger>
              ))}
            </TabsList>
            {shownTabs.items.map((tab) => (
              <TabsContent key={tab.key} value={tab.key} className="pt-4">
                {tab.content ?? (tab.sections ? <Sections sections={tab.sections} after={tab.after} onDone={setResult} /> : <Pending text={tab.pending ?? ''} />)}
              </TabsContent>
            ))}
          </Tabs>
        ) : (
          (tabs?.items[0]?.content ?? <Sections sections={tabs?.items[0]?.sections ?? sections} after={tabs?.items[0]?.after} onDone={setResult} />)
        )}
      </>
    );
  })();

  return (
    <PageShell sidebar={side} parent={parent} title={title} template="detail">
      <div className="@container/main flex w-full max-w-5xl flex-1 flex-col gap-6">
        {banner}
        {body}
      </div>
    </PageShell>
  );
}
