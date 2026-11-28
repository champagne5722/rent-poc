'use client';

import { Alert, Button, Checkbox, Modal, Typography } from 'antd';
import {
  OWNERSHIP_CHANGE_CHECKBOX_LABEL,
  canConfirmOutcome,
  describeOutcome,
  needsOwnershipChangeConfirm,
  type OutcomePreviewView,
} from '@/lib/ownership/outcome-display';
import styles from './OutcomeConfirm.module.css';

// 審核台判定前的確認步驟（MIL-225 畫面段 U1）。
// 營運者按下「送出判定」之後，先看預覽的結果與固定說明，確認後才送出判定。
// 所有權變更多一個必須勾選的核取方塊。項目已有未決的個案時只有關閉按鈕，不能確認。
// 這些文字只給平台營運者看，只顯示組織的數量，不顯示其他組織的名稱或 ID。
// 內容（OutcomeConfirmBody）與彈出視窗（OutcomeConfirmModal）分開：彈出視窗在伺服器端不輸出，內容的文字用靜態輸出測試。

export const OUTCOME_CONFIRM_ERROR_ID = 'outcome-confirm-error';
export const OUTCOME_CONFIRM_TITLE = '確認判定結果';
export const OUTCOME_CONFIRM_OK_TEXT = '確認送出判定';

interface BodyProps {
  preview: OutcomePreviewView;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** 預覽之後資料變了，重新預覽時顯示的一句話。 */
  notice?: string | null;
  /** 判定失敗的錯誤文字。 */
  error?: string | null;
}

export function OutcomeConfirmBody({ preview, checked, onCheckedChange, notice = null, error = null }: BodyProps) {
  const { title, lines } = describeOutcome(preview);
  return (
    <div className={styles.body}>
      {notice && <Alert type="warning" showIcon title={notice} />}
      <h3 className={styles.title}>{title}</h3>
      <ul className={styles.lines}>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {needsOwnershipChangeConfirm(preview.outcome) && (
        <Checkbox checked={checked} onChange={(e) => onCheckedChange(e.target.checked)}>
          {OWNERSHIP_CHANGE_CHECKBOX_LABEL}
        </Checkbox>
      )}
      {error && (
        <Typography.Paragraph type="danger" id={OUTCOME_CONFIRM_ERROR_ID} role="alert" className={styles.error}>
          {error}
        </Typography.Paragraph>
      )}
    </div>
  );
}

interface FooterProps {
  preview: OutcomePreviewView;
  checked: boolean;
  busy: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 按鈕列。所有權變更沒勾核取方塊時不能確認，項目已有未決的個案時只有關閉。 */
export function OutcomeConfirmFooter({ preview, checked, busy, error = null, onConfirm, onCancel }: FooterProps) {
  const canConfirm = canConfirmOutcome(preview.outcome);
  const unchecked = needsOwnershipChangeConfirm(preview.outcome) && !checked;
  return (
    <>
      <Button onClick={onCancel} disabled={busy}>
        {canConfirm ? '取消' : '關閉'}
      </Button>
      {canConfirm && (
        <Button type="primary" onClick={onConfirm} loading={busy} disabled={unchecked} aria-describedby={error ? OUTCOME_CONFIRM_ERROR_ID : undefined}>
          {OUTCOME_CONFIRM_OK_TEXT}
        </Button>
      )}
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

export default function OutcomeConfirmModal({ open, busy, onConfirm, onCancel, afterClose, ...body }: ModalProps) {
  return (
    <Modal
      title={OUTCOME_CONFIRM_TITLE}
      open={open}
      onCancel={onCancel}
      afterClose={afterClose}
      mask={{ closable: false }}
      focusable={{ trap: true, focusTriggerAfterClose: false }}
      destroyOnHidden
      footer={<OutcomeConfirmFooter preview={body.preview} checked={body.checked} busy={busy} error={body.error} onConfirm={onConfirm} onCancel={onCancel} />}
    >
      <OutcomeConfirmBody {...body} />
    </Modal>
  );
}
