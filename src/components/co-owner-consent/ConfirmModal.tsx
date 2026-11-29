'use client';

import type { ReactNode } from 'react';
import { Alert, Modal, Typography } from 'antd';

// 核對頁的確認視窗（MIL-227 畫面段甲）。通過、退回與記錄撤回同意都不能改判，送出前先確認。
// 送出失敗時視窗維持開啟，錯誤用固定的原因文字顯示在視窗內（不是欄位錯誤的失敗才走這裡）。
// 關閉視窗後焦點回到開啟它的按鈕（antd Modal 的預設行為）。送出中不能關閉，避免重複送出。

export interface ConfirmModalProps {
  open: boolean;
  title: string;
  /** 送出後會發生什麼事，一到兩句。 */
  body: ReactNode;
  okText: string;
  busy: boolean;
  error: string | null;
  onOk: () => void;
  onCancel: () => void;
}

export default function ConfirmModal({ open, title, body, okText, busy, error, onOk, onCancel }: ConfirmModalProps) {
  return (
    <Modal
      open={open}
      title={title}
      okText={okText}
      cancelText="返回修改"
      confirmLoading={busy}
      cancelButtonProps={{ disabled: busy }}
      closable={!busy}
      keyboard={!busy}
      mask={{ closable: false }}
      onOk={onOk}
      onCancel={onCancel}
      destroyOnHidden
    >
      <Typography.Paragraph>{body}</Typography.Paragraph>
      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}
