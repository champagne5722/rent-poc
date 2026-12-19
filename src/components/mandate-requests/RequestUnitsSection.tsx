'use client';

import { Button, Card, Flex, Table, Typography } from 'antd';
import type { TableProps } from 'antd';
import {
  DRAFT_ENTRY_AVAILABLE,
  LETTING_DRAFT_LABEL,
  lettingEntry,
  masterLeaseEntry,
  MASTER_LEASE_DRAFT_LABEL,
  OPEN_CASE_LABEL,
  unitRows,
  UNITS_SECTION_DESCRIPTION,
  UNITS_SECTION_TITLE,
  type DraftInput,
  type RequestUnitRow,
} from '@/lib/mandate-requests/practice-detail';
import type { PracticeMandateRequest, PracticeRequestCase, PracticeRequestUnitMark } from '@/lib/types';
import type { ManagementDraft } from './DraftContractEntry';
import styles from './mandate-requests.module.css';

// 受託的租賃單位（MIL-210 畫面段）。業者的申請詳情，申請已接受或已完成時顯示。
// 逐單位列名稱、地址、建號與委託人的權利範圍（全部、N分之M，讀不到是「未核對」）。
// 只有委託人自己的建號與權利範圍：不顯示其他共有人、謄本與屋主的其他申請。
// 住宅包租申請多一欄「擬約」：每個租賃單位各自「擬定包租合約」，連到建約精靈（帶 request 參數）。
// 已有該單位的包租案件時改顯示「前往案件」。不做批次。委託管理申請的擬約入口在「下一步」，這裡沒有。

export interface RequestUnitsSectionProps extends Pick<DraftInput, 'canDraft' | 'principal'> {
  request: Pick<PracticeMandateRequest, 'id' | 'kind' | 'status' | 'units'>;
  marks: readonly PracticeRequestUnitMark[];
  cases: readonly PracticeRequestCase[];
  /** 委託租賃申請逐單位擬約（#855）。 */
  draft?: Pick<ManagementDraft, 'busy' | 'create'>;
}

type Row = RequestUnitRow & { caseId: string | null; draftHref: string | null; draftUnitId?: string | null };

export default function RequestUnitsSection({ request, marks, cases, canDraft, principal, draft }: RequestUnitsSectionProps) {
  const perUnit = request.kind === 'master_lease' || request.kind === 'letting_mandate';
  const input = { request, cases, marks, canDraft, principal };
  const rows: Row[] =
    request.kind === 'master_lease'
      ? masterLeaseEntry(input).rows
      : request.kind === 'letting_mandate'
        ? lettingEntry(input).rows.map((row) => ({ ...row, draftHref: null, draftUnitId: row.canDraft ? row.unitId : null }))
        : unitRows(request.units, marks).map((row) => ({ ...row, caseId: null, draftHref: null }));

  const columns: TableProps<Row>['columns'] = [
    { title: '名稱', dataIndex: 'name', render: (name: string) => <span className={styles.wrap}>{name}</span> },
    { title: '地址', dataIndex: 'address', render: (address: string) => <span className={styles.wrap}>{address}</span> },
    { title: '建號', dataIndex: 'buildingNo', width: 120 },
    { title: '委託人的權利範圍', dataIndex: 'rightsText', width: 140 },
  ];
  if (perUnit) {
    columns.push({
      title: '擬約',
      key: 'draft',
      width: 160,
      render: (_, row) =>
        row.caseId ? (
          <Button type="link" size="small" href={`/cases/${row.caseId}`} aria-label={`${OPEN_CASE_LABEL}，${row.name}`}>
            {OPEN_CASE_LABEL}
          </Button>
        ) : !DRAFT_ENTRY_AVAILABLE ? (
          <Typography.Text type="secondary">—</Typography.Text>
        ) : row.draftHref ? (
          <Button type="link" size="small" href={row.draftHref} aria-label={`${MASTER_LEASE_DRAFT_LABEL}，${row.name}`}>
            {MASTER_LEASE_DRAFT_LABEL}
          </Button>
        ) : row.draftUnitId && draft ? (
          <Button type="link" size="small" loading={draft.busy} onClick={() => void draft.create('letting_mandate', row.draftUnitId!)} aria-label={`${LETTING_DRAFT_LABEL}，${row.name}`}>
            {LETTING_DRAFT_LABEL}
          </Button>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    });
  }

  return (
    <Card size="small" title={UNITS_SECTION_TITLE}>
      <Flex vertical gap="middle">
        <Table<Row> rowKey="propertyId" size="small" pagination={false} dataSource={rows} columns={columns} scroll={{ x: 'max-content' }} aria-label={UNITS_SECTION_TITLE} />
        {/* 說明含隱私的事實（只列委託人自己的部分），放在表格之後，原文不改 */}
        <Typography.Text type="secondary">{UNITS_SECTION_DESCRIPTION}</Typography.Text>
      </Flex>
    </Card>
  );
}
