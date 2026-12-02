'use client';

import { useEffect, useRef, type ReactNode } from 'react';

// 讓一塊訊息在出現時被程式聚焦並捲進可視範圍（#275）。
// 用在動作的結果訊息可能出現在畫面外的頁面：頁面比一屏長，按鈕與訊息不在同一屏。
// 容器只負責能被程式聚焦（tabIndex -1），不加 role。要讓螢幕閱讀器播報，靠訊息本身（Alert 自帶 role="alert"）。
// trigger 有值而且改變時聚焦。傳 null 或 false 時不動作。

export interface FocusOnShowProps {
  trigger: unknown;
  children: ReactNode;
}

export default function FocusOnShow({ trigger, children }: FocusOnShowProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (trigger) ref.current?.focus();
  }, [trigger]);
  return (
    <div ref={ref} tabIndex={-1}>
      {children}
    </div>
  );
}
