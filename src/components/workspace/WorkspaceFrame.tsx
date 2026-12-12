'use client';

// 工作區加資訊區（#784，backoffice-ui 的 references/page-types.md「工作區加資訊區」）。
// 版面照 shadcn 的 sidebar-15 block：SidebarInset 是中間的工作區，右側是 collapsible="none" 的 Sidebar，sticky 在畫面內。
// 資訊區的區段用 Sidebar 的 Group 與 Menu 元件組成，不自己畫清單。
// 資訊區只收結構化資料（WorkspaceAsideData），不收任意內容，所以不會被放進主要按鈕、卡片或說明段落（K35），
// 區段順序也固定在這裡（K34）。寬度 300px：backoffice-ui 定資訊區 280 到 320px，後台 html 是 14px，sidebar 預設的 16rem 只有 224px。視窗小於 1024px 時，資訊區收進工作區上方的按鈕，點了用 Sheet 打開。
// 主要按鈕由呼叫端放在 next，整個畫面只有那一顆。

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, CircleDashed, CircleDot, PanelRight } from 'lucide-react';
import ReuiRoot from '@/components/reui/ReuiRoot';
import { Button } from '@/components/reui/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/reui/ui/sheet';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from '@/components/reui/ui/sidebar';
import { canSelectStep, pendingCount, type AsideCheck, type AsideStep, type WorkspaceAsideData } from '@/lib/workspace-aside';
import { cn } from '@/lib/utils';

export interface WorkspaceFrameProps {
  title: string;
  /** 標題右側的狀態標籤，例如合約狀態。 */
  tag?: ReactNode;
  /** 頁首右側的狀態文字，例如草稿的儲存狀態。 */
  status?: ReactNode;
  /** 頁首上方的返回連結。 */
  back?: ReactNode;
  /** 頁首右側的次要動作，例如下載。不放主要按鈕。 */
  actions?: ReactNode;
  aside: WorkspaceAsideData;
  /** 點了已完成的步驟或沒過的檢核。精靈用它切換步驟。 */
  onSelectStep?: (index: number) => void;
  /** 整體錯誤。欄位錯誤顯示在欄位旁，不放這裡。 */
  error?: ReactNode;
  /** 底部左側：離開的連結。 */
  leave?: ReactNode;
  prev?: ReactNode;
  /** 底部右側的主要按鈕。整個畫面只有這一顆。 */
  next?: ReactNode;
  children: ReactNode;
}

const STEP_ICON: Record<AsideStep['state'], ReactNode> = {
  done: <CircleCheck aria-hidden className="text-success" />,
  error: <CircleAlert aria-hidden className="text-destructive" />,
  current: <CircleDot aria-hidden />,
  todo: <CircleDashed aria-hidden className="text-muted-foreground" />,
};

const STEP_STATE_TEXT: Record<AsideStep['state'], string> = { done: '已完成', error: '有缺漏', current: '目前步驟', todo: '還沒到' };

function StepGroup({ title, steps, onSelect }: { title: string; steps: readonly AsideStep[]; onSelect?: (index: number) => void }) {
  return (
    <SidebarGroup>
      <SidebarGroupLabel>{title}</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {steps.map((step, index) => {
            const selectable = Boolean(onSelect) && canSelectStep(step);
            return (
              <SidebarMenuItem key={step.key}>
                <SidebarMenuButton
                  isActive={step.state === 'current'}
                  aria-current={step.state === 'current' ? 'step' : undefined}
                  disabled={!selectable && step.state !== 'current'}
                  onClick={selectable ? () => onSelect?.(index) : undefined}
                >
                  {STEP_ICON[step.state]}
                  <span>{step.title}</span>
                  <span className="sr-only">（{STEP_STATE_TEXT[step.state]}）</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/**
 * 檢核清單。沒過的檢核點了跳到那一步，但只能往回跳：還沒到的步驟要按「下一步」才能前往（P7），所以那些項目只顯示、不能點。
 * current 是目前步驟的索引，沒有步驟清單時是 -1，不限制。
 */
function CheckGroup({ checks, current, onSelect }: { checks: readonly AsideCheck[]; current: number; onSelect?: (index: number) => void }) {
  const pending = pendingCount(checks);
  const reachable = (check: AsideCheck) => Boolean(onSelect) && (current < 0 || check.target.step < current);
  return (
    <SidebarGroup>
      <SidebarGroupLabel>送出前檢核</SidebarGroupLabel>
      <SidebarGroupContent>
        <p role="status" className={cn('px-2 pb-1 text-sm font-medium', pending ? 'text-destructive' : 'text-success')}>
          {pending ? `還差 ${pending} 項` : '全部通過'}
        </p>
        <SidebarMenu>
          {checks.map((check) => (
            <SidebarMenuItem key={check.key}>
              <SidebarMenuButton
                size={check.ok || !check.detail ? 'default' : 'lg'}
                disabled={check.ok || !reachable(check)}
                onClick={check.ok || !reachable(check) ? undefined : () => onSelect?.(check.target.step)}
              >
                {check.ok ? <CircleCheck aria-hidden className="text-success" /> : <CircleAlert aria-hidden className="text-destructive" />}
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{check.label}</span>
                  {!check.ok && check.detail && <span className="truncate text-xs text-muted-foreground">{check.detail}</span>}
                </span>
                <span className="sr-only">{check.ok ? '（已通過）' : reachable(check) ? '（前往修正）' : '（未通過）'}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function FactGroup({ facts }: { facts: NonNullable<WorkspaceAsideData['facts']> }) {
  return (
    <SidebarGroup>
      <SidebarGroupLabel>摘要</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {facts.map((fact) => (
            <SidebarMenuItem key={fact.label}>
              <div className="flex min-h-8 items-start gap-3 px-2 py-1 text-sm">
                <span className="w-[5.5em] shrink-0 text-muted-foreground">{fact.label}</span>
                <span className="min-w-0 break-words">{fact.value}</span>
              </div>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/** 資訊區的內容，順序固定：步驟、檢核、摘要（K34）。 */
function AsideContent({ aside, onSelectStep }: { aside: WorkspaceAsideData; onSelectStep?: (index: number) => void }) {
  return (
    <SidebarContent>
      {aside.steps && aside.steps.length > 0 && <StepGroup title={aside.stepsTitle ?? '步驟'} steps={aside.steps} onSelect={onSelectStep} />}
      {aside.checks && aside.checks.length > 0 && (
        <CheckGroup checks={aside.checks} current={(aside.steps ?? []).findIndex((step) => step.state === 'current')} onSelect={onSelectStep} />
      )}
      {aside.facts && aside.facts.length > 0 && <FactGroup facts={aside.facts} />}
    </SidebarContent>
  );
}

/** 窄螢幕的一行摘要：目前第幾步、還差幾項。 */
function compactSummary(aside: WorkspaceAsideData): string {
  const parts: string[] = [];
  const steps = aside.steps ?? [];
  const current = steps.findIndex((step) => step.state === 'current');
  if (current >= 0) parts.push(`第 ${current + 1}／${steps.length} 步`);
  if (aside.checks?.length) {
    const pending = pendingCount(aside.checks);
    parts.push(pending ? `還差 ${pending} 項` : '檢核全部通過');
  }
  return parts.join('，') || '進度與摘要';
}

export default function WorkspaceFrame({ title, tag, status, back, actions, aside, onSelectStep, error, leave, prev, next, children }: WorkspaceFrameProps) {
  const [sheetOpen, setSheetOpen] = useState(false);
  // 從資訊區跳到某一步之後，焦點移到工作區開頭（K40）：鍵盤與報讀器的使用者才知道畫面換了，不必從資訊區一路 Tab 回來
  const workRef = useRef<HTMLDivElement>(null);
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
  const selectFromSheet = select
    ? (index: number) => {
        setSheetOpen(false);
        select(index);
      }
    : undefined;
  return (
    // workspace-frame：後台外框看到這個類別就拿掉工作區的留白，讓工作區與資訊區貼齊外框（AppShell.module.css）
    <ReuiRoot className="workspace-frame">
      <SidebarProvider className="min-h-0">
        {/* 工作區用 SidebarInset 的同一組類別，但不用它的 <main>：AppShell 的 antd Layout.Content 已經是頁面唯一的 main 地標 */}
        <div data-slot="sidebar-inset" className="cn-sidebar-inset relative flex w-full min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-3 border-b bg-background px-6">
            {back && <div className="text-sm">{back}</div>}
            <h1 className="line-clamp-1 text-base font-semibold">{title}</h1>
            {tag}
            <div className="ml-auto flex items-center gap-3">
              {status && <span className="text-sm text-muted-foreground">{status}</span>}
              {actions}
            </div>
            <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
              <SheetTrigger asChild>
                <Button variant="outline" size="sm" className="lg:hidden">
                  <PanelRight aria-hidden />
                  {compactSummary(aside)}
                </Button>
              </SheetTrigger>
              <SheetContent side="right" className="w-[300px] bg-sidebar p-0 text-sidebar-foreground">
                <SheetHeader className="sr-only">
                  <SheetTitle>進度與摘要</SheetTitle>
                  <SheetDescription>步驟、送出前檢核與這份文件的摘要。</SheetDescription>
                </SheetHeader>
                <AsideContent aside={aside} onSelectStep={selectFromSheet} />
              </SheetContent>
            </Sheet>
          </header>

          {/* scroll-mb：固定的底部按鈕列不蓋住取得焦點的欄位（WCAG 2.4.11） */}
          <div ref={workRef} tabIndex={-1} aria-label={title} className="flex flex-1 flex-col gap-6 p-6 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&_*]:scroll-mb-24">
            {children}
            {error && (
              <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
                {error}
              </div>
            )}
          </div>

          {(leave || prev || next) && (
            <footer className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t bg-background px-6 py-3">
              <div className="flex items-center gap-3 text-sm">{leave}</div>
              <div className="ml-auto flex items-center gap-2">
                {prev}
                {next}
              </div>
            </footer>
          )}
        </div>

        <Sidebar collapsible="none" side="right" aria-label="進度與摘要" className="sticky top-0 hidden h-[calc(100svh-16px)] w-[300px] border-l lg:flex">
          <AsideContent aside={aside} onSelectStep={select} />
        </Sidebar>
      </SidebarProvider>
    </ReuiRoot>
  );
}
