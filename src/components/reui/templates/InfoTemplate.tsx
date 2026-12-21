'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronUp, CircleAlert, CircleCheck, CircleDashed, CircleDot, PanelRight } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/reui/ui/card';
import { Checkbox } from '@/components/reui/ui/checkbox';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/ui/empty';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/reui/ui/field';
import { Input } from '@/components/reui/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/reui/ui/native-select';
import { Progress } from '@/components/reui/ui/progress';
import { RadioGroup, RadioGroupItem } from '@/components/reui/ui/radio-group';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/reui/ui/sheet';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/ui/table';
import { Textarea } from '@/components/reui/ui/textarea';
import { StatusBadge, type ListRowData } from '@/components/reui/patterns/ListRow';
import { markOpenedFromList, recallListPosition, type RecordPosition } from '@/lib/record-order';
import { cn } from '@/lib/utils';
import { INFO_CONTENT_COLUMN } from './info-layout';
import PageFrame, { type Breadcrumb } from './PageFrame';
import type { DsTheme } from './theme';

// 版型：資訊頁（#1131、#1128 第三節）。用在詳情與引導式建立。
// 區域固定：
//   頁首列：左邊麵包屑「列表名稱 › 這一筆」；右邊「第 n／共 m」與上一筆、下一筆（只在從列表打開時出現，G18），再來是至多一個主要動作（D10）。
//   內容欄：置中，最寬 --guided-content-max-width。由上而下固定是標題、屬於誰、進度 n/m、一行狀態文字、內容（G17）。
//           標題、屬於誰、進度是版型的參數，不是內容的一部分。提示只寫成一行狀態文字，沒有帶底色的提示框。可填欄位只在內容欄（G8）。
//   右欄：屬性（唯讀）、清單（導覽）、摘要（唯讀）。型別只收文字，不收畫面內容與欄位（G7），所以右欄放不進按鈕與可填元素。視窗窄於 lg 時收起，由頁首的按鈕打開。
// 頁面只傳資料：內容是 sections（屬性、表格、表單三種區段）。外觀只在這裡、組合元件與主題檔決定（G5）。
// 模式（#1128 第三節）：detail 一次顯示全部內容；guided 一次顯示一項，右欄是項目清單（D8，草稿續編的票再接上）。
// 沒有權限、找不到、載入失敗時傳 notice，只顯示原因，沒有內容與右欄。
// 元件來源：shadcn/ui 的 Breadcrumb、Button、Badge、Table、Field、RadioGroup、Checkbox、NativeSelect、Input、Textarea、Sheet、AlertDialog、Empty，加組合元件 StatusBadge。

/** 屬性與摘要的一列：只收文字。 */
export interface InfoFact {
  label: string;
  value: string;
}

/** 清單的一項：導覽用，有網址時可點。 */
export interface InfoListItem {
  key: string;
  title: string;
  state: 'done' | 'error' | 'current' | 'todo';
  note?: string;
  href?: string;
}

/** 右欄（G7）：只有屬性、清單、摘要三種唯讀與導覽資料。 */
export interface InfoAside {
  facts?: readonly InfoFact[];
  list?: { title: string; items: readonly InfoListItem[] };
  summary?: readonly InfoFact[];
}

interface Option {
  value: string;
  label: string;
  disabled?: boolean;
}

interface FieldBase {
  name: string;
  label: string;
  /** 欄位旁的一句提示。 */
  hint?: string;
  error?: string;
}

/** 表單欄位。只放在內容欄的表單區段（G8）。 */
export type InfoField = FieldBase &
  (
    | { type: 'radio'; value?: string; options: readonly Option[]; onChange: (value: string) => void }
    | { type: 'checks'; value: readonly string[]; options: readonly Option[]; onChange: (value: string[]) => void }
    | { type: 'select'; value?: string; placeholder: string; options: readonly Option[]; onChange: (value: string) => void }
    | { type: 'date'; value?: string; max?: string; onChange: (value: string) => void }
    | { type: 'textarea'; value?: string; maxLength: number; onChange: (value: string) => void }
  );

/** 內容欄的區段。 */
export type InfoSection =
  | {
      kind: 'facts';
      id: string;
      title: string;
      facts: readonly (InfoFact & { href?: string; external?: boolean })[];
      /** 區段最後一行註記。 */
      note?: string;
    }
  | {
      kind: 'table';
      id: string;
      title: string;
      caption: string;
      columns: readonly string[];
      /** 每列第一格是列標題。tone 為 error 的格子用錯誤色，文字本身必須說明問題。 */
      rows: readonly { key: string; cells: readonly { text: string; tone?: 'error' }[] }[];
    }
  | {
      kind: 'form';
      /** 表單的 id。頁首的主要動作用它送出這張表單。 */
      id: string;
      title: string;
      /** 動作前必須知道的限制，一段。 */
      description?: string;
      fields: readonly InfoField[];
      /** 整張表單的錯誤，一行。 */
      error?: string;
      disabled?: boolean;
      onSubmit: () => void;
    };

/** 不能復原的動作送出前的確認（#944 第 3 條）。確認失敗時視窗維持開啟，顯示 error。 */
export interface InfoConfirm {
  open: boolean;
  /** danger：不能復原又會讓東西失效的動作（退回、記錄撤回），確認鍵用危險樣式。 */
  tone?: 'danger';
  title: string;
  body: string;
  okText: string;
  cancelText: string;
  busy?: boolean;
  error?: string;
  onOk: () => void;
  onCancel: () => void;
}

export interface InfoTemplateProps {
  mode?: 'detail' | 'guided';
  /** 麵包屑的第一層，也是「第 n／共 m」的來源列表。 */
  list: { label: string; href: string };
  /** 麵包屑改從別處開始（不是 list），例如設計系統的示範頁。list 仍是「第 n／共 m」的來源。 */
  breadcrumb?: Omit<Breadcrumb, 'current'>;
  /** 麵包屑的第二層「這一筆」。沒傳時用 title。 */
  crumb?: string;
  title: string;
  /** 標題下一行：屬於誰。 */
  owner?: string;
  status?: ListRowData['status'];
  progress?: { done: number; total: number };
  /** 一行狀態文字：下一步、限制或結果。warning、error 只改字色。 */
  statusLine?: { text: string; tone?: 'warning' | 'error' };
  sections: readonly InfoSection[];
  aside: InfoAside;
  /** 頁首右端的主要動作，至多一個。form 是要送出的表單區段 id。 */
  action?: { label: string; form?: string; href?: string; onClick?: () => void; disabled?: boolean };
  confirm?: InfoConfirm;
  /** 目前身分看不到這一頁、找不到或載入失敗：只顯示原因。 */
  notice?: string;
  /** 設計系統展示站的尺寸主題（#1132 試做）。reui：區段是 ReUI 的卡片、右欄是白底、目前步驟有底色。沒傳時外觀不變。 */
  theme?: DsTheme;
}

const STEP_ICON: Record<InfoListItem['state'], ReactNode> = {
  done: <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />,
  error: <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />,
  current: <CircleDot aria-hidden className="size-4 shrink-0" />,
  todo: <CircleDashed aria-hidden className="size-4 shrink-0 text-muted-foreground" />,
};

/** 「第 n／共 m」與上一筆、下一筆只在詳情顯示：引導式建立是在做一筆新的，沒有上一筆、下一筆（#1132）。 */
export function showsRecordPager(mode: 'detail' | 'guided'): boolean {
  return mode === 'detail';
}

/** 「第 n／共 m」與上一筆、下一筆。順序是使用者離開列表時看到的那一份；直接開網址時沒有順序，整組不顯示（G18）。 */
function Pager({ listHref }: { listHref: string }) {
  const [position, setPosition] = useState<RecordPosition | null>(null);
  // server 端沒有 sessionStorage，載入後才讀，避免 hydration 不一致
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 換一筆時讀一次瀏覽器存的順序
    setPosition(recallListPosition(listHref, window.location.pathname));
  }, [listHref]);
  if (!position) return null;
  const step = (target: string | null, label: string, icon: ReactNode) =>
    target ? (
      <Button asChild variant="ghost" size="icon-sm">
        <Link href={target} aria-label={label} onClick={() => markOpenedFromList(listHref, target)}>
          {icon}
        </Link>
      </Button>
    ) : (
      <Button variant="ghost" size="icon-sm" disabled aria-label={label}>
        {icon}
      </Button>
    );
  return (
    <nav aria-label="換一筆" data-slot="record-pager" className="flex items-center gap-1">
      <span className="text-xs text-muted-foreground tabular-nums">
        第 {position.index}／共 {position.total}
      </span>
      {step(position.prev, '上一筆', <ChevronUp aria-hidden />)}
      {step(position.next, '下一筆', <ChevronDown aria-hidden />)}
    </nav>
  );
}

function FactList({ facts }: { facts: readonly (InfoFact & { href?: string; external?: boolean })[] }) {
  return (
    <dl className="flex flex-col text-sm">
      {facts.map((fact) => (
        <div key={fact.label} className="flex min-h-8 items-start gap-3 py-1.5">
          <dt className="w-32 shrink-0 text-muted-foreground">{fact.label}</dt>
          <dd className="min-w-0 break-words">
            {fact.href ? (
              <a href={fact.href} className="text-primary underline-offset-4 hover:underline" {...(fact.external ? { target: '_blank', rel: 'noreferrer' } : {})}>
                {fact.value}
              </a>
            ) : (
              fact.value
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function AsideBlock({ title, children, theme }: { title: string; children: ReactNode; theme?: DsTheme }) {
  return (
    <section aria-label={title} className={cn('flex flex-col gap-1 border-b p-4 last:border-b-0', theme === 'reui' && 'gap-2')}>
      <h2 data-type={theme === 'reui' ? 'title' : undefined} className={cn(theme !== 'reui' && 'text-xs font-medium text-muted-foreground')}>
        {title}
      </h2>
      {children}
    </section>
  );
}

function AsideBody({ aside, theme }: { aside: InfoAside; theme?: DsTheme }) {
  return (
    <>
      {aside.facts && aside.facts.length > 0 && (
        <AsideBlock title="屬性" theme={theme}>
          <FactList facts={aside.facts} />
        </AsideBlock>
      )}
      {aside.list && aside.list.items.length > 0 && (
        <AsideBlock title={aside.list.title} theme={theme}>
          <ol className="flex flex-col">
            {aside.list.items.map((item) => {
              const body = (
                <>
                  {theme === 'reui' && item.state === 'current' ? <CircleDot aria-hidden className="size-4 shrink-0 text-primary" /> : STEP_ICON[item.state]}
                  <span className={cn('min-w-0 flex-1 truncate', item.state === 'current' && theme !== 'reui' && 'font-medium')}>{item.title}</span>
                  {item.note && <span className="shrink-0 text-xs text-muted-foreground">{item.note}</span>}
                </>
              );
              // reui：目前這一步有資訊色的淡底、文字與加粗（主題檔的 [data-current]），一眼看得出在哪一步；文字對底色 5:1 以上
              const current = theme === 'reui' && item.state === 'current';
              const rowClass = cn('flex min-h-8 items-center gap-2 rounded-md px-2 text-sm', theme !== 'reui' && item.state === 'current' && 'bg-primary/10 font-medium text-primary');
              return (
                <li key={item.key} aria-current={item.state === 'current' ? 'step' : undefined} data-current={current || undefined}>
                  {item.href ? (
                    <Link href={item.href} className={cn(rowClass, 'hover:bg-accent')}>
                      {body}
                    </Link>
                  ) : (
                    <div className={rowClass}>{body}</div>
                  )}
                </li>
              );
            })}
          </ol>
        </AsideBlock>
      )}
      {aside.summary && aside.summary.length > 0 && (
        <AsideBlock title="摘要" theme={theme}>
          <FactList facts={aside.summary} />
        </AsideBlock>
      )}
    </>
  );
}

const fieldId = (formId: string, name: string) => `${formId}-${name}`;

function FormField({ formId, field }: { formId: string; field: InfoField }) {
  const id = fieldId(formId, field.name);
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = [field.hint ? hintId : null, field.error ? errorId : null].filter(Boolean).join(' ') || undefined;
  const invalid = field.error ? true : undefined;
  const after = (
    <>
      {field.hint && <FieldDescription id={hintId}>{field.hint}</FieldDescription>}
      {field.error && <FieldError id={errorId}>{field.error}</FieldError>}
    </>
  );

  if (field.type === 'radio' || field.type === 'checks') {
    return (
      <FieldSet data-invalid={invalid} aria-describedby={describedBy}>
        <FieldLegend variant="label">{field.label}</FieldLegend>
        {field.type === 'radio' ? (
          <RadioGroup id={id} value={field.value ?? ''} onValueChange={field.onChange} aria-invalid={invalid}>
            {field.options.map((option) => (
              <Field key={option.value} orientation="horizontal" data-disabled={option.disabled || undefined}>
                <RadioGroupItem id={`${id}-${option.value}`} value={option.value} disabled={option.disabled} />
                <FieldLabel htmlFor={`${id}-${option.value}`} className="font-normal">
                  {option.label}
                </FieldLabel>
              </Field>
            ))}
          </RadioGroup>
        ) : (
          <FieldGroup id={id} data-slot="checkbox-group" className="gap-2">
            {field.options.map((option) => {
              const checked = field.value.includes(option.value);
              return (
                <Field key={option.value} orientation="horizontal">
                  <Checkbox
                    id={`${id}-${option.value}`}
                    checked={checked}
                    disabled={option.disabled}
                    aria-invalid={invalid}
                    onCheckedChange={(next) => field.onChange(next === true ? [...field.value, option.value] : field.value.filter((v) => v !== option.value))}
                  />
                  <FieldLabel htmlFor={`${id}-${option.value}`} className="font-normal">
                    {option.label}
                  </FieldLabel>
                </Field>
              );
            })}
          </FieldGroup>
        )}
        {after}
      </FieldSet>
    );
  }

  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={id}>{field.label}</FieldLabel>
      {field.type === 'select' && (
        <NativeSelect id={id} value={field.value ?? ''} onChange={(e) => field.onChange(e.target.value)} aria-invalid={invalid} aria-describedby={describedBy}>
          <NativeSelectOption value="" disabled>
            {field.placeholder}
          </NativeSelectOption>
          {field.options.map((option) => (
            <NativeSelectOption key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )}
      {field.type === 'date' && (
        <Input id={id} type="date" autoComplete="off" max={field.max} value={field.value ?? ''} onChange={(e) => field.onChange(e.target.value)} aria-invalid={invalid} aria-describedby={describedBy} className="w-48" />
      )}
      {field.type === 'textarea' && (
        <>
          <Textarea id={id} rows={3} autoComplete="off" maxLength={field.maxLength} value={field.value ?? ''} onChange={(e) => field.onChange(e.target.value)} aria-invalid={invalid} aria-describedby={describedBy} />
          <span className="self-end text-xs text-muted-foreground tabular-nums">
            {(field.value ?? '').length}/{field.maxLength}
          </span>
        </>
      )}
      {after}
    </Field>
  );
}

function SectionBody({ section, onSubmitted, theme }: { section: InfoSection; onSubmitted: () => void; theme?: DsTheme }) {
  // reui：facts 的註記與表單的限制說明移到卡片標題下，內容區只放資料與欄位
  const inCard = theme === 'reui';
  return (
    <>
      {section.kind === 'facts' && (
        <>
          <FactList facts={section.facts} />
          {!inCard && section.note && <p className="text-xs text-muted-foreground">{section.note}</p>}
        </>
      )}
      {section.kind === 'table' && (
        <Table>
          <TableCaption className={cn('mt-0 mb-2 caption-top text-left', inCard && 'px-4')}>{section.caption}</TableCaption>
          <TableHeader>
            <TableRow>
              {section.columns.map((column) => (
                <TableHead key={column} scope="col" className={inCard ? 'first:pl-4 last:pr-4' : undefined}>
                  {column}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {section.rows.map((row) => (
              <TableRow key={row.key}>
                {row.cells.map((cell, index) => {
                  const text = <span className={cn(cell.tone === 'error' && 'text-destructive')}>{cell.text}</span>;
                  return index === 0 ? (
                    <TableHead key={index} scope="row" className={cn('font-normal', inCard && 'pl-4')}>
                      {text}
                    </TableHead>
                  ) : (
                    <TableCell key={index} className={inCard && index === row.cells.length - 1 ? 'pr-4' : undefined}>
                      {text}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {section.kind === 'form' && (
        <form
          id={section.id}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            section.onSubmit();
            onSubmitted();
          }}
        >
          <fieldset disabled={section.disabled} className="flex flex-col gap-(--field-gap)">
            {!inCard && section.description && <p className="text-sm text-muted-foreground">{section.description}</p>}
            {section.fields.map((field) => (
              <FormField key={field.name} formId={section.id} field={field} />
            ))}
            {section.error && (
              <p id={`${section.id}-error`} role="alert" className="flex items-start gap-2 text-sm text-destructive">
                <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                {section.error}
              </p>
            )}
          </fieldset>
        </form>
      )}
    </>
  );
}

function Section({ section, onSubmitted, theme }: { section: InfoSection; onSubmitted: () => void; theme?: DsTheme }) {
  const titleId = `${section.id}-title`;
  if (theme === 'reui') {
    const description = section.kind === 'facts' ? section.note : section.kind === 'form' ? section.description : undefined;
    // 表格的左右留白由第一格與最後一格補（SectionBody 的 first:pl-4、last:pr-4），列的分隔線才能撐滿卡片的寬度
    const bodyClass = section.kind === 'table' ? 'px-0' : undefined;
    return (
      <section aria-labelledby={titleId}>
        <Card>
          <CardHeader className="border-b">
            <CardTitle>
              <h2 id={titleId}>{section.title}</h2>
            </CardTitle>
            {description && <CardDescription>{description}</CardDescription>}
          </CardHeader>
          <CardContent className={bodyClass}>
            <SectionBody section={section} onSubmitted={onSubmitted} theme={theme} />
          </CardContent>
        </Card>
      </section>
    );
  }
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      {/* 區塊標題比內文高一級而且加粗（區段標題 15px／600），區塊的主從一眼看得出來（#1132） */}
      <h2 id={titleId} className="text-base font-semibold">
        {section.title}
      </h2>
      <SectionBody section={section} onSubmitted={onSubmitted} theme={theme} />
    </section>
  );
}

/**
 * 欄位錯誤出現、或使用者再按一次送出時，焦點移到第一個有錯的欄位（依欄位順序）。
 * submits 是送出的次數：沒改內容就再送出、得到同一個錯誤時，焦點仍會移過去。
 */
function useFocusFirstError(sections: readonly InfoSection[], submits: number) {
  const first = sections.flatMap((s) => (s.kind === 'form' ? s.fields.filter((f) => f.error).map((f) => ({ formId: s.id, name: f.name, error: f.error })) : []))[0];
  const key = first ? JSON.stringify([first.formId, first.name, first.error]) : '';
  useEffect(() => {
    if (!first) return;
    const root = document.getElementById(fieldId(first.formId, first.name));
    const target = root?.matches('input, select, textarea, button') ? root : root?.querySelector<HTMLElement>('input, button, select, textarea');
    target?.focus();
    target?.scrollIntoView({ block: 'center' });
    // first 由 key 代表；只在錯誤或送出次數變了時移動焦點
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, submits]);
}

export default function InfoTemplate({ mode = 'detail', list, breadcrumb, crumb, title, owner, status, progress, statusLine, sections, aside, action, confirm, notice, theme }: InfoTemplateProps) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [submits, setSubmits] = useState(0);
  useFocusFirstError(sections, submits);
  const hasAside = !notice && Boolean(aside.facts?.length || aside.list?.items.length || aside.summary?.length);

  // 一顆按鈕：有網址時是連結，有 form 時送出內容欄的那張表單
  const actionNode = action ? (
    <Button size={theme === 'reui' ? 'lg' : undefined} asChild={Boolean(action.href)} type={action.href ? undefined : action.form ? 'submit' : 'button'} form={action.href ? undefined : action.form} onClick={action.onClick} disabled={action.disabled}>
      {action.href ? <Link href={action.href}>{action.label}</Link> : action.label}
    </Button>
  ) : null;

  const tools = notice ? null : (
    <>
      {showsRecordPager(mode) && <Pager listHref={list.href} />}
      {hasAside && (
        <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="lg:hidden" aria-label="查看屬性">
              <PanelRight aria-hidden />
            </Button>
          </SheetTrigger>
          <SheetContent side="right" className="w-(--aside-width) p-0">
            <SheetHeader>
              <SheetTitle>屬性</SheetTitle>
              <SheetDescription className="sr-only">{title}的屬性</SheetDescription>
            </SheetHeader>
            <div data-slot="page-aside" data-placement="sheet">
              <AsideBody aside={aside} theme={theme} />
            </div>
          </SheetContent>
        </Sheet>
      )}
    </>
  );

  return (
    <PageFrame template="info" title={title} breadcrumb={{ ...(breadcrumb ?? list), current: crumb }} tools={tools} action={actionNode} theme={theme} aside={hasAside ? <AsideBody aside={aside} theme={theme} /> : undefined}>
      {notice ? (
        <Empty>
          <EmptyHeader>
            <h1 className="sr-only">{title}</h1>
            <EmptyDescription>{notice}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div
          data-slot="page-content"
          data-mode={mode}
          className={INFO_CONTENT_COLUMN}
        >
          <div className="flex flex-col gap-2">
            <h1 className={theme === 'reui' ? 'text-2xl font-semibold tracking-tight' : 'text-xl font-medium'}>{title}</h1>
            {(owner || status || progress) && (
              <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                {status && <StatusBadge status={status} />}
                {owner && <span className="min-w-0">{owner}</span>}
                {progress && theme === 'reui' ? (
                  // reui：進度條加數字。條是裝飾，數字給報讀器
                  <span className="flex items-center gap-2 tabular-nums" aria-label={`完成 ${progress.done}/${progress.total}`}>
                    <Progress aria-hidden value={(progress.done / progress.total) * 100} className="h-1.5 w-24 rounded-full bg-muted" />
                    {progress.done}/{progress.total}
                  </span>
                ) : (
                  progress && (
                    <span className="tabular-nums" aria-label={`完成 ${progress.done}/${progress.total}`}>
                      {progress.done}/{progress.total}
                    </span>
                  )
                )}
              </div>
            )}
            {statusLine && (
              <p
                role={statusLine.tone === 'error' ? 'alert' : 'status'}
                className={cn('text-sm', statusLine.tone === 'warning' ? 'text-warning' : statusLine.tone === 'error' ? 'text-destructive' : 'text-muted-foreground')}
              >
                {statusLine.text}
              </p>
            )}
          </div>
          {sections.map((section) => (
            <Section key={section.id} section={section} onSubmitted={() => setSubmits((n) => n + 1)} theme={theme} />
          ))}
        </div>
      )}
      {confirm && (
        <AlertDialog open={confirm.open} onOpenChange={(open) => !open && !confirm.busy && confirm.onCancel()}>
          <AlertDialogContent
            // 因欄位錯誤而關閉時，焦點留給有錯的欄位，不回到頁首的按鈕
            onCloseAutoFocus={(event) => {
              const invalid = document.querySelector<HTMLElement>('[data-slot="page-content"] [aria-invalid="true"]');
              if (invalid) {
                event.preventDefault();
                invalid.focus();
              }
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
              <AlertDialogDescription>{confirm.body}</AlertDialogDescription>
            </AlertDialogHeader>
            {confirm.error && (
              <p role="alert" className="text-sm text-destructive">
                {confirm.error}
              </p>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={confirm.busy}>{confirm.cancelText}</AlertDialogCancel>
              {/* 對話框的確認鍵不佔頁面的主要動作位置（backoffice-ui 核心規則）。preventDefault：確認後由頁面決定關不關，失敗時維持開啟 */}
              <AlertDialogAction
                variant={confirm.tone === 'danger' ? 'destructive' : 'default'}
                disabled={confirm.busy}
                onClick={(event) => {
                  event.preventDefault();
                  confirm.onOk();
                }}
              >
                {confirm.okText}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </PageFrame>
  );
}
