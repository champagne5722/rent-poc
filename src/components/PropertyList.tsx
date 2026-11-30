'use client';

import { useMemo, useState, useTransition } from 'react';
import { Button, Flex, Input, Switch, Table, Tag, Typography } from 'antd';
import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { DisplayCode } from '@/components/DisplayCode';
import ListPage from '@/components/page/ListPage';
import ArchivePropertyButton from '@/components/property/ArchivePropertyButton';
import CreateCaseEntry from '@/components/property/CreateCaseEntry';
import SourceTag from '@/components/property/SourceTag';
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
import { PROPERTIES_EMPTY_TEXT } from '@/lib/properties/registration-display';
import { isSourceLocked, masterLeaseRequestId, SOURCE_LOCKED_NOTE } from '@/lib/properties/source-display';
import { unitShortText } from '@/lib/properties/unit-display';
import { statusPresentation } from '@/lib/status-presentation';
import type { PropertyGroup, PropertyGroupUnit } from '@/lib/types';
import styles from './PropertyList.module.css';

// 物件列表的「物件」分頁（MIL-177，ADR-0027 決議 5；MIL-221）：一列是一個物件，展開列是它底下自己組織的租賃單位。
// 只列兩種階段：物件（property），與所有權已變更（ownership_changed）。登錄申請在另一個分頁。判斷一律用 stage，不用核對狀態。
// 所有權已變更的那一筆用 StatusTag 顯示「所有權登記已變更」，唯讀，只留封存。
// 資料由 server component 載入後傳進來，這裡只管篩選、展開與列上操作。頁首與登錄表單在 PropertyListTabs。
// 列上操作成功後呼叫 router.refresh()，讓 server component 重新載入資料。
// 列表只有已成立的物件，所以列上的動作是「封存」，沒有「刪除」（MIL-233）。確認文字與詳情頁共用 ArchivePropertyButton。
// 建立案件的入口在物件列與租賃單位列（CreateCaseEntry），只有階段是 property 的物件才出現（ADR-0029 決議 1、MIL-205）。
// 每一列不預先查能建的案件種類，使用者打開那一列的入口時才查。
// 來源（MIL-210 畫面段）：業者因為屋主的申請持有的物件，物件列與租賃單位列都有「來自委託管理申請」「來自住宅包租申請」標籤，連到申請。
// 這些列唯讀：不顯示「編輯」與「封存」，旁邊寫原因。包租申請的列建包租案件時，把申請 ID 帶進精靈。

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

export default function PropertyList({ groups, onEdit, onRegister, registrationCount, onOpenRegistrations }: PropertyListProps) {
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
                <SourceTag source={unit.source} />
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
                  <ArchivePropertyButton id={unit.id} name={unit.name} variant="link" onArchived={refresh} />
                </Flex>
              ) : (
                <Flex align="center" wrap>
                  {group.stage === 'property' && <CreateCaseEntry propertyId={unit.id} type="link" size="small" requestId={masterLeaseRequestId(unit.source)} />}
                  {isSourceLocked(unit.source) ? (
                    <Typography.Text type="secondary" className="type-caption">
                      {SOURCE_LOCKED_NOTE}
                    </Typography.Text>
                  ) : (
                    <>
                      <Button type="link" size="small" aria-label={`編輯${unit.name}`} onClick={() => onEdit(unit)}>
                        編輯
                      </Button>
                      <ArchivePropertyButton id={unit.id} name={unit.name} variant="link" onArchived={refresh} />
                    </>
                  )}
                </Flex>
              ),
          },
        ]}
      />
    </div>
  );

  return (
    <ListPage<PropertyGroup, PropertyListFilter['stage']>
      filter={{
        // 頁面上方已有「物件」「登錄申請」頁籤，狀態篩選用下拉選單，一頁只留一層切換（MIL-279）
        statusAs: 'select',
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
        // 欄寬明確。1440 寬、側欄展開時，容器內可用寬約 1118px，欄寬總和 1016 加展開欄 48，不必橫向捲動（MIL-279）
        // 視窗更窄時才捲動，操作欄固定在右側（比照合約列表）
        scroll: { x: 1016 },
        expandable: {
          expandedRowRender: unitTable,
          expandedRowKeys: rows.map((g) => g.id).filter((id) => !collapsed.includes(id)),
          onExpand: (expanded, group) => setCollapsed((c) => (expanded ? c.filter((id) => id !== group.id) : [...c, group.id])),
        },
        columns: [
          {
            title: '物件',
            width: 180,
            render: (_, group) => (
              <Flex align="center" gap="small" wrap>
                <Link href={`/properties/${group.id}`}>{representativeUnit(group).name}</Link>
                <SourceTag source={group.source} />
              </Flex>
            ),
          },
          { title: '地址', dataIndex: 'address', width: 200 },
          { title: '建號', width: 200, render: (_, group) => anchorSummary(group.anchor) },
          // 階段用 stage 判斷：所有權已變更的物件，核對狀態仍是待核對，不能拿來顯示（MIL-221）
          { title: '狀態', width: 140, render: (_, group) => <StatusTag kind="propertyStage" value={group.stage} /> },
          { title: '租賃單位', width: 96, render: (_, group) => `${group.units.length} 個` },
          {
            title: '操作',
            width: 200,
            fixed: 'right',
            render: (_, group) => {
              const unit = representativeUnit(group);
              return (
                <Flex align="center">
                  {/* 物件列不預先查能建的種類，打開選單時才查代表單位（整戶）。只有階段是 property 的物件有入口；所有權已變更的物件唯讀，只留封存（MIL-221） */}
                  {group.stage === 'property' && !unit.archived_at && (
                    <CreateCaseEntry propertyId={unit.id} type="link" size="small" requestId={masterLeaseRequestId(unit.source)} />
                  )}
                  {group.stage === 'ownership_changed' && !unit.archived_at && <ArchivePropertyButton id={unit.id} name={unit.name} variant="link" onArchived={refresh} />}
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
