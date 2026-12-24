'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CircleAlertIcon, CircleCheckIcon, CircleDashedIcon, CircleDotIcon } from 'lucide-react';
import { EMPTY_SIDEBAR, PageShell, sidebarFromPreview } from '@/components/reui/blocks/sidebar-07/page-shell';
import type { AccountActions } from '@/components/reui/blocks/sidebar-07/nav-user';
import { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import type { ShellPreviewData } from '@/components/reui/showcase/ShellPreview';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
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
import { cn } from '@/lib/utils';
import { visibleSections } from './detail-sections';

// 詳情頁的版型（#1353、ADR-0119）：和 DashboardListTemplate 同一層，外框是官方的 sidebar-07（blocks/sidebar-07/page-shell.tsx）。
// 由上而下：頁首（標題、狀態標籤、一行脈絡、右端的主要動作）、下一步、屬性、頁籤、分區。
// 下一步排在屬性前面：一眼看到現在要做什麼，和正式頁 components/case-detail/CaseDetailNext.tsx 的主欄相同。
// 內容一律以資料傳入：分區是幾種固定的區塊（項目列、表格、成對的欄位、要再次確認的動作、一句話），換一頁詳情只換資料。
// 元件全部是官方工具裝的（official/ui），這裡只排版，不寫顏色與尺寸的值。
// 不能復原的動作一律先開官方的確認對話框。原型不寫入資料：確認後只在頁首下方顯示結果（result）。

type Status = React.ComponentProps<typeof StatusTag>['status'];

/** 一行清單，有去處時是連結（#1468，例如「送簽前還差」的每一項）。 */
export interface DetailLinkItem {
  id: string;
  text: string;
  href?: string;
}

/**
 * 動作被擋下（#1468）：頁首下方的結果區寫一句原因，報讀器唸得到；焦點移到「下一步」，要補的每一項列在那裡（lead.items），清單不重複列。
 */
export interface DetailBlocked {
  title: string;
}

export type DetailResult = string | DetailBlocked;

/** 要再次確認的動作。主要動作與危險動作共用。 */
export interface DetailConfirm {
  label: string;
  variant: 'primary' | 'danger' | 'secondary';
  /** 不能按時寫原因，按鈕停用，原因寫在旁邊。 */
  disabledReason?: string;
  /** 內容還沒完成（#1468）：按鈕照常可按，按下不開確認對話框，在結果區列出還差的項目（使用者定的 UI 規則第 4 條）。 */
  blocked?: DetailBlocked;
  /** 確認對話框。能復原的動作（例如複製為新草稿）不寫，按下直接做。 */
  dialog?: {
    title: string;
    description: string;
    lines?: readonly string[];
    /** 標籤加值的列（#1468，例如送簽的合約、簽署方式、簽署順序），排法和分區的成對欄位相同。值是清單時一項一行。 */
    pairs?: readonly { label: string; value: string | readonly string[] }[];
    confirm: string;
    cancel: string;
  };
  /** 確認後顯示的結果。 */
  result: string;
  /** 確認後換到這一頁（原型用來顯示動作之後的樣子）。 */
  href?: string;
}

/** 複製到剪貼簿的動作（#1468，取得簽署連結）：畫面不顯示要複製的內容，回饋寫明複製了誰的什麼。 */
export interface DetailCopy {
  label: string;
  text: string;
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
  /** 右端的複製按鈕，排在 action 前面。 */
  copy?: DetailCopy;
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
  /** 有分區時畫分區；沒有時寫 pending（還沒做的頁籤）。 */
  sections?: readonly DetailSection[];
  pending?: string;
}

export type DetailState =
  | { kind: 'loading' }
  | { kind: 'error'; text: string; retry: { label: string; href: string } }
  | { kind: 'unavailable'; title: string; text: string; back: { label: string; href: string } };

export interface DashboardDetailTemplateProps {
  title: string;
  status?: Status;
  /** 標題下一行。 */
  context?: string;
  /** 屬性。值是空字串時寫「—」。wide：值比較長（例如起迄日加日數），兩欄以上時佔兩欄。 */
  facts?: readonly { label: string; value: string; wide?: boolean }[];
  /** 主要動作：頁首右端，至多一個。 */
  action?: DetailConfirm;
  /** 下一步：要做什麼；有負責人時寫「負責人：」，沒有時不顯示那一行。 */
  lead?: { headline: string; owner?: string | null; detail?: string | null; /** 要做的每一項（#1468，例如送簽前還差的項目），有去處時是連結。 */ items?: readonly DetailLinkItem[]; link?: { label: string; href: string; /** 連到這一頁的某個頁籤時，按下就切到那個頁籤。 */ tab?: string } };
  /**
   * 頁籤至少兩個時才畫頁籤列；只有一個時直接畫 sections。
   * param 是網址上記頁籤的參數：切換頁籤時寫回網址，重新整理後停在同一個頁籤（和正式頁 CaseDetailTabs 相同）。
   */
  tabs?: { label: string; current: string; items: readonly DetailTab[]; param?: string };
  sections?: readonly DetailSection[];
  state?: DetailState;
  /** 沒有權限時的原因。有這一項時不顯示任何資料。 */
  notice?: string;
  shell: ShellPreviewData;
  account?: AccountActions;
  parent: { label: string; href: string };
  banner?: ReactNode;
  /** 打開時就顯示的結果（原型：上一頁做完動作後換到這一頁）。 */
  initialResult?: string;
}

export const EMPTY_FACT = '—';

/**
 * 把頁籤寫進網址，不重新載入伺服器資料（照 components/case-detail/CaseDetailTabs.tsx 的 writeTabToUrl）。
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

function ConfirmButton({ action, onDone }: { action: DetailConfirm; onDone: (result: DetailResult) => void }) {
  const reasonId = useId();
  const router = useRouter();
  const variant = action.variant === 'danger' ? 'destructive' : action.variant === 'secondary' ? 'outline' : 'default';
  const finish = () => {
    onDone(action.result);
    if (action.href) router.push(action.href, { scroll: false });
  };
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
  if (action.blocked || !action.dialog) {
    const blocked = action.blocked;
    return (
      <Button variant={variant} onClick={() => (blocked ? onDone(blocked) : finish())}>
        {action.label}
      </Button>
    );
  }
  const dialog = action.dialog;
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant={variant}>{action.label}</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{dialog.title}</AlertDialogTitle>
          <AlertDialogDescription>{dialog.description}</AlertDialogDescription>
        </AlertDialogHeader>
        {dialog.pairs && <Pairs pairs={dialog.pairs} />}
        {dialog.lines?.map((line) => (
          <p key={line} className="text-sm break-words">
            {line}
          </p>
        ))}
        <AlertDialogFooter>
          <AlertDialogCancel>{dialog.cancel}</AlertDialogCancel>
          <AlertDialogAction variant={variant} onClick={finish}>
            {dialog.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function CopyButton({ copy, onDone }: { copy: DetailCopy; onDone: (result: DetailResult) => void }) {
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => {
        // 原型不處理複製失敗；正式頁照 lib/sign-link/copy-sign-link 的失敗文字
        void navigator.clipboard?.writeText(copy.text).catch(() => undefined);
        onDone(copy.result);
      }}
    >
      {copy.label}
    </Button>
  );
}

function LinkList({ items }: { items: readonly DetailLinkItem[] }) {
  return (
    <ul className="flex list-disc flex-col gap-1 pl-5">
      {items.map((item) => (
        <li key={item.id} className="break-words">
          {item.href ? (
            <Link href={item.href} className="underline underline-offset-4">
              {item.text}
            </Link>
          ) : (
            item.text
          )}
        </li>
      ))}
    </ul>
  );
}

function ResultNote({ result }: { result: DetailResult }) {
  if (typeof result === 'string')
    return (
      <Alert role="note">
        <AlertDescription>{result}</AlertDescription>
      </Alert>
    );
  return (
    <Alert role="note" variant="destructive">
      <AlertTitle>{result.title}</AlertTitle>
    </Alert>
  );
}

/** 標籤加值：分區的成對欄位與確認對話框共用同一種排法。 */
function Pairs({ pairs }: { pairs: readonly { label: string; value: string | readonly string[] }[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
      {pairs.map((pair) => (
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
  );
}

function Block({ block, onDone }: { block: DetailBlock; onDone: (result: DetailResult) => void }) {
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
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground">{item.meta}</span>
                  {item.copy && <CopyButton copy={item.copy} onDone={onDone} />}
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
            <Pairs key={group.id} pairs={group.pairs} />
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
function Sections({ sections, onDone }: { sections: readonly DetailSection[]; onDone: (result: DetailResult) => void }) {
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

export default function DashboardDetailTemplate({ title, status, context, facts = [], action, lead, tabs, sections = [], state, notice, shell, account, parent, banner, initialResult }: DashboardDetailTemplateProps) {
  const [result, setResult] = useState<DetailResult | null>(initialResult ?? null);
  // 被擋下時焦點移到「下一步」，要補的項目在那裡（每次按都再移一次）
  const leadRef = useRef<HTMLElement>(null);
  const [blockedCount, setBlockedCount] = useState(0);
  const onDone = (next: DetailResult) => {
    setResult(next);
    if (typeof next !== 'string') setBlockedCount((n) => n + 1);
  };
  useEffect(() => {
    if (blockedCount > 0) leadRef.current?.focus();
  }, [blockedCount]);
  // 換頁（換案件或換狀況）時，PrototypeTemplate 用 key 重新掛載，結果與頁籤從頭開始
  const [tab, setTab] = useState(tabs?.current);
  if (notice) {
    return (
      <PageShell sidebar={EMPTY_SIDEBAR} parent={parent} title={title} template="detail">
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
    return (
      <>
        {/* 頁首與結果區包在一起：結果區一直留在頁面上（報讀器才唸得到之後放進來的結果），空的時候高度是 0，也不多出一段間距 */}
        <div className="flex flex-col">
          <div data-slot="page-heading" className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="min-w-0 text-2xl font-semibold tracking-tight break-words">{title}</h1>
                {status && <StatusTag status={status} />}
              </div>
              {context && <p className="break-words text-muted-foreground">{context}</p>}
            </div>
            {action && (
              <div data-slot="page-actions" className="shrink-0">
                <ConfirmButton action={action} onDone={onDone} />
              </div>
            )}
          </div>
          <div role="status" aria-live="polite" className="not-empty:mt-6">
            {result && <ResultNote result={result} />}
          </div>
        </div>
        {lead && (
          <>
            <Separator />
            <section ref={leadRef} tabIndex={-1} aria-label="下一步" data-slot="detail-lead" className="flex flex-col gap-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <h2 className="text-base font-medium break-words">{lead.headline}</h2>
                {lead.owner && <span className="text-muted-foreground">負責人：{lead.owner}</span>}
              </div>
              {lead.detail && <p className="break-words text-muted-foreground">{lead.detail}</p>}
              {lead.items && lead.items.length > 0 && <LinkList items={lead.items} />}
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
              <div key={`${fact.label}-${i}`} className={cn('flex min-w-0 flex-col gap-1', fact.wide && 'sm:col-span-2')}>
                <dt className="text-muted-foreground">{fact.label}</dt>
                <dd className="break-words">{fact.value || EMPTY_FACT}</dd>
              </div>
            ))}
          </dl>
        )}
        {shownTabs ? (
          <Tabs
            value={tab ?? shownTabs.current}
            onValueChange={(key) => {
              setTab(key);
              if (shownTabs.param) writeTabToUrl(shownTabs.param, key);
            }}
          >
            <TabsList aria-label={shownTabs.label}>
              {shownTabs.items.map((tab) => (
                <TabsTrigger key={tab.key} value={tab.key}>
                  {tab.label}
                </TabsTrigger>
              ))}
            </TabsList>
            {shownTabs.items.map((tab) => (
              <TabsContent key={tab.key} value={tab.key} className="pt-4">
                {tab.sections ? <Sections sections={tab.sections} onDone={onDone} /> : <Pending text={tab.pending ?? ''} />}
              </TabsContent>
            ))}
          </Tabs>
        ) : (
          <Sections sections={tabs?.items[0]?.sections ?? sections} onDone={onDone} />
        )}
      </>
    );
  })();

  return (
    <PageShell sidebar={sidebarFromPreview(shell, account)} parent={parent} title={title} template="detail">
      <div className="@container/main flex w-full max-w-5xl flex-1 flex-col gap-6">
        {banner}
        {body}
      </div>
    </PageShell>
  );
}
