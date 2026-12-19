'use client';

import { useMemo, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CircleCheck, CircleDashed, CircleDot, type LucideIcon } from 'lucide-react';
import ListWorkspace from '@/components/list-workspace/ListWorkspace';
import { Badge } from '@/components/reui/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/ui/select';
import { BUSINESS_DEFINITIONS, SPINE_STEPS, SPINE_STEP_LABELS, type CaseKind } from '@/lib/case-model';
import { CASE_STATUS_CLASS_LABEL, CASE_STATUS_CLASS_ORDER, DOCUMENT_SIGN_STATE_LABEL, DOCUMENT_SIGN_STATE_ORDER, type CaseListRow, type CaseStatusClass } from '@/lib/case-list/row';
import type { ListConfig } from '@/lib/list-workspace/types';
import { NAV_LABEL } from '@/lib/nav/labels';
import { statusPresentation } from '@/lib/status-presentation';
import { cn } from '@/lib/utils';
import CaseListPeek from './CaseListPeek';

// 新版案件列表（#872，規格 docs/ui/list-spec.md 列表 6，ADR-0113 決議 6）。
// 五種業務的案件在同一張清單：列的標題是資產名稱，並列案件種類、狀態與到簽約的進度 n/m。
// 預設看進行中（未開始加進行中）；已結束的案件切到「全部」或「已結束」才看得到。
// 步驟、前提與進度由 case-model 推導後放在列上（lib/case-list/row.ts），這裡不自己判斷。
// 資料來自資料庫（#911）。資料庫還沒有的示範案件（第二批）由示範資料補上：頁首標「含示範資料」，那幾列的摘要開到示範的詳情。
// 純示範檢視（?account=）頁首標「示範資料」，並能切換示範帳號。

const KINDS = Object.keys(BUSINESS_DEFINITIONS) as CaseKind[];
const caseName = (kind: CaseKind) => BUSINESS_DEFINITIONS[kind].caseName;
const CLASS_ICON: Record<CaseStatusClass, LucideIcon> = { not_started: CircleDashed, in_progress: CircleDot, ended: CircleCheck };

function ClassIcon({ statusClass }: { statusClass: CaseStatusClass }) {
  const Icon = CLASS_ICON[statusClass];
  return <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
}

const distinct = (values: readonly string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
const statusFilter = (value: CaseStatusClass[]) => [{ path: ['statusClass'], operator: 'is_any_of', value }];

/** 主辦與物件的選項取自這個帳號看得到的列。account 是目前的示範帳號，摘要開到案件詳情時帶著它。 */
export function caseListConfig(rows: readonly CaseListRow[], account: string, demoView = true): ListConfig<CaseListRow> {
  const properties = distinct(rows.map((r) => r.property));
  const hosts = distinct(rows.map((r) => r.host));
  const option = (v: string) => ({ value: v, label: v });
  return {
    key: 'cases-next',
    title: NAV_LABEL.cases,
    rowId: (row) => row.id,
    rowName: (row) => `${caseName(row.kind)}，${row.title}`,
    groupings: [
      {
        id: 'statusClass',
        label: '狀態',
        keyOf: (row) => row.statusClass,
        groups: CASE_STATUS_CLASS_ORDER.map((c) => ({ key: c, label: CASE_STATUS_CLASS_LABEL[c], icon: <ClassIcon statusClass={c} /> })),
        collapsedByDefault: ['ended'],
      },
      { id: 'step', label: '步驟', keyOf: (row) => row.step, groups: SPINE_STEPS.map((s) => ({ key: s, label: SPINE_STEP_LABELS[s] })) },
      { id: 'kind', label: '案件種類', keyOf: (row) => row.kind, groups: KINDS.map((k) => ({ key: k, label: caseName(k) })) },
      { id: 'property', label: '物件', keyOf: (row) => row.property, groups: properties.map((p) => ({ key: p, label: p })) },
      { id: 'host', label: '主辦', keyOf: (row) => row.host, groups: hosts.map((h) => ({ key: h, label: h })) },
    ],
    filters: [
      { id: 'statusClass', label: '狀態', kind: 'select', options: CASE_STATUS_CLASS_ORDER.map((c) => ({ value: c, label: CASE_STATUS_CLASS_LABEL[c] })), valuesOf: (row) => [row.statusClass] },
      { id: 'kind', label: '案件種類', kind: 'select', options: KINDS.map((k) => ({ value: k, label: caseName(k) })), valuesOf: (row) => [row.kind] },
      { id: 'property', label: '物件', kind: 'select', options: properties.map(option), valuesOf: (row) => [row.property] },
      { id: 'host', label: '主辦', kind: 'select', options: hosts.map(option), valuesOf: (row) => [row.host] },
      // 案件裡任一份文件符合任一所選狀態就列出（#953）。只有「是」：沒有文件資料的列（別組織主辦）不符合任何狀態
      {
        id: 'documentState',
        label: '文件狀態',
        kind: 'select',
        isOnly: true,
        options: DOCUMENT_SIGN_STATE_ORDER.map((s) => ({ value: s, label: DOCUMENT_SIGN_STATE_LABEL[s] })),
        valuesOf: (row) => [...new Set(row.documentStates)],
      },
      // 租期與輸入的區間有重疊就列出（#954）。沒有起日的案件不列入；有起日沒迄日（不定期）視為持續到無限遠
      { id: 'term', label: '租期', kind: 'date-range', periodOf: (row) => ({ start: row.termStart, end: row.termEnd }) },
      { id: 'keyword', label: '關鍵字', kind: 'text', textOf: (row) => `${row.title} ${row.keywords}` },
    ],
    orders: [
      // 沒有迄日的案件（草稿、不定期）排在最後
      { id: 'termEnd', label: '迄日', compare: (a, b) => (a.termEnd ?? '9999').localeCompare(b.termEnd ?? '9999') },
      { id: 'step', label: '步驟', compare: (a, b) => SPINE_STEPS.indexOf(a.step) - SPINE_STEPS.indexOf(b.step) },
      { id: 'title', label: '物件', compare: (a, b) => a.title.localeCompare(b.title, 'zh-Hant') },
    ],
    presets: [
      { id: 'active', label: '進行中', state: { filters: statusFilter(['not_started', 'in_progress']) } },
      { id: 'all', label: '全部', state: {} },
      { id: 'ended', label: '已結束', state: { filters: statusFilter(['ended']) } },
    ],
    leading: (row) => <ClassIcon statusClass={row.statusClass} />,
    primary: (row) => row.title,
    columns: [
      { id: 'kind', label: '案件種類', defaultOn: true, hideBelow: 'md', widthClass: 'w-28', render: (row) => <span className="truncate">{caseName(row.kind)}</span> },
      { id: 'state', label: '狀態', defaultOn: true, widthClass: 'w-16', render: (row) => <span className="truncate">{statusPresentation('case', row.state).label}</span> },
      {
        id: 'step',
        label: '步驟',
        defaultOn: true,
        hideBelow: 'lg',
        widthClass: 'w-32',
        render: (row) =>
          row.blockedBy.length > 0 ? (
            <span className="truncate font-medium text-foreground">等{row.blockedBy.join('、')}生效</span>
          ) : (
            <span className="truncate">{SPINE_STEP_LABELS[row.step]}</span>
          ),
      },
      {
        id: 'progress',
        label: '到簽約的進度',
        defaultOn: true,
        align: 'end',
        widthClass: 'w-20',
        render: (row) =>
          row.progress.total > 0 ? (
            <span className={cn('tabular-nums', row.progress.done === row.progress.total && 'text-foreground')} aria-label={`到簽約的進度 ${row.progress.done} / ${row.progress.total}`}>
              簽約 {row.progress.done}/{row.progress.total}
            </span>
          ) : null,
      },
      { id: 'host', label: '主辦', defaultOn: false, hideBelow: 'xl', widthClass: 'w-40', render: (row) => <span className="truncate">{row.host}</span> },
      { id: 'termEnd', label: '迄日', defaultOn: false, hideBelow: 'lg', widthClass: 'w-24', render: (row) => <span className="tabular-nums">{row.termEnd ?? ''}</span> },
    ],
    // 資料庫的案件開到案件詳情；示範資料的列開到新版示範詳情（#874），帶著目前的示範帳號
    open: {
      peek: (row) => <CaseListPeek row={row} caseName={caseName(row.kind)} />,
      href: (row) => (row.source === 'demo' || demoView ? `/cases/${encodeURIComponent(row.id)}?account=${encodeURIComponent(account)}` : `/cases/${encodeURIComponent(row.id)}`),
    },
    empty: { reason: '目前沒有案件。主辦的案件，以及你的物件上別家業者主辦的案件，會出現在這裡。' },
  };
}

export interface CaseListNextProps {
  rows: readonly CaseListRow[];
  /** 登入者的 email，或純示範檢視時選的示範帳號。示範列的詳情帶著它。 */
  account: string;
  /** 純示範檢視才有：能切換的示範帳號。沒有時讀資料庫。 */
  accounts?: readonly { email: string; label: string }[];
  /** 列裡有示範資料補上的案件。 */
  includesDemo?: boolean;
}

export default function CaseListNext({ rows, account, accounts, includesDemo = false }: CaseListNextProps) {
  const router = useRouter();
  const [pending, startSwitch] = useTransition();
  const config = useMemo(() => caseListConfig(rows, account, accounts !== undefined), [rows, account, accounts]);
  const switchAccount = (email: string) => startSwitch(() => router.push(`/cases?account=${encodeURIComponent(email)}`));

  return (
    <ListWorkspace
      // 換帳號是換一整份清單：篩選、收合的分組與開著的摘要不留到下一個帳號
      key={account}
      config={config}
      rows={rows}
      headerExtra={
        accounts ? (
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
        ) : includesDemo ? (
          <Badge variant="outline">含示範資料</Badge>
        ) : undefined
      }
    />
  );
}
