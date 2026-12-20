'use client';

import { Alert, Flex, Table, Typography } from 'antd';
import type { DemoLoginAccount } from '@/lib/demo-seed/login-accounts';

// 示範站的登入頁與「還沒有加入任何組織」畫面的說明（#1088）：說明這是示範站、列出示範帳號、說明去哪裡取驗證碼。
// 只用 antd 的 Alert、Table、Typography，沒有自己的樣式。帳號由頁面從示範資料的帳號定義產生後傳進來；
// 正式環境頁面傳 null，這個元件不出現，帳號清單也不會送到瀏覽器。

export default function DemoAccountNotice({ accounts }: { accounts: readonly DemoLoginAccount[] | null }) {
  if (!accounts) return null;
  return (
    <Alert
      type="info"
      showIcon
      title="這是示範站"
      description={
        <Flex vertical gap="small">
          <Typography.Text>可以用下列任一個示範帳號登入，看已準備好資料的業務流程。示範站不寄信：輸入 email 後，到示範驗證碼頁找收件人是這個 email 的那一列，取 6 碼驗證碼。</Typography.Text>
          {/* 連結獨立成一行：夾在句子裡的連結會被 axe 的 link-in-text-block 判違規 */}
          <Typography.Link href="/demo/otp">開啟示範驗證碼頁</Typography.Link>
          <Table<DemoLoginAccount>
            size="small"
            pagination={false}
            rowKey="email"
            dataSource={[...accounts]}
            columns={[
              { title: 'email', dataIndex: 'email' },
              { title: '身分', dataIndex: 'identity' },
            ]}
          />
        </Flex>
      }
    />
  );
}
