'use client';

// 內文的扁平化（#877）：Linear 的議題頁沒有卡片框與色塊，分組靠標題與間距。
// 詳情與建立頁的內容還有 antd 的 Card 與 Alert（頁面依 #845 重寫之前），在這裡一次拿掉外框、底色與內距，不逐頁改。
// 只用 antd 公開的設定：ConfigProvider 的 variant 與元件層 token，不選取 antd 的內部 class（ADR-0090）。

import { ConfigProvider } from 'antd';
import type { ReactNode } from 'react';

const CLEAR = 'transparent';

const FLAT_THEME = {
  components: {
    Card: { bodyPadding: 0, bodyPaddingSM: 12, headerPadding: 0, headerPaddingSM: 0, headerBg: CLEAR, boxShadowTertiary: 'none' },
    Alert: {
      defaultPadding: '0',
      withDescriptionPadding: '0',
      colorErrorBg: CLEAR,
      colorErrorBorder: CLEAR,
      colorWarningBg: CLEAR,
      colorWarningBorder: CLEAR,
      colorInfoBg: CLEAR,
      colorInfoBorder: CLEAR,
      colorSuccessBg: CLEAR,
      colorSuccessBorder: CLEAR,
    },
  },
};

/** 內容和區段標題對齊同一條左緣。 */
const FLAT_CARD = { variant: 'borderless', styles: { body: { paddingInline: 0 } } } as const;

export default function FlatSections({ children }: { children: ReactNode }) {
  return (
    <ConfigProvider theme={FLAT_THEME} card={FLAT_CARD}>
      {children}
    </ConfigProvider>
  );
}
