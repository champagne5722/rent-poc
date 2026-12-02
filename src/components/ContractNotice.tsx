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

/** 多於一項時的標題。預設「有 N 件事需要處理」；項目是提醒不是待辦時，呼叫端給 mergedTitle 取代。 */
export function mergedNoticeTitle(items: readonly NoticeItem[], mergedTitle?: (count: number) => string): string {
  if (items.length === 1) return items[0].title;
  return mergedTitle ? mergedTitle(items.length) : `有 ${items.length} 件事需要處理`;
}

export default function ContractNotice({ items, mergedTitle }: { items: readonly NoticeItem[]; mergedTitle?: (count: number) => string }) {
  if (items.length === 0) return null;
  const single = items.length === 1;
  // 只有一項而且它沒有內文也沒有動作時，標題就是全部內容，不渲染空的內文區
  const titleOnly = single && !items[0].body && !items[0].action;
  return (
    <Alert
      type={mergedNoticeType(items)}
      showIcon
      title={mergedNoticeTitle(items, mergedTitle)}
      description={
        titleOnly ? undefined : (
          <Flex vertical gap="middle">
            {items.map((item) => (
              <Flex key={item.key} vertical gap="small">
                {!single && <Typography.Text strong>{item.title}</Typography.Text>}
                {item.body}
                {item.action}
              </Flex>
            ))}
          </Flex>
        )
      }
    />
  );
}
