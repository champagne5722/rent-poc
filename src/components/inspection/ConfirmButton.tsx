'use client';

import { useState, type ReactNode } from 'react';
import { Alert, Button, Modal, Typography } from 'antd';
import { dialogError, shouldCloseAfterConfirm, type ConfirmResult } from './confirm-outcome';

// 全站的確認視窗（MIL-136 畫面段從 CaseMoveOutPanel 搬出，MIL-138 畫面段共用，MIL-263 段三合一）。
// 視窗本體只有 ConfirmDialog 一份。ConfirmButton 是「按鈕加視窗」，視窗由它自己開關。
// 開關由表單或其他事件決定的畫面，直接用受控的 ConfirmDialog。
// 關閉視窗後焦點回到開啟它的按鈕（antd Modal 的預設行為）。

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  /** 送出後會發生什麼事，一到兩句。 */
  body: ReactNode;
  okText: string;
  cancelText: string;
  /** 送出中。確認鈕顯示載入狀態，不能重複送出。 */
  busy: boolean;
  /** 送出失敗的原因，顯示在視窗內。視窗維持開啟由呼叫端決定。 */
  error?: string | null;
  /** 確認鈕用警示色，給撤回與放棄這類不能還原的動作。 */
  danger?: boolean;
  /** 送出中不能關閉：取消鈕、關閉鈕、Esc 與點遮罩都失效，避免重複送出。預設不鎖。 */
  lockWhileBusy?: boolean;
  /** 點遮罩能不能關閉視窗。預設能。 */
  maskClosable?: boolean;
  onOk: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({ open, title, body, okText, cancelText, busy, error, danger, lockWhileBusy, maskClosable = true, onOk, onCancel }: ConfirmDialogProps) {
  const locked = lockWhileBusy === true && busy;
  return (
    <Modal
      open={open}
      title={title}
      okText={okText}
      okButtonProps={danger ? { danger: true } : undefined}
      cancelText={cancelText}
      cancelButtonProps={locked ? { disabled: true } : undefined}
      confirmLoading={busy}
      closable={!locked}
      keyboard={!locked}
      mask={{ closable: maskClosable && !locked }}
      onOk={onOk}
      onCancel={() => {
        if (!locked) onCancel();
      }}
      destroyOnHidden
    >
      <Typography.Paragraph>{body}</Typography.Paragraph>
      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}

export interface ConfirmButtonProps {
  label: string;
  title: string;
  body: string;
  okText: string;
  cancelText: string;
  loading: boolean;
  type?: 'primary';
  disabled?: boolean;
  /** 確認鈕用警示色，給撤回與放棄這類不能還原的動作。 */
  danger?: boolean;
  /** 觸發按鈕本身也用危險色（框線樣式，不加 primary）。給頁面上的危險動作：終止委託、放棄案件、結束此案件（#260）。 */
  dangerTrigger?: boolean;
  /** 開視窗前先呼叫。回 false 就不開視窗，給表單在開確認視窗前先檢查欄位。 */
  onBeforeOpen?: () => boolean;
  /** 送出失敗的原因（MIL-263 段三）。只在 onConfirm 回 false 之後，顯示在視窗內。 */
  error?: string | null;
  /** 回 false 代表失敗，視窗維持開啟。回 true、void 或不回值，視窗關閉，與 MIL-263 之前相同。 */
  onConfirm: () => ConfirmResult | Promise<ConfirmResult>;
}

export default function ConfirmButton({ label, title, body, okText, cancelText, loading, type, disabled, danger, dangerTrigger, onBeforeOpen, error, onConfirm }: ConfirmButtonProps) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);

  const close = () => {
    setOpen(false);
    setFailed(false);
  };

  const confirm = async () => {
    setFailed(false);
    const result = await Promise.resolve(onConfirm());
    if (shouldCloseAfterConfirm(result)) close();
    else setFailed(true);
  };

  return (
    <>
      <Button
        type={type}
        danger={dangerTrigger}
        onClick={() => {
          if (onBeforeOpen && !onBeforeOpen()) return;
          setOpen(true);
        }}
        loading={loading}
        disabled={disabled}
      >
        {label}
      </Button>
      <ConfirmDialog
        open={open}
        title={title}
        body={body}
        okText={okText}
        cancelText={cancelText}
        busy={loading}
        error={dialogError(failed, error)}
        danger={danger}
        onOk={() => void confirm()}
        onCancel={close}
      />
    </>
  );
}
