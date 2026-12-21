'use client';

import { useState } from 'react';
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogMedia, AlertDialogTitle, AlertDialogTrigger } from '@/components/reui/ui/alert-dialog';
import { Button } from '@/components/reui/ui/button';
import { Input } from '@/components/reui/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/reui/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/reui/ui/toggle-group';
import { StatusBadge } from '@/components/reui/patterns/ListRow';

// 代號頁（設計系統，#1132）的實際外觀示範：每一組語意代號用真的元件排給人看。
// 外觀只來自主題檔（theme-reui.css）的代號：data-layer、data-type、data-tone、data-density 是主題檔規則的掛點，這裡不寫色碼與 px（G1、G2）。
// 範例文字是示範用的句子，不是業務資料。

export type TokenDemoId = 'layers' | 'text' | 'state' | 'controls' | 'density';

function Layers() {
  return (
    <div data-slot="token-demo" className="p-4">
      <div data-layer="page" className="flex gap-4 rounded-xl border p-6">
        <div data-layer="card" className="flex flex-1 flex-col gap-1 rounded-xl border p-4">
          <p data-type="title">卡片</p>
          <p data-type="hint">放在頁面底色上的白色面，內容都在這一層。</p>
        </div>
        <div data-layer="aside" className="flex w-56 flex-col gap-1 rounded-xl border p-4">
          <p data-type="title">右欄</p>
          <p data-type="hint">資訊頁右側的屬性。</p>
        </div>
      </div>
    </div>
  );
}

function TextLevels() {
  return (
    <div data-slot="token-demo" className="flex flex-col gap-4 p-4">
      <div className="flex flex-col gap-1">
        <p data-type="title">合約的簽署進度</p>
        <p data-type="body">屋主可以在這裡看到每一份合約目前停在哪一步，以及下一步要由誰處理。</p>
        <p data-type="hint">最後更新於今天上午 10:30</p>
      </div>
      <div className="flex flex-col gap-1 border-t pt-4">
        <p data-type="body">一般字重：租期從 2027 年 1 月 1 日開始，為期 12 個月。</p>
        <p data-type="body-strong">加粗字重：租期從 2027 年 1 月 1 日開始，為期 12 個月。</p>
      </div>
    </div>
  );
}

const STATE_ALERTS = [
  { tone: 'success', icon: CircleCheck, title: '已送出簽署邀請', text: '承租人會收到一封簽署邀請信。' },
  { tone: 'warning', icon: TriangleAlert, title: '租期少於 3 個月', text: '請再確認租期與續約的安排。' },
  { tone: 'danger', icon: CircleAlert, title: '合約存不了', text: '統一編號必須是 8 碼數字。' },
  { tone: 'info', icon: Info, title: '合約已建立草稿', text: '補完欄位後就能送簽。' },
] as const;

const STATE_BADGES = [
  { tone: 'success', label: '成功' },
  { tone: 'warning', label: '警告' },
  { tone: 'error', label: '危險' },
  { tone: 'progress', label: '資訊' },
] as const;

function Confirm({ tone, trigger, title, text, action, destructive }: { tone: 'danger' | 'info'; trigger: string; title: string; text: string; action: string; destructive: boolean }) {
  const Icon = tone === 'danger' ? TriangleAlert : Info;
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline">{trigger}</Button>
      </AlertDialogTrigger>
      <AlertDialogContent data-tone={tone}>
        <AlertDialogHeader>
          <AlertDialogMedia>
            <Icon aria-hidden />
          </AlertDialogMedia>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant={destructive ? 'destructive' : 'default'}>{action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function States() {
  return (
    <div data-slot="token-demo" className="flex flex-col gap-4 p-4">
      <div className="grid grid-cols-2 gap-4">
        {STATE_ALERTS.map(({ tone, icon: Icon, title, text }) => (
          <Alert key={tone} data-tone={tone}>
            <Icon aria-hidden />
            <AlertTitle>{title}</AlertTitle>
            <AlertDescription>{text}</AlertDescription>
          </Alert>
        ))}
      </div>
      <div className="flex items-center gap-2">
        {STATE_BADGES.map(({ tone, label }) => (
          <StatusBadge key={tone} status={{ tone, label }} />
        ))}
      </div>
      <div className="flex items-center gap-2">
        <Confirm tone="danger" trigger="看危險操作的確認視窗" title="刪除這份草稿？" text="刪除後無法復原，已填的欄位也會一起刪除。" action="刪除" destructive />
        <Confirm tone="info" trigger="看一般確認視窗" title="送出簽署邀請？" text="送出後承租人會收到邀請信，合約內容就不能再改。" action="送出" destructive={false} />
      </div>
    </div>
  );
}

function Controls() {
  return (
    <div data-slot="token-demo" className="flex flex-col gap-4 p-4">
      <div className="flex items-center gap-3">
        <Button>預設按鈕</Button>
        <Button variant="outline">次要按鈕</Button>
        <Button size="lg">頁首最重要的按鈕</Button>
      </div>
      <div className="flex items-center gap-3">
        <Input aria-label="輸入框範例" placeholder="輸入框" className="w-48" />
        <NativeSelect aria-label="下拉選單範例" className="w-48">
          <NativeSelectOption>下拉選單</NativeSelectOption>
          <NativeSelectOption>第二個選項</NativeSelectOption>
        </NativeSelect>
      </div>
    </div>
  );
}

// 狀態的名稱與色調是狀態呈現表的既有合約狀態（簽署中、已完成、草稿、已撤回）。這一層不得匯入 lib，
// 所以寫在這裡，由 DesignSystemSettings.test.ts 對照狀態呈現表，不一致時測試失敗
export const DENSITY_ROWS = [
  { id: 'c1', name: '信義路三段 120 號 5 樓', kind: '租賃合約', contractStatus: 'awaiting_tenant', status: { tone: 'progress', label: '簽署中' } },
  { id: 'c2', name: '民生東路二段 88 號 3 樓之 2', kind: '包租合約', contractStatus: 'completed', status: { tone: 'success', label: '已完成' } },
  { id: 'c3', name: '中山北路一段 33 號', kind: '委託管理合約', contractStatus: 'draft', status: { tone: 'neutral', label: '草稿' } },
  { id: 'c4', name: '復興南路一段 9 號 2 樓', kind: '租賃合約', contractStatus: 'voided', status: { tone: 'warning', label: '已撤回' } },
] as const;

function Density() {
  const [density, setDensity] = useState<'comfortable' | 'compact'>('comfortable');
  return (
    <div data-slot="token-demo" data-density={density} className="flex flex-col gap-3 py-4">
      <div data-slot="density-toolbar" className="flex items-center px-4">
        <ToggleGroup type="single" variant="outline" value={density} aria-label="表格密度" onValueChange={(value) => value && setDensity(value as 'comfortable' | 'compact')}>
          <ToggleGroupItem value="comfortable">寬鬆</ToggleGroupItem>
          <ToggleGroupItem value="compact">緊密</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>物件</TableHead>
            <TableHead>類型</TableHead>
            <TableHead>狀態</TableHead>
            <TableHead>
              <span className="sr-only">動作</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {DENSITY_ROWS.map((row) => (
            <TableRow key={row.id}>
              <TableCell>{row.name}</TableCell>
              <TableCell>{row.kind}</TableCell>
              <TableCell>
                <StatusBadge status={row.status} />
              </TableCell>
              <TableCell>
                <Button variant="outline">查看</Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export default function TokenDemo({ id }: { id: TokenDemoId }) {
  switch (id) {
    case 'layers':
      return <Layers />;
    case 'text':
      return <TextLevels />;
    case 'state':
      return <States />;
    case 'controls':
      return <Controls />;
    case 'density':
      return <Density />;
  }
}
