'use client';

import { Button, Table, Typography } from 'antd';
import type { TableProps } from 'antd';
import Link from 'next/link';
import SettingsSection from '@/components/page/SettingsSection';
import {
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
}

type Row = RequestUnitRow & { caseId: string | null; draftHref: string | null };

export default function RequestUnitsSection({ request, marks, cases, canDraft, principal }: RequestUnitsSectionProps) {
  const isMasterLease = request.kind === 'master_lease';
  const entry = masterLeaseEntry({ request, cases, marks, canDraft, principal });
  const rows: Row[] = isMasterLease ? entry.rows : unitRows(request.units, marks).map((row) => ({ ...row, caseId: null, draftHref: null }));

  const columns: TableProps<Row>['columns'] = [
    { title: '名稱', dataIndex: 'name', render: (name: string) => <span className={styles.wrap}>{name}</span> },
    { title: '地址', dataIndex: 'address', render: (address: string) => <span className={styles.wrap}>{address}</span> },
    { title: '建號', dataIndex: 'buildingNo', width: 120 },
    { title: '委託人的權利範圍', dataIndex: 'rightsText', width: 140 },
  ];
  if (isMasterLease) {
    columns.push({
      title: '擬約',
      key: 'draft',
      width: 160,
      render: (_, row) =>
        row.caseId ? (
          <Link href={`/cases/${row.caseId}`}>
            <Button type="link" size="small" aria-label={`${OPEN_CASE_LABEL}，${row.name}`}>
              {OPEN_CASE_LABEL}
            </Button>
          </Link>
        ) : row.draftHref ? (
          <Link href={row.draftHref}>
            <Button type="link" size="small" aria-label={`${MASTER_LEASE_DRAFT_LABEL}，${row.name}`}>
              {MASTER_LEASE_DRAFT_LABEL}
            </Button>
          </Link>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    });
  }

  return (
    <SettingsSection title={UNITS_SECTION_TITLE} description={UNITS_SECTION_DESCRIPTION}>
      <Table<Row> rowKey="propertyId" size="small" pagination={false} dataSource={rows} columns={columns} scroll={{ x: 'max-content' }} aria-label={UNITS_SECTION_TITLE} />
    </SettingsSection>
  );
}
