'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { CircleAlert, CircleCheck, CircleDashed, ListChecks } from 'lucide-react';
import { Badge } from '@/components/reui/badge';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { Button } from '@/components/reui/ui/button';
import { Item, ItemContent, ItemGroup, ItemMedia, ItemTitle } from '@/components/reui/ui/item';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/reui/ui/sheet';
import type { AsideFact, AsideStep } from '@/lib/workspace-aside';
import PageFrame from './PageFrame';

// 頁面範本：引導式建立（設計系統 v2 的頁面類型之一，第一個套用的是草稿續編）。版型是使用者 2026-12-20 選的「右欄是項目清單」。
// 結構固定，不多出第四欄：
// - 頁首一列：麵包屑、狀態標籤、存檔狀態、離開這一頁的動作。
// - 置中的內容欄一次只顯示一項：小字「第 n 項，共 m 項」、大標題、一句話說明，下面是這一項的欄位，最後是「上一項」與「下一項：〈名稱〉」。
// - 右側資訊欄：「要完成的項目」列出全部項目與各自的狀態，點任一項就切過去，不強迫照順序；下面是這份合約的摘要。
//   視窗小於 1024px 時資訊欄收進頁首的按鈕，用 Sheet 打開，內容相同。
// 資訊欄的資料沿用工作區屬性欄的形狀（lib/workspace-aside 的 AsideStep 與 AsideFact），不另定一套；
// 目前在哪一項用 current 另外傳，因為目前這一項自己也有做完或缺項的狀態。
// 換到另一項之後，捲動區回到頂端，焦點移到大標題：鍵盤與報讀器的使用者才知道畫面換了。
// 尺寸讀主題變數（--guided-content-max-width、--aside-width、--field-gap、--section-gap、--content-padding-*），這個檔不寫死數值。
// 元件來源：shadcn/ui 的 Item（項目的列）、Button、Sheet、Alert、Breadcrumb（在 PageFrame），ReUI 的 Badge。

export interface GuidedAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

export interface GuidedCreateTemplateProps {
  /** 頁面名稱：這一筆東西的名稱，例如文件名。在麵包屑的最後。 */
  title: string;
  /** 麵包屑：由外到內的上層，第一個是列表。 */
  trail: readonly { label: string; href: string }[];
  /** 狀態標籤，例如「草稿」。 */
  statusLabel?: string;
  /** 存檔狀態，例如「已儲存」。報讀器會讀出變化。 */
  saveStatus?: string | null;
  /** 頁首的動作：離開這一頁。href 是連結，onClick 是按鈕。 */
  exit?: { label: string; href?: string; onClick?: () => void; disabled?: boolean };
  stepsTitle: string;
  /** 清單標題旁的一句彙總，例如「還缺 5 項」。 */
  stepsSummary?: string;
  steps: readonly AsideStep[];
  /** 目前這一項。 */
  current: number;
  onSelectStep: (index: number) => void;
  factsTitle: string;
  facts: readonly AsideFact[];
  /** 這一項的說明：一句話。 */
  intro: string;
  /** 整體錯誤，例如存檔失敗。欄位錯誤寫在欄位旁，不放這裡。 */
  error?: string;
  previous?: GuidedAction;
  /** 主要動作：到下一項。最後一項不傳，主要動作由內容自己提供（例如送簽）。 */
  next?: GuidedAction;
  children: ReactNode;
}

const COLUMN = 'mx-auto w-full max-w-(--guided-content-max-width) px-(--content-padding-x) pt-(--content-padding-top) pb-(--content-padding-bottom)';

const ROW_ICON: Record<AsideStep['state'], ReactNode> = {
  done: <CircleCheck aria-hidden className="text-success" />,
  error: <CircleAlert aria-hidden className="text-warning" />,
  current: <CircleDashed aria-hidden className="text-muted-foreground" />,
  todo: <CircleDashed aria-hidden className="text-muted-foreground" />,
};

function StepsPanel({ stepsTitle, stepsSummary, steps, current, onSelectStep, factsTitle, facts }: Pick<GuidedCreateTemplateProps, 'stepsTitle' | 'stepsSummary' | 'steps' | 'current' | 'onSelectStep' | 'factsTitle' | 'facts'>) {
  return (
    <div className="flex flex-col gap-(--section-gap) p-4">
      <nav aria-label={stepsTitle}>
        <div className="flex min-h-(--control-height) items-center gap-2 px-2">
          <h2 className="text-sm font-medium">{stepsTitle}</h2>
          {/* 容器一直在，數字變了報讀器才會讀 */}
          <span role="status" className="font-normal text-muted-foreground">
            {stepsSummary}
          </span>
        </div>
        <ItemGroup className="mt-1">
          {steps.map((step, index) => (
            <div role="listitem" key={step.key}>
              <Item asChild className={index === current ? 'rounded-lg bg-accent' : 'rounded-lg hover:bg-muted'}>
                <button type="button" aria-current={index === current ? 'step' : undefined} onClick={() => onSelectStep(index)} className="cursor-pointer text-left">
                  <ItemMedia>{ROW_ICON[step.state]}</ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle className="block w-full truncate">{step.title}</ItemTitle>
                  </ItemContent>
                  {step.note && <span className={`shrink-0 font-normal whitespace-nowrap ${step.state === 'error' ? 'text-warning' : 'text-muted-foreground'}`}>{step.note}</span>}
                </button>
              </Item>
            </div>
          ))}
        </ItemGroup>
      </nav>
      {facts.length > 0 && (
        <div role="group" aria-labelledby="guided-facts-title" className="px-2">
          <h2 id="guided-facts-title" className="flex min-h-(--control-height) items-center text-sm font-medium">
            {factsTitle}
          </h2>
          <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 font-normal">
            {facts.map((fact) => (
              <div key={fact.label} className="contents">
                <dt className="whitespace-nowrap text-muted-foreground">{fact.label}</dt>
                <dd data-copy="data" className="text-right wrap-break-word">
                  {fact.value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}

export default function GuidedCreateTemplate(props: GuidedCreateTemplateProps) {
  const { title, trail, statusLabel, saveStatus, exit, steps, current, onSelectStep, intro, error, previous, next, children } = props;
  const [sheetOpen, setSheetOpen] = useState(false);
  const step = steps[current];
  const headingRef = useRef<HTMLHeadingElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const shown = useRef(current);
  useEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    scrollRef.current?.scrollTo({ top: 0 });
    headingRef.current?.focus({ preventScroll: true });
  }, [current]);

  const panel = (onSelect: (index: number) => void) => (
    <StepsPanel stepsTitle={props.stepsTitle} stepsSummary={props.stepsSummary} steps={steps} current={current} onSelectStep={onSelect} factsTitle={props.factsTitle} facts={props.facts} />
  );

  return (
    <PageFrame
      title={title}
      trail={trail}
      scrollRef={scrollRef}
      asideLabel={props.stepsTitle}
      aside={panel(onSelectStep)}
      meta={
        statusLabel && (
          <Badge variant="outline" size="xl" radius="full" className="border-input bg-card text-muted-foreground max-sm:hidden">
            {statusLabel}
          </Badge>
        )
      }
      actions={
        <>
          <span role="status" className="truncate font-normal text-muted-foreground max-sm:hidden">
            {saveStatus}
          </span>
          {exit &&
            (exit.href ? (
              <Button asChild variant="outline">
                <Link href={exit.href}>{exit.label}</Link>
              </Button>
            ) : (
              <Button type="button" variant="outline" disabled={exit.disabled} onClick={exit.onClick}>
                {exit.label}
              </Button>
            ))}
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <SheetTrigger asChild>
              <Button type="button" variant="outline" className="lg:hidden" aria-label={`${props.stepsTitle}，目前第 ${current + 1} 項，共 ${steps.length} 項`}>
                <ListChecks aria-hidden />
                {current + 1}/{steps.length}
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="w-(--aside-width) gap-0 overflow-y-auto p-0">
              <SheetHeader className="sr-only">
                <SheetTitle>{props.stepsTitle}</SheetTitle>
                <SheetDescription>{title}</SheetDescription>
              </SheetHeader>
              {panel((index) => {
                setSheetOpen(false);
                onSelectStep(index);
              })}
            </SheetContent>
          </Sheet>
        </>
      }
    >
      <div className={COLUMN}>
        <p className="font-normal text-muted-foreground">
          第 {current + 1} 項，共 {steps.length} 項
        </p>
        <h1 ref={headingRef} tabIndex={-1} className="mt-1 text-2xl font-semibold outline-none">
          {step?.title}
        </h1>
        <p className="mt-2 text-base font-normal text-muted-foreground">{intro}</p>
        {error && (
          <Alert variant="destructive" className="mt-(--field-gap)">
            <CircleAlert aria-hidden />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div data-slot="guided-fields" className="mt-(--section-gap) flex flex-col gap-(--field-gap)">
          {children}
        </div>
        {(previous || next) && (
          <div className="mt-(--section-gap) flex flex-wrap items-center gap-2">
            {previous && (
              <Button type="button" variant="outline" disabled={previous.disabled} onClick={previous.onClick}>
                {previous.label}
              </Button>
            )}
            {next && (
              <Button type="button" disabled={next.disabled} onClick={next.onClick}>
                {next.label}
              </Button>
            )}
          </div>
        )}
      </div>
    </PageFrame>
  );
}
