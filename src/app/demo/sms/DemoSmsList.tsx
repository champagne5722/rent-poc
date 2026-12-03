'use client';

// demo 簡訊紀錄（#534）：記錄用 adapter 收下的簡訊。簡訊不會離開伺服器，紀錄只存在伺服器記憶體。
import { Alert, Button, Flex, Table, Typography, type TableColumnsType } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useRouter } from 'next/navigation';
import styles from './DemoSmsList.module.css';

export interface DemoSmsRow {
  id: string;
  sentAt: string;
  to: string;
  text: string;
}

const formatTime = (iso: string) =>
  new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'medium', hour12: false }).format(new Date(iso));

const columns: TableColumnsType<DemoSmsRow> = [
  { title: '收下時間', dataIndex: 'sentAt', key: 'sentAt', render: (v: string) => formatTime(v), width: 200 },
  { title: '收件號碼', dataIndex: 'to', key: 'to', width: 180 },
  { title: '內文', dataIndex: 'text', key: 'text', render: (v: string) => <Typography.Paragraph className={styles.body}>{v}</Typography.Paragraph> },
];

export default function DemoSmsList({ rows }: { rows: DemoSmsRow[] }) {
  const router = useRouter();
  return (
    <Flex vertical gap="middle" className={styles.page}>
      <Flex justify="space-between" align="center" gap="small" wrap>
        <Typography.Title level={4}>簡訊紀錄</Typography.Title>
        <Button icon={<ReloadOutlined />} onClick={() => router.refresh()}>
          重新整理
        </Button>
      </Flex>
      <Alert type="info" showIcon title="記錄模式：簡訊不會真的傳出" description="紀錄只存在伺服器記憶體，服務重啟後清空。接上真實簡訊服務後，這一頁不再提供。" />
      <Table<DemoSmsRow>
        size="middle"
        rowKey="id"
        columns={columns}
        dataSource={rows}
        pagination={false}
        locale={{ emptyText: '還沒有收到簡訊' }}
      />
    </Flex>
  );
}
