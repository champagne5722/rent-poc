import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import DemoSmsList, { type DemoSmsRow } from '@/components/demo/DemoSmsList';
import { recentLoggedSms } from '@/lib/sms';
import { documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle('demo 簡訊紀錄') };

// demo 的簡訊紀錄頁（#534）。只在簡訊通道啟用且用記錄用 adapter 時存在，其他情況一律回找不到。
// 正式環境沒設定 SMS_CHANNEL_ENABLED=true 時通道停用，這頁回找不到。保護靠外層的 Basic Auth（ADR-0011）。
export default async function DemoSmsPage() {
  await connection();
  const items = recentLoggedSms();
  if (!items) notFound();

  const rows: DemoSmsRow[] = items.map((sms) => ({ id: sms.id, sentAt: sms.sentAt.toISOString(), to: sms.to, text: sms.text }));
  return <DemoSmsList rows={rows} />;
}
