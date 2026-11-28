import { Table, Typography, type TableColumnsType } from 'antd';
import { CONTACT_CHANNEL_LABELS, CONTACT_TARGET_LABELS, recordedByText } from '@/lib/ownership/conflict-view';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import type { OwnershipConflictContact } from '@/lib/types';
import styles from './Conflict.module.css';

// 聯絡紀錄的列表（MIL-225 畫面段二）：對象、管道、結果、聯絡時間、記錄的人。
// 聯絡紀錄只存在平台，不通知任何一方。已決定的個案也顯示這份列表，唯讀。

const columns: TableColumnsType<OwnershipConflictContact> = [
  { title: '對象', dataIndex: 'target', key: 'target', render: (v: OwnershipConflictContact['target']) => CONTACT_TARGET_LABELS[v] },
  { title: '管道', dataIndex: 'channel', key: 'channel', render: (v: OwnershipConflictContact['channel']) => CONTACT_CHANNEL_LABELS[v] },
  { title: '結果', dataIndex: 'outcome', key: 'outcome', render: (v: string) => <span className={styles.reasonText}>{v}</span> },
  { title: '聯絡時間', dataIndex: 'contactedAt', key: 'contactedAt', render: (v: string) => formatTaipeiDateTime(v) },
  { title: '記錄的人', dataIndex: 'recordedBy', key: 'recordedBy', render: (v: string) => recordedByText(v) },
];

export default function ConflictContactList({ contacts }: { contacts: readonly OwnershipConflictContact[] }) {
  return (
    <div className={styles.body}>
      <Table<OwnershipConflictContact>
        size="small"
        rowKey="id"
        pagination={false}
        columns={columns}
        dataSource={[...contacts]}
        locale={{ emptyText: '還沒有聯絡紀錄。' }}
        scroll={{ x: 'max-content' }}
      />
      <Typography.Text type="secondary" className="type-caption">
        聯絡紀錄只存在平台，不會通知任何一方。
      </Typography.Text>
    </div>
  );
}
