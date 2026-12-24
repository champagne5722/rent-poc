'use client';

import { useMemo, useState } from 'react';
import { Building2, CircleAlert, CircleCheck, CircleDashed, Clock, Package, TriangleAlert, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/reui/ui/button';
import ListWorkspace from '@/components/list-workspace/ListWorkspace';
import { FLOW_STATUS_LABEL, FLOW_STATUS_ORDER, type FlowStatus } from '@/lib/asset-list/flow';
import {
  ASSET_HEALTH_LABEL,
  ASSET_HEALTH_ORDER,
  ASSET_HOLDING_LABEL,
  ASSET_USAGE_LABEL,
  ASSET_VIEW_LABEL,
  ASSET_VIEW_ORDER,
  NO_LOCATION,
  type AssetFlowAction,
  type AssetHealth,
  type AssetHoldingForm,
  type AssetListRow,
  type AssetUsage,
  type AssetView,
  type PropertyAssetRow,
} from '@/lib/asset-list/row';
import type { ListConfig, ListRule } from '@/lib/list-workspace/types';
import { NAV_LABEL } from '@/lib/nav/labels';
import CreateCaseDialog from '@/components/case-create/CreateCaseDialog';
import { isNewCaseKind, type NewCaseKind } from '@/lib/property-case-entry';
import AssetListPeek from './AssetListPeek';

// 新版資產列表（#873，規格 docs/ui/list-spec.md 列表 1、3，ADR-0113 決議 2 到 4）。
// 一張清單三個檢視分頁：不動產（預設，依健康度分組）、動產與服務（依位置分組；預設只看使用中）。服務類不計入動產的筆數。
// 列上有流動狀況（只有物件）、目前的流動、狀況、內容、持有；列尾的選單「發起流動」列出這件資產能新增的案件。
// 流動狀況、健康度與可新增的案件都由純函式推導後放在列上（lib/asset-list），這裡只顯示。
// 頁首沒有「示範資料」標示與示範帳號切換，連結不帶 ?account=（#981）。
// 摘要與完整頁開到物件詳情。選了「新增」加案件種類（租賃、委託管理、委託租賃、包租、轉租）開建立對話框，建立後導到新版文件頁（#946、#947、#948）。

const HEALTH_ICON: Record<AssetHealth, LucideIcon> = {
  at_risk: CircleAlert,
  attention: TriangleAlert,
  on_track: CircleCheck,
  no_business: CircleDashed,
  not_established: Clock,
};

const MOVABLE_GROUP = 'movable';
const PROPERTY_GROUP = 'property';
const HOLDING_ORDER: readonly AssetHoldingForm[] = ['sole', 'tenants_in_common', 'joint_ownership', 'trust', 'external', 'unknown', 'none'];
const HEALTH_RANK = (row: AssetListRow) => (row.view === 'property' ? ASSET_HEALTH_ORDER.indexOf(row.health) : ASSET_HEALTH_ORDER.length);

const flowOfHint = (hint: string | undefined): FlowStatus | null => FLOW_STATUS_ORDER.find((s) => s === hint) ?? null;

const rule = (path: string, value: string[]): ListRule => ({ path: [path], operator: 'is_any_of', value });
const viewFilter = (view: AssetView): ListRule[] => [rule('view', [view])];
const inUseOnly = (view: AssetView): ListRule[] => [rule('view', [view]), rule('usage', ['in_use'])];

const isProperty = (row: AssetListRow): row is PropertyAssetRow => row.view === 'property';
const optionOf = <T extends string>(values: readonly T[], labels: Record<T, string>) => values.map((v) => ({ value: v, label: labels[v] }));

/** 篩選選項：待轉租只有承租單位的包租業者看得到，這份列裡沒有時不列選項，屋主的畫面不出現（#1323）。 */
const flowStatusesOf = (rows: readonly AssetListRow[]): FlowStatus[] =>
  FLOW_STATUS_ORDER.filter((s) => s !== 'awaiting_sublease' || rows.some((r) => isProperty(r) && r.flowCounts.awaiting_sublease > 0));

/** 列的連結開到物件詳情。 */
export function assetListConfig(rows: readonly AssetListRow[], onInitiate: (row: PropertyAssetRow, action: AssetFlowAction) => void, canRegister = false): ListConfig<AssetListRow> {
  const locations = [...new Set(rows.flatMap((r) => (isProperty(r) ? [] : [r.location])))].sort((a, b) => (a === NO_LOCATION ? 1 : b === NO_LOCATION ? -1 : a.localeCompare(b, 'zh-Hant')));
  const hasMovable = rows.some((r) => !isProperty(r));
  const hasProperty = rows.some(isProperty);
  const detailHref = (row: AssetListRow, tab?: 'cases') => {
    if (!isProperty(row) || !row.established) return undefined;
    return tab ? undefined : `/properties/${encodeURIComponent(row.id)}`;
  };
  return {
    key: 'assets-next',
    title: NAV_LABEL.properties,
    rowId: (row) => row.id,
    rowName: (row) => (isProperty(row) ? row.title : `${row.title}，${row.location}，${row.stateText}`),
    groupings: [
      {
        id: 'health',
        label: '健康度',
        keyOf: (row) => (isProperty(row) ? row.health : MOVABLE_GROUP),
        groups: [
          ...ASSET_HEALTH_ORDER.map((h) => {
            const Icon = HEALTH_ICON[h];
            return { key: h, label: ASSET_HEALTH_LABEL[h], icon: <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" /> };
          }),
          ...(hasMovable ? [{ key: MOVABLE_GROUP, label: '動產與服務' }] : []),
        ],
      },
      {
        id: 'location',
        label: '位置',
        keyOf: (row) => (isProperty(row) ? PROPERTY_GROUP : row.location),
        groups: [...locations.map((l) => ({ key: l, label: l })), ...(hasProperty ? [{ key: PROPERTY_GROUP, label: '物件' }] : [])],
      },
      { id: 'holding', label: '持有', keyOf: (row) => row.holding.form, groups: HOLDING_ORDER.map((h) => ({ key: h, label: ASSET_HOLDING_LABEL[h] })) },
    ],
    filters: [
      { id: 'view', label: '資產類型', kind: 'select', options: optionOf(ASSET_VIEW_ORDER, ASSET_VIEW_LABEL), valuesOf: (row) => [row.view] },
      { id: 'flow', label: '流動狀況', kind: 'select', options: optionOf(flowStatusesOf(rows), FLOW_STATUS_LABEL), valuesOf: (row) => (isProperty(row) ? [...new Set<FlowStatus>(row.units.map((u) => u.flow))] : []) },
      { id: 'usage', label: '使用狀態', kind: 'select', options: optionOf(['in_use', 'retired'] as const satisfies readonly AssetUsage[], ASSET_USAGE_LABEL), valuesOf: (row) => (isProperty(row) ? [] : [row.usage]) },
      { id: 'health', label: '健康度', kind: 'select', options: optionOf(ASSET_HEALTH_ORDER, ASSET_HEALTH_LABEL), valuesOf: (row) => (isProperty(row) ? [row.health] : []) },
      { id: 'holding', label: '持有', kind: 'select', options: optionOf(HOLDING_ORDER, ASSET_HOLDING_LABEL), valuesOf: (row) => [row.holding.form] },
      { id: 'keyword', label: '關鍵字', kind: 'text', textOf: (row) => `${row.title} ${row.keywords}` },
    ],
    orders: [
      { id: 'title', label: '名稱', compare: (a, b) => a.title.localeCompare(b.title, 'zh-Hant') },
      { id: 'health', label: '健康度', compare: (a, b) => HEALTH_RANK(a) - HEALTH_RANK(b) || a.title.localeCompare(b.title, 'zh-Hant') },
    ],
    presets: [
      { id: 'property', label: ASSET_VIEW_LABEL.property, state: { groupBy: 'health', filters: viewFilter('property') } },
      { id: 'movable', label: ASSET_VIEW_LABEL.movable, state: { groupBy: 'location', filters: inUseOnly('movable') } },
      { id: 'service', label: ASSET_VIEW_LABEL.service, state: { groupBy: 'location', filters: inUseOnly('service') } },
    ],
    leading: (row) => {
      const Icon = isProperty(row) ? Building2 : Package;
      return <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
    },
    primary: (row) => row.title,
    columns: [
      // 每個狀況的數字是按鈕（可存取名稱必須包含看得到的字「出租中 1」，axe label-content-name-mismatch）：點了開摘要，租賃單位只留該狀況（#873 補充需求、#1111）
      {
        id: 'flow',
        label: '流動狀況',
        defaultOn: true,
        hideBelow: 'lg',
        widthClass: 'w-60',
        interactive: true,
        render: (row, cell) =>
          isProperty(row) && row.established ? (
            <span className="flex min-w-0 flex-wrap items-center gap-x-1">
              {FLOW_STATUS_ORDER.filter((s) => row.flowCounts[s] > 0).flatMap((s, i) => [
                ...(i > 0 ? [<span key={`${s}-sep`} aria-hidden>・</span>] : []),
                <Button key={s} type="button" variant="ghost" size="xs" aria-label={`${FLOW_STATUS_LABEL[s]} ${row.flowCounts[s]}，只看這個狀況的租賃單位：${row.title}`} onClick={() => cell.openPeek(s)}>
                  {FLOW_STATUS_LABEL[s]} <span className="tabular-nums">{row.flowCounts[s]}</span>
                </Button>,
              ])}
            </span>
          ) : null,
      },
      { id: 'current', label: '目前的流動', defaultOn: true, hideBelow: 'xl', widthClass: 'w-44', render: (row) => <span className="truncate">{row.currentFlow}</span> },
      { id: 'state', label: '狀況', defaultOn: true, hideBelow: 'md', widthClass: 'w-20', render: (row) => <span className="truncate">{row.stateText}</span> },
      { id: 'content', label: '內容', defaultOn: true, hideBelow: 'xl', widthClass: 'w-36', render: (row) => <span className="truncate">{row.content}</span> },
      { id: 'holding', label: '持有', defaultOn: true, hideBelow: 'xl', widthClass: 'w-32', render: (row) => <span className="truncate">{row.holding.text}</span> },
    ],
    // 摘要的「開啟完整頁」開到資產詳情（#888）。還沒成立的登錄申請和動產沒有詳情頁
    open: {
      peek: (row, hint) => <AssetListPeek key={row.id} row={row} timelineHref={detailHref(row, 'cases')} initialFlow={flowOfHint(hint)} />,
      href: (row) => detailHref(row) ?? null,
    },
    // 頁首右側的建立動作（backoffice-ui：列表頁的建立動作在頁首右側）。登錄物件的權限與 /properties/new 相同（property.manage）。
    // 舊列表的登錄入口在 #903 移除，這裡接回。
    create: { label: '新增物件', href: '/properties/new', allowed: canRegister },
    rowMenu: { label: '發起流動' },
    rowActions: (row) => (isProperty(row) ? row.actions.map((a) => ({ id: a.kind, label: a.label, onSelect: () => onInitiate(row, a) })) : []),
    // 空狀態寫下一步（#1088）：有 property.manage 時放到新增物件的動作（default 樣式，ListWorkspace 的 EmptyState）；沒有時只寫原因與找誰
    empty: canRegister
      ? { reason: '目前沒有資產。先登錄第一個物件，你的物件與動產，或你受託的物件，都會出現在這裡。', action: { label: '新增物件', href: '/properties/new' } }
      : { reason: '目前沒有資產。你的物件與動產，或你受託的物件，會出現在這裡。你的角色不能登錄物件，請向你所屬組織的管理員確認。' },
  };
}

export interface AssetListNextProps {
  rows: readonly AssetListRow[];
  /** 能不能登錄物件（property.manage）。 */
  canRegister?: boolean;
}

/** 資料庫的資料還沒有的部分，頁首的說明。健康度的推導範圍見 lib/asset-list/live-health.ts。 */
export const LIVE_HEALTH_NOTE = '健康度依案件、租期、刊登與修繕判斷，帳務的資料還沒有寫入。';

export default function AssetListNext({ rows, canRegister = false }: AssetListNextProps) {
  // 對話框關閉時只把 open 關掉、留著內容，淡出的過程中字才不會消失
  const [creating, setCreating] = useState<{ row: PropertyAssetRow; kind: NewCaseKind } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const config = useMemo(
    () =>
      assetListConfig(
        rows,
        (row, action) => {
          if (!isNewCaseKind(action.kind)) return;
          setCreating({ row, kind: action.kind });
          setCreateOpen(true);
        },
        canRegister,
      ),
    [rows, canRegister],
  );

  return (
    <>
      <ListWorkspace config={config} rows={rows} headerExtra={<span className="ml-auto min-w-0 text-right text-xs text-muted-foreground">{LIVE_HEALTH_NOTE}</span>} />
      <CreateCaseDialog open={createOpen} onOpenChange={setCreateOpen} asset={creating ? { id: creating.row.id, title: creating.row.title } : undefined} initialKind={creating?.kind} occupiedUnitIds={creating?.row.occupiedUnitIds} />
    </>
  );
}
