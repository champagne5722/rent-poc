'use client';

// 「封存」按鈕（MIL-233）。物件列表與物件詳情頁共用，確認文字來自 archive-display.ts。
// 封存不是永久刪除：物件仍能用「顯示已封存」看到，所以按鈕不用 danger 樣式。
// 成功顯示訊息後呼叫 onArchived，由呼叫端決定重新載入或回到列表。失敗顯示伺服端訊息，留在原頁。

import { useState } from 'react';
import { App as AntApp, Button, Popconfirm } from 'antd';
import { ARCHIVE_BUTTON_TEXT, ARCHIVE_CONFIRM, PROPERTY_ARCHIVED_MESSAGE, requestArchive } from '@/lib/properties/archive-display';

export interface ArchivePropertyButtonProps {
  id: string;
  /** 物件或租賃單位的名稱，給螢幕閱讀器區分同一畫面上多個「封存」。 */
  name: string;
  /** 列表用文字連結，詳情頁頁首用預設按鈕。 */
  variant: 'link' | 'default';
  onArchived: () => void;
}

export default function ArchivePropertyButton({ id, name, variant, onArchived }: ArchivePropertyButtonProps) {
  const { message } = AntApp.useApp();
  const [busy, setBusy] = useState(false);

  const archive = async () => {
    setBusy(true);
    try {
      const outcome = await requestArchive(id);
      if (outcome.kind === 'archived') {
        message.success(PROPERTY_ARCHIVED_MESSAGE);
        onArchived();
      } else {
        message.error(outcome.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Popconfirm
      title={ARCHIVE_CONFIRM.title}
      description={ARCHIVE_CONFIRM.description}
      okText={ARCHIVE_CONFIRM.ok}
      cancelText={ARCHIVE_CONFIRM.cancel}
      onConfirm={() => void archive()}
    >
      {variant === 'link' ? (
        <Button type="link" size="small" loading={busy} aria-label={`${ARCHIVE_BUTTON_TEXT}${name}`}>
          {ARCHIVE_BUTTON_TEXT}
        </Button>
      ) : (
        <Button loading={busy}>{ARCHIVE_BUTTON_TEXT}</Button>
      )}
    </Popconfirm>
  );
}
