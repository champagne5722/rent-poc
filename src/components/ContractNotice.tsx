'use client';

// 合約詳情頁的提醒（#259）：頁首之下至多一個 Alert。
// 共有人同意書提醒、操作失敗、簽署中失效警示可能同時出現，合併成同一個 Alert，多個原因逐項列在裡面。
// 一項時，Alert 的標題與內文就是那一項。兩項以上時，標題寫件數，每項有小標題、內文與自己的動作。
// 帶動作的項目（例如撤回）把動作留在同一個 Alert 內，動作不得是 primary。

import { Alert, Flex, Typography } from 'antd';
import type { ReactNode } from 'react';

export interface NoticeItem {
  key: string;
  type: 'error' | 'warning' | 'info';
  title: string;
  body: ReactNode;
  /** 這一項的處理動作，不得是 primary。 */
  action?: ReactNode;
}

const SEVERITY = { info: 0, warning: 1, error: 2 } as const;

/** 合併後的 Alert 取最嚴重的那一項的類型。 */
export function mergedNoticeType(items: readonly NoticeItem[]): NoticeItem['type'] {
  return items.reduce<NoticeItem['type']>((top, item) => (SEVERITY[item.type] > SEVERITY[top] ? item.type : top), 'info');
}

export function mergedNoticeTitle(items: readonly NoticeItem[]): string {
  return items.length === 1 ? items[0].title : `有 ${items.length} 件事需要處理`;
}

export default function ContractNotice({ items }: { items: readonly NoticeItem[] }) {
  if (items.length === 0) return null;
  const single = items.length === 1;
  return (
    <Alert
      type={mergedNoticeType(items)}
      showIcon
      title={mergedNoticeTitle(items)}
      description={
        <Flex vertical gap="middle">
          {items.map((item) => (
            <Flex key={item.key} vertical gap="small">
              {!single && <Typography.Text strong>{item.title}</Typography.Text>}
              {item.body}
              {item.action}
            </Flex>
          ))}
        </Flex>
      }
    />
  );
}
