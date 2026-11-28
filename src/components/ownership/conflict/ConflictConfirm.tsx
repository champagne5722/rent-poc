'use client';

import { Alert, Button, Checkbox, Modal, Typography } from 'antd';
import { lapsingLine } from '@/lib/ownership/outcome-display';
import styles from './Conflict.module.css';

// 後來的成立的第二道確認（MIL-225 畫面段二）。沿用 U1 確認視窗（OutcomeConfirm）的做法與焦點規則：
// 不因點背景關閉，焦點限制在視窗內，Esc 與取消鈕關閉，關閉動畫結束後由呼叫端把焦點還給觸發的按鈕。
// 文字只給平台營運者看，只顯示組織的數量，不顯示其他組織的名稱或 ID。
// 內容（ConflictConfirmBody）與彈出視窗（ConflictConfirmModal）分開：彈出視窗在伺服器端不輸出，內容的文字用靜態輸出測試。

export const CONFLICT_CONFIRM_ERROR_ID = 'conflict-confirm-error';
export const CONFLICT_CONFIRM_TITLE = '確認後來的成立';
export const CONFLICT_CONFIRM_OK_TEXT = '確認送出決定';
export const CONFLICT_CONFIRM_CHECKBOX_LABEL = '我已看過上列數字，並了解上列組織會失效';

export interface ConflictConfirmCounts {
  lapsingOrgCount: number;
  activeCaseCount: number;
}

interface BodyProps {
  counts: ConflictConfirmCounts;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** 預覽之後情況變了，重新預覽時顯示的一句話。 */
  notice?: string | null;
  /** 決定失敗的錯誤文字。 */
  error?: string | null;
}

/** 確認視窗的說明，一句一行。 */
export function confirmLines(counts: ConflictConfirmCounts): string[] {
  return [lapsingLine(counts), '失效的組織會收到通知。', '這些組織既有的案件與合約不會自動取消。'];
}

export function ConflictConfirmBody({ counts, checked, onCheckedChange, notice = null, error = null }: BodyProps) {
  return (
    <div className={styles.body}>
      {notice && <Alert type="warning" showIcon title={notice} />}
      <ul className={styles.lines}>
        {confirmLines(counts).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <Checkbox checked={checked} onChange={(e) => onCheckedChange(e.target.checked)}>
        {CONFLICT_CONFIRM_CHECKBOX_LABEL}
      </Checkbox>
      {error && (
        <Typography.Paragraph type="danger" id={CONFLICT_CONFIRM_ERROR_ID} role="alert" className={styles.reasonText}>
          {error}
        </Typography.Paragraph>
      )}
    </div>
  );
}

interface FooterProps {
  checked: boolean;
  busy: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 按鈕列。沒勾核取方塊時不能確認。 */
export function ConflictConfirmFooter({ checked, busy, error = null, onConfirm, onCancel }: FooterProps) {
  return (
    <>
      <Button onClick={onCancel} disabled={busy}>
        取消
      </Button>
      <Button type="primary" onClick={onConfirm} loading={busy} disabled={!checked} aria-describedby={error ? CONFLICT_CONFIRM_ERROR_ID : undefined}>
        {CONFLICT_CONFIRM_OK_TEXT}
      </Button>
    </>
  );
}

interface ModalProps extends BodyProps {
  open: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** 視窗關閉動畫結束後呼叫。呼叫端在這裡把焦點還給按鈕或移到錯誤欄位。 */
  afterClose: () => void;
}

export default function ConflictConfirmModal({ open, busy, onConfirm, onCancel, afterClose, ...body }: ModalProps) {
  return (
    <Modal
      title={CONFLICT_CONFIRM_TITLE}
      open={open}
      onCancel={onCancel}
      afterClose={afterClose}
      mask={{ closable: false }}
      focusable={{ trap: true, focusTriggerAfterClose: false }}
      destroyOnHidden
      footer={<ConflictConfirmFooter checked={body.checked} busy={busy} error={body.error} onConfirm={onConfirm} onCancel={onCancel} />}
    >
      <ConflictConfirmBody {...body} />
    </Modal>
  );
}
