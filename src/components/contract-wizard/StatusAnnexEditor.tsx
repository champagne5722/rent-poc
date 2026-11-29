'use client';

// 現況確認書的編輯表格（MIL-71、MIL-212 畫面段甲）：固定項目清單，每列選狀態、填備註。
// 租賃合約的現況確認附件與委託管理合約的現況確認書共用這一份。兩者的差別只有每列能選的狀態與狀態用字，
// 由 `statusOptionsOf` 傳入。沒有傳時，每列都是正常、有瑕疵、不適用三種，用字是共用的狀態用字（租賃的行為）。
// 有瑕疵的項目必須填備註，備註有字數上限，附件才一定放得進 PDF 的一頁。

import { Input, Select, Table } from 'antd';
import {
  STATUS_ANNEX_NOTE_MAX,
  STATUS_ANNEX_STATUSES,
  STATUS_ANNEX_STATUS_LABELS,
  type StatusAnnex,
  type StatusAnnexRow,
  type StatusAnnexStatus,
} from '@/lib/status-annex';
import styles from './steps.module.css';

export interface StatusOption {
  value: StatusAnnexStatus;
  label: string;
}

/** 預設的狀態選項：三種狀態，用字取自共用的狀態用字。租賃的現況確認附件用它。 */
export function defaultStatusOptions(): StatusOption[] {
  return STATUS_ANNEX_STATUSES.map((status) => ({ value: status, label: STATUS_ANNEX_STATUS_LABELS[status] }));
}

interface Props {
  annex: StatusAnnex;
  onChange: (annex: StatusAnnex) => void;
  /** 每列能選的狀態與用字。沒有傳時用預設的三種。 */
  statusOptionsOf?: (row: StatusAnnexRow) => StatusOption[];
}

export default function StatusAnnexEditor({ annex, onChange, statusOptionsOf }: Props) {
  const patch = (index: number, values: Partial<StatusAnnexRow>) =>
    onChange({ ...annex, rows: annex.rows.map((row, i) => (i === index ? { ...row, ...values } : row)) });
  const defaults = defaultStatusOptions();
  return (
    <Table<StatusAnnexRow>
      size="small"
      rowKey="id"
      dataSource={annex.rows}
      pagination={false}
      columns={[
        { title: '項目', dataIndex: 'label' },
        {
          title: '狀態',
          width: 130,
          render: (_, row, index) => (
            <Select
              size="small"
              className={styles.full}
              placeholder="請選擇"
              value={row.status}
              onChange={(v) => patch(index, { status: v })}
              options={statusOptionsOf ? statusOptionsOf(row) : defaults}
              aria-label={`${row.label}的狀態`}
            />
          ),
        },
        {
          title: '備註',
          width: 260,
          render: (_, row, index) => (
            <Input
              size="small"
              placeholder={row.status === 'defect' ? '必填' : '選填'}
              maxLength={STATUS_ANNEX_NOTE_MAX}
              status={row.status === 'defect' && row.note.trim() === '' ? 'error' : undefined}
              value={row.note}
              onChange={(e) => patch(index, { note: e.target.value })}
              aria-label={`${row.label}的備註`}
            />
          ),
        },
      ]}
    />
  );
}
