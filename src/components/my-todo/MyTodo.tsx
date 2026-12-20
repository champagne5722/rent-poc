'use client';

import { CircleAlert, CircleDot, Clock, FileText, Hourglass, Inbox, MessageSquare, Wrench, type LucideIcon } from 'lucide-react';
import ListWorkspace from '@/components/list-workspace/ListWorkspace';
import { Badge } from '@/components/reui/ui/badge';
import type { MyTodoKind, MyTodoRow } from '@/lib/my-todo/row';
import type { ListConfig } from '@/lib/list-workspace/types';
import { TODO_GROUP_LABEL, TODO_GROUP_ORDER, type TodoGroup } from '@/lib/my-todo/sort';
import { NAV_LABEL } from '@/lib/nav/labels';
import { cn } from '@/lib/utils';
import MyTodoPeek from './MyTodoPeek';

// 我的待辦（#871，規格 docs/ui/daily-tasks.md 的 T1、docs/ui/linear-patterns.md 的 L4）。
// 分組與順序是產品定義，使用者不能改：已逾期、期限將到、輪到我、等別人。列由 server 端排好序傳進來，這裡不重排。
// 案件的待辦點一下開到案件詳情（#874）；其他待辦開右側摘要。
// 預設讀資料庫（#910）：看得到的是登入者自己的待辦，案件的待辦開到現行的案件詳情。送簽後、進行中與已結案的待辦還沒接上資料庫，頁首標明。
// 示範站與正式站用同一套畫面（#981）：沒有「示範資料」標示與示範帳號切換，八個示範帳號用各帳號登入驗收。

const GROUP_ICON: Record<TodoGroup, LucideIcon> = { overdue: CircleAlert, dueSoon: Clock, myTurn: CircleDot, waiting: Hourglass };
const KIND_ICON: Record<MyTodoKind, LucideIcon> = { case: FileText, request: Inbox, inquiry: MessageSquare, repair: Wrench };

function GroupIcon({ group }: { group: TodoGroup }) {
  const Icon = GROUP_ICON[group];
  return <Icon aria-hidden className={cn('size-4 shrink-0', group === 'overdue' ? 'text-error' : 'text-muted-foreground')} />;
}

function KindIcon({ kind }: { kind: MyTodoKind }) {
  const Icon = KIND_ICON[kind];
  return <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
}

const config: ListConfig<MyTodoRow> = {
  key: 'my-todo',
  title: NAV_LABEL.workbench,
  fixedView: true,
  rowId: (row) => row.id,
  rowName: (row) => `${row.action}，${row.subject}`,
  groupings: [
    {
      id: 'group',
      label: '處理順序',
      keyOf: (row) => row.group,
      groups: TODO_GROUP_ORDER.map((group) => ({ key: group, label: TODO_GROUP_LABEL[group], icon: <GroupIcon group={group} /> })),
    },
  ],
  filters: [],
  orders: [],
  presets: [{ id: 'all', label: '全部', state: {} }],
  leading: (row) => <KindIcon kind={row.kind} />,
  primary: (row) => row.action,
  columns: [
    { id: 'subject', label: '案件或申請', defaultOn: true, hideBelow: 'sm', widthClass: 'w-24', render: (row) => <span className="truncate">{row.subject}</span> },
    { id: 'place', label: '物件', defaultOn: true, hideBelow: 'lg', widthClass: 'w-80', render: (row) => <span className="truncate">{row.place}</span> },
    {
      id: 'when',
      label: '期限或等誰',
      defaultOn: true,
      align: 'end',
      widthClass: 'w-36 max-sm:w-28',
      render: (row) => (
        <span className={cn('truncate tabular-nums', row.group === 'overdue' && 'font-medium text-error')}>{row.waitingFor ? `等${row.waitingFor}` : row.dueText}</span>
      ),
    },
  ],
  // 案件的待辦點一下直接到案件詳情（T1、T7 的點擊上限是 1）；列帶 caseAnchor 時連結多 #錨點，直接到頁內那一區（#1086）；申請、詢問與修繕還沒有新版詳情，開摘要
  open: {
    peek: (row) => <MyTodoPeek row={row} />,
    direct: (row) => (row.caseId ? `/cases/${encodeURIComponent(row.caseId)}${row.caseAnchor ? `#${row.caseAnchor}` : ''}` : null),
  },
  empty: { reason: '目前沒有待辦。有期限將到、輪到你處理，或要等別人回覆的事，會出現在這裡。' },
};

export interface MyTodoProps {
  rows: readonly MyTodoRow[];
}

export default function MyTodo({ rows }: MyTodoProps) {
  return <ListWorkspace config={config} rows={rows} headerExtra={<Badge variant="outline">送簽後的待辦尚未接上</Badge>} />;
}
