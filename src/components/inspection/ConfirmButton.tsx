'use client';

import { useState } from 'react';
import { Button, Modal, Typography } from 'antd';

// 按鈕加確認視窗（MIL-136 畫面段從 CaseMoveOutPanel 搬出，MIL-138 畫面段共用）。
// 確認後才執行，關閉視窗後焦點回到按鈕（antd Modal 的預設行為）。
// 行為沒有改。disabled 與 danger 是 MIL-138 加的選用屬性，onBeforeOpen 是 MIL-243 加的選用屬性，不傳時與原本相同。

export interface ConfirmButtonProps {
  label: string;
  title: string;
  body: string;
  okText: string;
  cancelText: string;
  loading: boolean;
  type?: 'primary';
  disabled?: boolean;
  /** 確認鈕用警示色，給撤回與作廢這類不能還原的動作。 */
  danger?: boolean;
  /** 開視窗前先呼叫。回 false 就不開視窗，給表單在開確認視窗前先檢查欄位。 */
  onBeforeOpen?: () => boolean;
  onConfirm: () => void | Promise<void>;
}

export default function ConfirmButton({ label, title, body, okText, cancelText, loading, type, disabled, danger, onBeforeOpen, onConfirm }: ConfirmButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type={type} onClick={() => {
          if (onBeforeOpen && !onBeforeOpen()) return;
          setOpen(true);
        }} loading={loading} disabled={disabled}>
        {label}
      </Button>
      <Modal
        open={open}
        title={title}
        okText={okText}
        okButtonProps={danger ? { danger: true } : undefined}
        cancelText={cancelText}
        confirmLoading={loading}
        onOk={() => void Promise.resolve(onConfirm()).then(() => setOpen(false))}
        onCancel={() => setOpen(false)}
        destroyOnHidden
      >
        <Typography.Paragraph>{body}</Typography.Paragraph>
      </Modal>
    </>
  );
}
