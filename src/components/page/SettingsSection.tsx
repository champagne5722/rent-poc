'use client';

import { Card, Flex } from 'antd';
import type { ReactNode } from 'react';

// 設定類頁面的區段（MIL-181、ADR-0090）：一張 Card size="small" 加標題，標題右側放該區段的動作。
// 沒有常駐說明的欄位。含隱私、金流或法律效果的事實，放在欄位旁的提示或卡片內容之後的一行次要文字。
// 只組合 antd 的 Card 與 Flex。卡片裡不再放卡片，表格直接放在區段內。

export interface SettingsSectionProps {
  title: string;
  /** 標題右側的動作。 */
  extra?: ReactNode;
  children: ReactNode;
}

export default function SettingsSection({ title, extra, children }: SettingsSectionProps) {
  return (
    <Card size="small" title={title} extra={extra}>
      <Flex vertical gap="middle">
        {children}
      </Flex>
    </Card>
  );
}
