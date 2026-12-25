'use client';

// demo 簡訊紀錄（#534；#1520 換成官方元件）：記錄用 adapter 收下的簡訊。簡訊不會離開伺服器，紀錄只存在伺服器記憶體。
import { RefreshCwIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/reui/official/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/official/ui/table';
import DemoFrame from './DemoFrame';

export interface DemoSmsRow {
  id: string;
  sentAt: string;
  to: string;
  text: string;
}

const formatTime = (iso: string) => new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'medium', hour12: false }).format(new Date(iso));

export default function DemoSmsList({ rows }: { rows: DemoSmsRow[] }) {
  const router = useRouter();
  return (
    <DemoFrame
      title="簡訊紀錄"
      action={
        <Button type="button" variant="outline" onClick={() => router.refresh()}>
          <RefreshCwIcon data-icon="inline-start" aria-hidden />
          重新整理
        </Button>
      }
      notice={{ title: '記錄模式：簡訊不會真的傳出', description: '紀錄只存在伺服器記憶體，服務重啟後清空。接上真實簡訊服務後，這一頁不再提供。' }}
    >
      <Table aria-label="簡訊紀錄">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">收下時間</TableHead>
            <TableHead scope="col">收件號碼</TableHead>
            <TableHead scope="col">內文</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 && (
            <TableRow>
              <TableCell colSpan={3} className="text-center text-muted-foreground">
                還沒有收到簡訊
              </TableCell>
            </TableRow>
          )}
          {rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell>{formatTime(row.sentAt)}</TableCell>
              <TableCell>{row.to}</TableCell>
              <TableCell className="whitespace-pre-wrap">{row.text}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </DemoFrame>
  );
}
