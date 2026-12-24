'use client';

// demo 寄件紀錄（MIL-120；#1520 換成官方元件）：Mock 模式寄出的信。信不會離開伺服器，紀錄只存在伺服器記憶體。
import { useState } from 'react';
import { CircleAlertIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Alert, AlertTitle } from '@/components/reui/official/ui/alert';
import { Badge } from '@/components/reui/official/ui/badge';
import { Button } from '@/components/reui/official/ui/button';
import BusyIcon from '@/components/auth/BusyIcon';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/official/ui/table';
import DemoFrame from './DemoFrame';

export interface DemoMailRow {
  id: string;
  sentAt: string;
  from: string | null;
  to: string;
  kind: string;
  subject: string;
  text: string;
}

const formatTime = (iso: string) => new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'medium', hour12: false }).format(new Date(iso));

export default function DemoMailList({ rows }: { rows: DemoMailRow[] }) {
  const router = useRouter();
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function sendTest() {
    setSending(true);
    setFailed(false);
    try {
      const res = await fetch('/api/demo/notify', { method: 'POST', body: JSON.stringify({}) });
      if (!res.ok) throw new Error(String(res.status));
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  }

  return (
    <DemoFrame
      title="寄件紀錄"
      action={
        <Button type="button" variant="outline" disabled={sending} aria-busy={sending || undefined} onClick={() => void sendTest()}>
          {sending && <BusyIcon />}
          送出測試通知
        </Button>
      }
      notice={{ title: 'Mock 模式：信不會真的寄出', description: '紀錄只存在伺服器記憶體，服務重啟後清空。接上真實寄信服務後，這一頁不再提供。' }}
    >
      {failed && (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>送出測試通知失敗。可能沒有登入，或目前的帳號不屬於任何組織。</AlertTitle>
        </Alert>
      )}
      <Table aria-label="寄件紀錄">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">寄出時間</TableHead>
            <TableHead scope="col">寄件名義</TableHead>
            <TableHead scope="col">收件人</TableHead>
            <TableHead scope="col">種類</TableHead>
            <TableHead scope="col">主旨</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="text-center text-muted-foreground">
                還沒有寄出的信。按「送出測試通知」會寄一封。
              </TableCell>
            </TableRow>
          )}
          {rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell>{formatTime(row.sentAt)}</TableCell>
              <TableCell>{row.from ?? <span className="text-muted-foreground">平台預設</span>}</TableCell>
              <TableCell>{row.to}</TableCell>
              <TableCell>
                <Badge variant="outline">{row.kind}</Badge>
              </TableCell>
              <TableCell className="whitespace-normal">
                <details>
                  <summary className="cursor-pointer">{row.subject}</summary>
                  <p className="mt-2 whitespace-pre-wrap text-muted-foreground">{row.text}</p>
                </details>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </DemoFrame>
  );
}
