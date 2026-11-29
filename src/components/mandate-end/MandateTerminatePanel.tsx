'use client';

import { useId, useState } from 'react';
import { App as AntApp, Alert, Card, Flex, Input, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import { MANDATE_TERMINATE_TEXT } from '@/lib/labels/mandate-end-labels';
import { parseTerminateReason, TERMINATE_REASON_MAX_LENGTH, TERMINATE_REASON_PRIVACY_HINT } from '@/lib/mandate-terminate-rules';
import ConfirmButton from '../inspection/ConfirmButton';
import { postTerminate } from './mandate-end-api';
import styles from './mandate-end.module.css';

// 案件詳情的「終止委託」區段（MIL-245 畫面段）。只給生效中的委託管理案件，顯示條件由 CaseDetail 判定（`showTerminatePanel`）。
// 受託的業者（主辦組織的管理員）與屋主（委託人，唯讀的屋主頁）都有這一區。真正的授權在 POST /api/cases/[id]/terminate。
// 表單只有終止原因。欄位規則與隱私提示來自 mandate-terminate-rules.ts，與伺服器是同一份。
// 欄位錯誤在離開欄位或按下按鈕後才顯示。通過檢查後才開確認視窗。成功後 router.refresh()，案件顯示已終止。
// 失敗時顯示固定文字，輸入的原因不清空。原因不寫進網址、console 或畫面以外的地方。

export interface MandateTerminatePanelProps {
  caseId: string;
}

export interface TerminateSubmit {
  busy: boolean;
  /** 上一次終止失敗的固定文字。沒有失敗是 null。 */
  failure: string | null;
  /** 回 true 代表已終止。 */
  onSubmit: (reason: string) => Promise<boolean>;
  onDismissFailure: () => void;
}

/** 終止的狀態與動作。 */
export function useTerminate(caseId: string): TerminateSubmit {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const onSubmit = async (reason: string): Promise<boolean> => {
    setBusy(true);
    setFailure(null);
    try {
      const result = await postTerminate(caseId, reason);
      if (!result.ok) {
        setFailure(result.message);
        return false;
      }
      message.success(MANDATE_TERMINATE_TEXT.terminated);
      router.refresh();
      return true;
    } finally {
      setBusy(false);
    }
  };

  return { busy, failure, onSubmit, onDismissFailure: () => setFailure(null) };
}

export default function MandateTerminatePanel({ caseId }: MandateTerminatePanelProps) {
  const submit = useTerminate(caseId);
  return <MandateTerminatePanelBody submit={submit} />;
}

/** 區段的畫面。不碰網路，方便測試。 */
export function MandateTerminatePanelBody({ submit }: { submit: TerminateSubmit }) {
  const scope = useId();
  const fieldId = `${scope}-reason`;
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const parsed = parseTerminateReason({ reason });
  const error = (submitted || touched) && !parsed.ok ? parsed.message : undefined;
  const length = [...reason.trim()].length;

  // 按下「終止委託」：先檢查欄位，有錯就把焦點移到欄位，不開確認視窗
  const beforeOpen = (): boolean => {
    setSubmitted(true);
    if (parsed.ok) return true;
    window.setTimeout(() => document.getElementById(fieldId)?.focus(), 0);
    return false;
  };

  const confirm = async () => {
    if (!parsed.ok) return;
    // 失敗時不清空輸入。成功後案件已終止，這一區會被頁面重新載入取代
    await submit.onSubmit(parsed.reason);
  };

  const describedBy = [error ? `${fieldId}-error` : null, `${fieldId}-hint`].filter(Boolean).join(' ');

  return (
    <Card size="small" title={MANDATE_TERMINATE_TEXT.title}>
      <form className={styles.form} noValidate onSubmit={(e) => e.preventDefault()} aria-label={MANDATE_TERMINATE_TEXT.title}>
        <Flex vertical gap="middle" className={styles.body}>
          <Typography.Text type="secondary">{MANDATE_TERMINATE_TEXT.intro}</Typography.Text>
          {submit.failure && <Alert type="error" showIcon title={submit.failure} closable onClose={submit.onDismissFailure} />}
          <div className={styles.field}>
            <label htmlFor={fieldId} className={styles.fieldLabel}>
              {MANDATE_TERMINATE_TEXT.reasonLabel}
            </label>
            <Input.TextArea
              id={fieldId}
              name="reason"
              rows={3}
              autoComplete="off"
              value={reason}
              status={error ? 'error' : undefined}
              aria-invalid={error ? true : undefined}
              aria-describedby={describedBy}
              onChange={(e) => setReason(e.target.value)}
              onBlur={() => setTouched(true)}
            />
            <span id={`${fieldId}-hint`} className={`${styles.fieldHint} type-caption`}>
              {TERMINATE_REASON_PRIVACY_HINT}
            </span>
            <span className={`${styles.counter} type-caption`}>{MANDATE_TERMINATE_TEXT.reasonCounter(length, TERMINATE_REASON_MAX_LENGTH)}</span>
            {error && (
              <span id={`${fieldId}-error`} className={`${styles.fieldError} type-caption`}>
                {error}
              </span>
            )}
          </div>
          <div className={styles.action}>
            <ConfirmButton
              danger
              label={MANDATE_TERMINATE_TEXT.submit}
              title={MANDATE_TERMINATE_TEXT.confirmTitle}
              body={MANDATE_TERMINATE_TEXT.confirmBody}
              okText={MANDATE_TERMINATE_TEXT.confirmOk}
              cancelText={MANDATE_TERMINATE_TEXT.confirmCancel}
              loading={submit.busy}
              onBeforeOpen={beforeOpen}
              onConfirm={confirm}
            />
          </div>
        </Flex>
      </form>
    </Card>
  );
}
