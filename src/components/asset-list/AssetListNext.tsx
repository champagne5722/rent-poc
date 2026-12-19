'use client';

import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Building2, CircleAlert, CircleCheck, CircleDashed, Clock, Package, TriangleAlert, type LucideIcon } from 'lucide-react';
import ListWorkspace from '@/components/list-workspace/ListWorkspace';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/ui/select';
import { FLOW_STATUS_LABEL, FLOW_STATUS_ORDER, flowSummaryText, type FlowStatus } from '@/lib/asset-list/flow';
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
import AssetListPeek from './AssetListPeek';

// 新版資產列表（#873，規格 docs/ui/list-spec.md 列表 1、3，ADR-0113 決議 2 到 4）。
// 一張清單三個檢視分頁：不動產（預設，依健康度分組）、動產與服務（依位置分組；預設只看使用中）。服務類不計入動產的筆數。
// 列上有流動狀況（只有物件）、目前的流動、狀況、內容、持有；列尾的選單「發起流動」列出這件資產能新增的案件。
// 流動狀況、健康度與可新增的案件都由純函式推導後放在列上（lib/asset-list、示範資料的 asset-list-rows.ts），這裡只顯示。
// 帶示範帳號（account）時是示範資料：頁首標「示範資料」、能切換示範帳號，選了「新增」只說明不寫入。
// 沒帶示範帳號時讀資料庫（#912）：沒有標記與切換，摘要與完整頁開到物件詳情，選了「新增」帶去物件詳情。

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

const rule = (path: string, value: string[]): ListRule => ({ path: [path], operator: 'is_any_of', value });
const viewFilter = (view: AssetView): ListRule[] => [rule('view', [view])];
const inUseOnly = (view: AssetView): ListRule[] => [rule('view', [view]), rule('usage', ['in_use'])];

const isProperty = (row: AssetListRow): row is PropertyAssetRow => row.view === 'property';
const optionOf = <T extends string>(values: readonly T[], labels: Record<T, string>) => values.map((v) => ({ value: v, label: labels[v] }));

/** account 是 undefined 時是資料庫的資料，列的連結開到物件詳情（資料庫的編號）。 */
export function assetListConfig(rows: readonly AssetListRow[], account: string | undefined, onInitiate: (row: PropertyAssetRow, action: AssetFlowAction) => void, canRegister = false): ListConfig<AssetListRow> {
  const locations = [...new Set(rows.flatMap((r) => (isProperty(r) ? [] : [r.location])))].sort((a, b) => (a === NO_LOCATION ? 1 : b === NO_LOCATION ? -1 : a.localeCompare(b, 'zh-Hant')));
  const hasMovable = rows.some((r) => !isProperty(r));
  const hasProperty = rows.some(isProperty);
  const detailHref = (row: AssetListRow, tab?: 'cases') => {
    if (!isProperty(row) || !row.established) return undefined;
    if (account === undefined) return tab ? undefined : `/properties/${encodeURIComponent(row.id)}`;
    return `/properties/${encodeURIComponent(row.id)}?account=${encodeURIComponent(account)}${tab ? `&tab=${tab}` : ''}`;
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
      { id: 'flow', label: '流動狀況', kind: 'select', options: optionOf(FLOW_STATUS_ORDER, FLOW_STATUS_LABEL), valuesOf: (row) => (isProperty(row) ? [...new Set<FlowStatus>(row.units.map((u) => u.flow))] : []) },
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
      { id: 'flow', label: '流動狀況', defaultOn: true, hideBelow: 'lg', widthClass: 'w-36', render: (row) => (isProperty(row) && row.established ? <span className="truncate">{flowSummaryText(row.flowCounts)}</span> : null) },
      { id: 'current', label: '目前的流動', defaultOn: true, hideBelow: 'xl', widthClass: 'w-44', render: (row) => <span className="truncate">{row.currentFlow}</span> },
      { id: 'state', label: '狀況', defaultOn: true, hideBelow: 'md', widthClass: 'w-20', render: (row) => <span className="truncate">{row.stateText}</span> },
      { id: 'content', label: '內容', defaultOn: true, hideBelow: 'xl', widthClass: 'w-36', render: (row) => <span className="truncate">{row.content}</span> },
      { id: 'holding', label: '持有', defaultOn: true, hideBelow: 'xl', widthClass: 'w-32', render: (row) => <span className="truncate">{row.holding.text}</span> },
    ],
    // 摘要的「開啟完整頁」開到新版資產詳情（#888），帶著目前的示範帳號。還沒成立的登錄申請和動產沒有詳情頁
    open: {
      peek: (row) => <AssetListPeek key={row.id} row={row} timelineHref={detailHref(row, 'cases')} />,
      href: (row) => detailHref(row) ?? null,
    },
    // 頁首右側的建立動作（backoffice-ui：列表頁的建立動作在頁首右側）。登錄物件的權限與 /properties/new 相同（property.manage）。
    // 舊列表的登錄入口在 #903 移除，這裡接回；示範資料不寫入，不顯示。
    create: { label: '新增物件', href: '/properties/new', allowed: canRegister },
    rowMenu: { label: '發起流動' },
    rowActions: (row) => (isProperty(row) ? row.actions.map((a) => ({ id: a.kind, label: a.label, onSelect: () => onInitiate(row, a) })) : []),
    empty: { reason: '目前沒有資產。你的物件與動產，或你受託的物件，會出現在這裡。' },
  };
}

export interface AssetListNextProps {
  rows: readonly AssetListRow[];
  /** 目前看的是哪一個示範帳號。沒有帶（undefined）是資料庫的資料。 */
  account?: string;
  accounts?: readonly { email: string; label: string }[];
  /** 能不能登錄物件（property.manage）。只有資料庫的畫面傳，示範資料不顯示登錄入口。 */
  canRegister?: boolean;
}

/** 資料庫的資料還沒有的部分，頁首的說明。健康度的推導範圍見 lib/asset-list/live-health.ts。 */
export const LIVE_HEALTH_NOTE = '健康度依案件、租期、刊登與修繕判斷，帳務的資料還沒有寫入。';

export default function AssetListNext({ rows, account, accounts = [], canRegister = false }: AssetListNextProps) {
  const router = useRouter();
  const [pending, startSwitch] = useTransition();
  // 對話框關閉時只把 open 關掉、留著內容，淡出的過程中字才不會消失
  const [initiating, setInitiating] = useState<{ row: PropertyAssetRow; action: AssetFlowAction } | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const config = useMemo(
    () =>
      assetListConfig(rows, account, (row, action) => {
        setInitiating({ row, action });
        setDialogOpen(true);
      }, account === undefined && canRegister),
    [rows, account, canRegister],
  );
  const switchAccount = (email: string) => startSwitch(() => router.push(`/properties?account=${encodeURIComponent(email)}`));
  const caseName = initiating?.action.label.replace(/^新增/, '') ?? '';

  return (
    <>
      <ListWorkspace
        // 換帳號是換一整份清單：篩選、收合的分組與開著的摘要不留到下一個帳號
        key={account}
        config={config}
        rows={rows}
        headerExtra={
          account === undefined ? (
            <span className="ml-auto min-w-0 text-right text-xs text-muted-foreground">{LIVE_HEALTH_NOTE}</span>
          ) : (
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
          )
        }
      />
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{initiating?.action.label}</DialogTitle>
            <DialogDescription>
              {account === undefined
                ? `新版還沒有建立${caseName}的畫面。請到「${initiating?.row.title}」的物件詳情新增。`
                : `這是示範資料，不會寫入任何東西。正式版會開啟建立${caseName}的畫面，並自動帶入「${initiating?.row.title}」這件資產。`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            {account === undefined && (
              <DialogClose asChild>
                <Button size="sm" variant="outline">
                  取消
                </Button>
              </DialogClose>
            )}
            <Button asChild size="sm">
              {account === undefined && initiating ? (
                <Link href={`/properties/${encodeURIComponent(initiating.row.id)}`}>開啟物件詳情</Link>
              ) : (
                <button type="button" onClick={() => setDialogOpen(false)}>
                  知道了
                </button>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
