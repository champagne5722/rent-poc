'use client';

import { useMemo, useState, useTransition } from 'react';
import { App as AntApp, Button, Flex, Input, Popconfirm, Switch, Table, Tag, Typography } from 'antd';
import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { DisplayCode } from '@/components/DisplayCode';
import ListPage from '@/components/page/ListPage';
import CreateCaseEntry from '@/components/property/CreateCaseEntry';
import StatusTag from '@/components/StatusTag';
import { formatEquipmentItem } from '@/lib/equipment';
import { anchorSummary } from '@/lib/properties/anchor-display';
import {
  archivedUnitCount,
  countGroupsByStage,
  EMPTY_PROPERTY_LIST_FILTER,
  isPropertyListFilterActive,
  LISTED_PROPERTY_STAGES,
  representativeUnit,
  selectPropertyGroups,
  type PropertyListFilter,
} from '@/lib/properties/group-list';
import { PROPERTIES_EMPTY_TEXT, PROPERTIES_TAB_INTRO } from '@/lib/properties/registration-display';
import { unitShortText } from '@/lib/properties/unit-display';
import { statusPresentation } from '@/lib/status-presentation';
import type { PropertyGroup, PropertyGroupUnit } from '@/lib/types';
import styles from './PropertyList.module.css';

// 物件列表的「物件」分頁（MIL-177，ADR-0027 決議 5；MIL-221）：一列是一個物件，展開列是它底下自己組織的租賃單位。
// 只列兩種階段：物件（property），與所有權已變更（ownership_changed）。登錄申請在另一個分頁。判斷一律用 stage，不用核對狀態。
// 所有權已變更的那一筆用 StatusTag 顯示「所有權登記已變更」，唯讀，只留封存。
// 資料由 server component 載入後傳進來，這裡只管篩選、展開與列上操作。頁首與登錄表單在 PropertyListTabs。
// 列上操作成功後呼叫 router.refresh()，讓 server component 重新載入資料。
// 建立案件的入口在物件列與租賃單位列（CreateCaseEntry），只有階段是 property 的物件才出現（ADR-0029 決議 1、MIL-205）。
// 每一列不預先查能建的案件種類，使用者打開那一列的入口時才查。

export interface PropertyListProps {
  groups: PropertyGroup[];
  /** 打開編輯表單（編輯某個租賃單位）。 */
  onEdit: (unit: PropertyGroupUnit) => void;
  /** 打開登錄表單。 */
  onRegister: () => void;
  /** 有登錄申請時，空狀態多一個前往申請分頁的按鈕。 */
  registrationCount: number;
  onOpenRegistrations: () => void;
}

/** 金額固定用 en-US 分組：server 與瀏覽器的語系不同時，輸出也一致。 */
const formatRent = (rent: number | null): string => (rent != null ? `$${rent.toLocaleString('en-US')}` : '—');

/** 所有權已變更的物件唯讀，只留封存（MIL-221）。 */
function ArchiveButton({ name, onConfirm }: { name: string; onConfirm: () => void }) {
  return (
    <Popconfirm title="確定封存此物件？" description="封存後，物件唯讀。已建立的案件與合約不會取消。" okText="封存" cancelText="取消" onConfirm={onConfirm}>
      <Button type="link" size="small" aria-label={`封存${name}`}>
        封存
      </Button>
    </Popconfirm>
  );
}

export default function PropertyList({ groups, onEdit, onRegister, registrationCount, onOpenRegistrations }: PropertyListProps) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [, startRefresh] = useTransition();
  const [filter, setFilter] = useState<PropertyListFilter>(EMPTY_PROPERTY_LIST_FILTER);
  // 預設展開所有物件，列出底下的租賃單位。使用者收合的物件記在這裡，重新載入後仍維持
  const [collapsed, setCollapsed] = useState<readonly string[]>([]);

  const rows = useMemo(() => selectPropertyGroups(groups, filter), [groups, filter]);
  const counts = useMemo(() => countGroupsByStage(groups, filter), [groups, filter]);
  const archivedCount = useMemo(() => archivedUnitCount(groups), [groups]);
  const totalVisible = counts.property + counts.ownership_changed;
  const refresh = () => startRefresh(() => router.refresh());
  const patchFilter = (patch: Partial<PropertyListFilter>) => setFilter((f) => ({ ...f, ...patch }));

  const remove = async (id: string) => {
    const res = await fetch(`/api/properties/${id}`, { method: 'DELETE' });
    const json = await res.json();
    if (!res.ok) {
      message.error(json.error ?? '刪除失敗');
    } else if (json.data.result === 'archived') {
      message.success('物件已封存');
    } else {
      message.success('物件已刪除');
    }
    refresh();
  };

  const unitTable = (group: PropertyGroup) => (
    <div className={styles.units}>
      <Table<PropertyGroupUnit>
        rowKey="id"
        size="small"
        pagination={false}
        dataSource={group.units}
        aria-label={`${representativeUnit(group).name}的租賃單位`}
        columns={[
          {
            // 租賃單位的顯示編碼（GLOSSARY「顯示編碼」），不含建號，口頭溝通與客服對照用。不保證唯一
            title: '顯示編碼',
            width: 128,
            render: (_, unit) => <DisplayCode code={unit.unit?.display_code} />,
          },
          { title: '單位', width: 96, render: (_, unit) => (unit.unit ? unitShortText(unit.unit) : '—') },
          {
            title: '名稱',
            dataIndex: 'name',
            render: (name: string, unit) => (
              <Flex align="center" gap="small" wrap>
                <Link href={`/properties/${unit.id}`}>{name}</Link>
                {unit.archived_at && <Tag>已封存</Tag>}
              </Flex>
            ),
          },
          { title: '型態', dataIndex: 'type', width: 96 },
          { title: '坪數', dataIndex: 'size', width: 64, render: (v: number | null) => v ?? '—' },
          { title: '預設租金', dataIndex: 'default_rent', width: 96, render: formatRent },
          {
            title: '設備',
            dataIndex: 'equipment',
            render: (equipment: PropertyGroupUnit['equipment']) =>
              equipment.length ? (
                <Flex wrap gap="var(--space-xxs)" className={styles.unitTags}>
                  {equipment.map((e) => (
                    <Tag key={e.name}>{formatEquipmentItem(e)}</Tag>
                  ))}
                </Flex>
              ) : (
                '—'
              ),
          },
          {
            // 操作欄放最右，用文字連結，最常用的動作放第一個（docs/ui/composite-components.md）
            title: '操作',
            width: 230,
            render: (_, unit) =>
              unit.archived_at ? (
                <Typography.Text type="secondary">已封存，唯讀</Typography.Text>
              ) : group.stage === 'ownership_changed' ? (
                <Flex align="center" gap="small">
                  <Typography.Text type="secondary">唯讀</Typography.Text>
                  <ArchiveButton name={unit.name} onConfirm={() => void remove(unit.id)} />
                </Flex>
              ) : (
                <Flex align="center">
                  {group.stage === 'property' && <CreateCaseEntry propertyId={unit.id} type="link" size="small" />}
                  <Button type="link" size="small" aria-label={`編輯${unit.name}`} onClick={() => onEdit(unit)}>
                    編輯
                  </Button>
                  <Popconfirm
                    title="確定刪除此物件？"
                    description="已成立的物件不會刪除，會改為封存。"
                    okText="刪除"
                    cancelText="取消"
                    onConfirm={() => void remove(unit.id)}
                  >
                    <Button type="link" size="small" danger aria-label={`刪除${unit.name}`}>
                      刪除
                    </Button>
                  </Popconfirm>
                </Flex>
              ),
          },
        ]}
      />
    </div>
  );

  return (
    <ListPage<PropertyGroup, PropertyListFilter['stage']>
      intro={PROPERTIES_TAB_INTRO}
      filter={{
        status: {
          value: filter.stage,
          onChange: (stage) => patchFilter({ stage }),
          options: [
            { value: 'all', label: '全部', count: totalVisible },
            ...LISTED_PROPERTY_STAGES.map((stage) => ({
              value: stage,
              label: statusPresentation('propertyStage', stage).label,
              count: counts[stage],
            })),
          ],
        },
        active: isPropertyListFilterActive(filter),
        onClear: () => setFilter(EMPTY_PROPERTY_LIST_FILTER),
        children: (
          <>
            <Input
              allowClear
              placeholder="搜尋名稱、地址、建號、顯示編碼"
              prefix={<SearchOutlined aria-hidden />}
              value={filter.keyword}
              onChange={(e) => patchFilter({ keyword: e.target.value })}
              className={styles.search}
              aria-label="搜尋物件"
            />
            {archivedCount > 0 && (
              <Flex align="center" gap="small">
                <Switch size="small" checked={filter.showArchived} onChange={(showArchived) => patchFilter({ showArchived })} aria-label="顯示已封存的物件" />
                <Typography.Text type="secondary">顯示已封存（{archivedCount}）</Typography.Text>
              </Flex>
            )}
          </>
        ),
      }}
      empty={{
        description: PROPERTIES_EMPTY_TEXT,
        action: (
          <Flex gap="small" justify="center" wrap>
            <Button icon={<PlusOutlined />} onClick={onRegister}>
              登錄物件
            </Button>
            {registrationCount > 0 && <Button onClick={onOpenRegistrations}>查看登錄申請（{registrationCount}）</Button>}
          </Flex>
        ),
      }}
      table={{
        rowKey: 'id',
        dataSource: rows,
        // 欄寬明確，1440 寬、側欄展開時不必橫向捲動；視窗更窄時才捲動，操作欄固定在右側（比照合約列表）
        scroll: { x: 1116 },
        expandable: {
          expandedRowRender: unitTable,
          expandedRowKeys: rows.map((g) => g.id).filter((id) => !collapsed.includes(id)),
          onExpand: (expanded, group) => setCollapsed((c) => (expanded ? c.filter((id) => id !== group.id) : [...c, group.id])),
        },
        columns: [
          {
            title: '物件',
            width: 200,
            render: (_, group) => <Link href={`/properties/${group.id}`}>{representativeUnit(group).name}</Link>,
          },
          { title: '地址', dataIndex: 'address', width: 220 },
          { title: '建號', width: 220, render: (_, group) => anchorSummary(group.anchor) },
          // 階段用 stage 判斷：所有權已變更的物件，核對狀態仍是待核對，不能拿來顯示（MIL-221）
          { title: '狀態', width: 150, render: (_, group) => <StatusTag kind="propertyStage" value={group.stage} /> },
          { title: '租賃單位', width: 96, render: (_, group) => `${group.units.length} 個` },
          {
            title: '操作',
            width: 230,
            fixed: 'right',
            render: (_, group) => {
              const unit = representativeUnit(group);
              return (
                <Flex align="center">
                  {/* 物件列不預先查能建的種類，打開選單時才查代表單位（整戶）。只有階段是 property 的物件有入口；所有權已變更的物件唯讀，只留封存（MIL-221） */}
                  {group.stage === 'property' && !unit.archived_at && <CreateCaseEntry propertyId={unit.id} type="link" size="small" />}
                  {group.stage === 'ownership_changed' && !unit.archived_at && <ArchiveButton name={representativeUnit(group).name} onConfirm={() => void remove(unit.id)} />}
                  <Link href={`/properties/${group.id}`}>
                    <Button type="link" size="small" aria-label={`查看${representativeUnit(group).name}`}>
                      查看
                    </Button>
                  </Link>
                </Flex>
              );
            },
          },
        ],
      }}
    />
  );
}
