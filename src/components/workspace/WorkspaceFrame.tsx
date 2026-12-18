'use client';

// 詳情與建立的共用版型（#877，對齊 Linear 的議題頁；backoffice-ui 的 references/page-types.md「工作區加屬性欄」）。
// - 頁首只有一列：左邊是麵包屑「列表名稱 › 上層 › 這一筆的名稱」，右邊是上一筆、下一筆。後台外框自己的頂部列在這個版型裡讓位（AppShell.module.css）。
// - 中間是置中的窄欄，最寬 760px：標題、屬於誰、進度 n/m、要完成的清單、內容。清單在內容之前，內容很長時第一屏仍看得到。
// - 右側是屬性欄：每列一個圖示、標籤與值，沒有外框。主要動作在屬性欄上方，不放底部按鈕列。視窗小於 1024px 時，動作移到內容上方，屬性收進頁首的按鈕。
// - 捲動結構照 docs/ui/linear-parity.md：只有中間的工作區捲動，頁首、動作與屬性欄不動。
// 屬性欄只收結構化資料（WorkspaceAsideData），不收任意內容，所以不會被放進按鈕、卡片或說明段落（K34、K35）。

import { Fragment, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import Link from 'next/link';
import {
  Banknote,
  Building2,
  CalendarRange,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDot,
  Clock,
  FileText,
  House,
  ListChecks,
  PanelRight,
  PenLine,
  Tag,
  UserRound,
  type LucideProps,
} from 'lucide-react';
import ReuiRoot from '@/components/reui/ReuiRoot';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/reui/ui/breadcrumb';
import { Button } from '@/components/reui/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/reui/ui/sheet';
import { canSelectStep, checklistRows, type AsideFact, type AsideStep, type ChecklistRow, type WorkspaceAsideData } from '@/lib/workspace-aside';
import { cn } from '@/lib/utils';
import FlatSections from './FlatSections';
import RecordPager, { type RecordPagerProps } from './RecordPager';

export interface WorkspaceFrameProps {
  title: string;
  /** 麵包屑：由外到內的上層，第一個是列表，例如「案件」「大安套房」。 */
  trail: readonly { label: string; href: string }[];
  /** 標題下一行：屬於誰。 */
  context?: ReactNode;
  /** 標題下一行的狀態標籤，例如合約狀態。 */
  tag?: ReactNode;
  /** 動作旁的狀態文字，例如草稿的儲存狀態。 */
  status?: ReactNode;
  /** 從列表打開時，顯示第幾筆與上一筆、下一筆。 */
  pager?: RecordPagerProps;
  aside: WorkspaceAsideData;
  /** 點了清單裡已完成或有缺漏的項目。 */
  onSelectStep?: (index: number) => void;
  /** 整體錯誤。欄位錯誤顯示在欄位旁，不放這裡。 */
  error?: ReactNode;
  /** 屬性欄上方的動作。主要動作放第一個，整個畫面至多一顆。 */
  actions?: ReactNode;
  /** 內容需要整個寬度，例如契約全文與簽署區。標題與清單仍在窄欄。 */
  wide?: boolean;
  children: ReactNode;
}

const ROW_ICON: Record<AsideStep['state'], ReactNode> = {
  done: <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />,
  error: <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />,
  current: <CircleDot aria-hidden className="size-4 shrink-0" />,
  todo: <CircleDashed aria-hidden className="size-4 shrink-0 text-muted-foreground" />,
};

/** 屬性的圖示。標籤來自 workspace-aside 與各頁的摘要，沒有列到的用通用的標籤圖示。 */
const FACT_ICON: Record<string, ComponentType<LucideProps>> = {
  狀態: CircleDot,
  步驟: ListChecks,
  合約: FileText,
  到簽約的進度: CircleCheck,
  案件種類: FileText,
  簽署方式: PenLine,
  物件: House,
  期間: CalendarRange,
  租期: CalendarRange,
  月租金: Banknote,
  主辦: Building2,
  建立時間: Clock,
  出租人: UserRound,
  承租人: UserRound,
  委託人: UserRound,
  受託人: UserRound,
};

const COLUMN = 'mx-auto w-full max-w-[760px]';

/** 要完成的清單，像 Linear 的子議題：一項一列，寫狀態與還差什麼。還沒到的項目不能點，要按主要動作才能前往（P7）。 */
function Checklist({ title, rows, pending, onSelect }: { title: string; rows: readonly ChecklistRow[]; pending: number; onSelect?: (index: number) => void }) {
  const done = rows.filter((row) => row.complete).length;
  return (
    <section aria-label={title}>
      <div className="flex min-h-9 items-center gap-2 text-sm">
        <h2 className="font-medium">{title}</h2>
        <span className="text-muted-foreground tabular-nums">
          {done}/{rows.length}
        </span>
        {pending > 0 && (
          <span role="status" className="ml-auto text-xs text-muted-foreground">
            還差 {pending} 項
          </span>
        )}
      </div>
      <ol className="border-t">
        {rows.map((row, index) => {
          const current = row.state === 'current';
          const selectable = Boolean(onSelect) && canSelectStep(row);
          const body = (
            <>
              {ROW_ICON[row.complete ? 'done' : row.state]}
              <span className={cn('shrink-0', current && 'font-medium', row.state === 'todo' && 'text-muted-foreground')}>{row.title}</span>
              <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">{row.note}</span>
            </>
          );
          const rowClass = 'flex min-h-9 w-full items-center gap-2.5 rounded-sm px-1 text-left text-sm';
          return (
            <li key={row.key} aria-current={current ? 'step' : undefined} className={cn('border-b', current && 'bg-accent/60')}>
              {onSelect && !current ? (
                <button type="button" disabled={!selectable} onClick={selectable ? () => onSelect(index) : undefined} className={cn(rowClass, selectable && 'hover:bg-accent')}>
                  {body}
                </button>
              ) : (
                <div className={rowClass}>{body}</div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Attributes({ facts }: { facts: readonly AsideFact[] }) {
  return (
    <dl className="flex flex-col p-4 text-sm">
      {facts.map((fact) => {
        const Icon = FACT_ICON[fact.label] ?? Tag;
        return (
          <div key={fact.label} className="flex min-h-8 items-start gap-2 py-1.5">
            <dt className="flex w-[7.5em] shrink-0 items-center gap-2 text-muted-foreground">
              <Icon aria-hidden className="size-4 shrink-0" />
              {fact.label}
            </dt>
            <dd className="min-w-0 break-words">{fact.value}</dd>
          </div>
        );
      })}
    </dl>
  );
}

export default function WorkspaceFrame({ title, trail, context, tag, status, pager, aside, onSelectStep, error, actions, wide = false, children }: WorkspaceFrameProps) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const facts = aside.facts ?? [];
  const { rows, pending, firstIncomplete } = checklistRows(aside.steps ?? [], aside.checks ?? []);
  const done = rows.filter((row) => row.complete).length;

  // 換到另一項之後，焦點移到工作區開頭（K40）：鍵盤與報讀器的使用者才知道畫面換了
  const workRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (focusRequest > 0) workRef.current?.focus({ preventScroll: false });
  }, [focusRequest]);
  const select = onSelectStep
    ? (index: number) => {
        onSelectStep(index);
        setFocusRequest((n) => n + 1);
      }
    : undefined;
  // 點進度：捲到第一個沒完成的項目
  const revealIncomplete = () => {
    const row = listRef.current?.querySelectorAll('li')[firstIncomplete ?? 0];
    row?.scrollIntoView({ block: 'center' });
    row?.querySelector('button')?.focus({ preventScroll: true });
  };

  return (
    // workspace-frame：後台外框看到這個類別就拿掉工作區的留白與自己的頂部列（AppShell.module.css）
    <ReuiRoot className="workspace-frame flex min-h-0 flex-1 flex-col bg-background">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b px-4">
        <Breadcrumb className="min-w-0 flex-1">
          <BreadcrumbList className="flex-nowrap">
            {trail.map((step, index) => (
              <Fragment key={step.href}>
                <BreadcrumbItem className={index === 0 ? 'shrink-0' : 'min-w-0 max-md:hidden'}>
                  <BreadcrumbLink asChild className="truncate">
                    <Link href={step.href}>{step.label}</Link>
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator className={index === 0 ? undefined : 'max-md:hidden'} />
              </Fragment>
            ))}
            <BreadcrumbItem className="min-w-0">
              <BreadcrumbPage className="truncate">{title}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        {pager && <RecordPager {...pager} />}
        {facts.length > 0 && (
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon-sm" className="lg:hidden" aria-label="查看屬性">
                <PanelRight aria-hidden />
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="w-[300px] p-0">
              <SheetHeader>
                <SheetTitle>屬性</SheetTitle>
                <SheetDescription className="sr-only">{title}的屬性</SheetDescription>
              </SheetHeader>
              <Attributes facts={facts} />
            </SheetContent>
          </Sheet>
        )}
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_300px]">
        <div data-workspace-actions className={cn('flex flex-wrap items-center gap-2 px-4 lg:col-start-2 lg:row-start-1 lg:border-l', (actions || status) && 'py-3 max-lg:border-b')}>
          {actions}
          {status && <span aria-live="polite" className="text-xs text-muted-foreground lg:basis-full">{status}</span>}
        </div>

        {/* 唯一的捲動區。scroll-mb 讓取得焦點的欄位離底邊留一段距離（WCAG 2.4.11） */}
        <div
          ref={workRef}
          tabIndex={-1}
          aria-label={title}
          data-scroll-region="workspace"
          className="row-start-2 min-h-0 overflow-y-auto overscroll-y-contain px-4 py-6 outline-none [scrollbar-gutter:stable] [scrollbar-width:thin] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:px-8 md:py-10 lg:col-start-1 lg:row-span-2 lg:row-start-1 [&_*]:scroll-mb-12"
        >
          <div className={cn(COLUMN, 'flex flex-col gap-6')}>
            <div className="flex flex-col gap-2">
              <h1 className="type-record-title">{title}</h1>
              {(context || tag || rows.length > 0) && (
                <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  {tag}
                  {context && <span className="min-w-0">{context}</span>}
                  {rows.length > 0 && (
                    <button
                      type="button"
                      onClick={revealIncomplete}
                      aria-label={`完成 ${done}/${rows.length}，前往第一個沒完成的項目`}
                      className="min-h-6 rounded-full border px-2 text-xs tabular-nums hover:bg-accent"
                    >
                      {done}/{rows.length}
                    </button>
                  )}
                </div>
              )}
            </div>
            {error && (
              <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
                <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0">{error}</span>
              </p>
            )}
            {rows.length > 0 && (
              <div ref={listRef}>
                <Checklist title={aside.stepsTitle ?? '要完成的項目'} rows={rows} pending={pending} onSelect={select} />
              </div>
            )}
          </div>
          <div data-workspace-column className={cn('mt-6 flex flex-col gap-8', wide ? 'w-full' : COLUMN)}>
            <FlatSections>{children}</FlatSections>
          </div>
        </div>

        <aside aria-label="屬性" className="hidden min-h-0 overflow-y-auto border-l lg:col-start-2 lg:row-start-2 lg:block">
          <Attributes facts={facts} />
        </aside>
      </div>
    </ReuiRoot>
  );
}
