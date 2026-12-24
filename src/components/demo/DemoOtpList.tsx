'use client';

import dayjs from 'dayjs';
import { RefreshCwIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/reui/official/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/official/ui/table';
import DemoFrame from './DemoFrame';

export interface DemoMailRow {
  id: string;
  sentAt: string;
  to: string;
  kind: string;
  code: string | null;
}

// demo 的最近驗證碼清單（MIL-103；#1520 換成官方元件）。只給 demo 與本機開發看，新的在前。
export default function DemoOtpList({ rows }: { rows: DemoMailRow[] }) {
  const router = useRouter();
  return (
    <DemoFrame
      title="最近的驗證碼"
      action={
        <Button type="button" variant="outline" onClick={() => router.refresh()}>
          <RefreshCwIcon data-icon="inline-start" aria-hidden />
          重新整理
        </Button>
      }
      notice={{ title: '這一頁只在寄信用 log adapter 時存在', description: '只因 demo 只放測試資料才可接受。接上真實寄信服務後這一頁會消失。伺服器重啟後清單會清空。' }}
    >
      <Table aria-label="最近的驗證碼">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">時間</TableHead>
            <TableHead scope="col">收件人</TableHead>
            <TableHead scope="col">種類</TableHead>
            <TableHead scope="col" className="text-right">驗證碼</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 && (
            <TableRow>
              <TableCell colSpan={4} className="text-center text-muted-foreground">
                還沒有寄出任何信
              </TableCell>
            </TableRow>
          )}
          {rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell>{dayjs(row.sentAt).format('MM-DD HH:mm:ss')}</TableCell>
              <TableCell>{row.to}</TableCell>
              <TableCell>{row.kind}</TableCell>
              <TableCell className="text-right font-medium tabular-nums">{row.code ?? '—'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </DemoFrame>
  );
}
