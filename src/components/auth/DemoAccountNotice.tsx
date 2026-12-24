'use client';

import { InfoIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/official/ui/table';
import type { DemoLoginAccount } from '@/lib/demo-seed/login-accounts';

// 示範站的登入頁與「還沒有加入任何組織」畫面的說明（#1088；#1520 換成官方元件）：說明這是示範站、列出示範帳號、說明去哪裡取驗證碼。
// 只用官方的 Alert、Table 與 Button，沒有自己的樣式。帳號由頁面從示範資料的帳號定義產生後傳進來；
// 正式環境頁面傳 null，這個元件不出現，帳號清單也不會送到瀏覽器。

export default function DemoAccountNotice({ accounts }: { accounts: readonly DemoLoginAccount[] | null }) {
  if (!accounts) return null;
  return (
    <Alert role="note">
      <InfoIcon aria-hidden />
      <AlertTitle>這是示範站</AlertTitle>
      <AlertDescription className="flex flex-col gap-3">
        <p>可以用下列任一個示範帳號登入，看已準備好資料的業務流程。示範站不寄信：輸入 email 後，到示範驗證碼頁找收件人是這個 email 的那一列，取 6 碼驗證碼。</p>
        {/* 連結獨立成一行：夾在句子裡的連結會被 axe 的 link-in-text-block 判違規 */}
        <div>
          <Button asChild variant="link" className="px-0">
            <a href="/demo/otp">開啟示範驗證碼頁</a>
          </Button>
        </div>
        <Table aria-label="示範帳號">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">email</TableHead>
              <TableHead scope="col">身分</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {accounts.map((account) => (
              <TableRow key={account.email}>
                <TableCell>{account.email}</TableCell>
                <TableCell>{account.identity}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </AlertDescription>
    </Alert>
  );
}
