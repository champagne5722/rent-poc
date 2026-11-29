'use client';

// 平台帶入的欄位，唯讀顯示並標明「由平台帶入」（MIL-212 畫面段甲，決定 2）。
// 這些值由伺服器端依登錄資料與已核對的所有權部寫入，使用者的輸入一律丟掉，所以畫面不給輸入框。

import type { ReactNode } from 'react';
import { Descriptions, Flex, Tag, Typography } from 'antd';
import { PLATFORM_FILLED_HINT, PLATFORM_FILLED_TAG, PLATFORM_NOT_FILLED } from '@/lib/labels/management-wizard-labels';

export interface PlatformItem {
  key: string;
  label: string;
  /** 沒有值（平台還沒帶入）時顯示「尚未帶入」。 */
  value: ReactNode | null | undefined;
}

const hasValue = (value: PlatformItem['value']): boolean => value !== null && value !== undefined && value !== '';

export default function PlatformFields({ items }: { items: readonly PlatformItem[] }) {
  return (
    <Flex vertical gap="small">
      <Flex align="center" gap="small" wrap>
        <Tag>{PLATFORM_FILLED_TAG}</Tag>
        <Typography.Text type="secondary" className="type-caption">
          {PLATFORM_FILLED_HINT}
        </Typography.Text>
      </Flex>
      <Descriptions
        column={{ xs: 1, md: 2 }}
        size="small"
        items={items.map((item) => ({
          key: item.key,
          label: item.label,
          children: hasValue(item.value) ? item.value : <Typography.Text type="secondary">{PLATFORM_NOT_FILLED}</Typography.Text>,
        }))}
      />
    </Flex>
  );
}
