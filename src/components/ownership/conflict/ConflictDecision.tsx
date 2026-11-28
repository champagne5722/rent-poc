'use client';

import { useRef, useState, type RefObject } from 'react';
import { Alert, App as AntApp, Button, Input, Radio } from 'antd';
import { useRouter } from 'next/navigation';
import {
  blockExplanation,
  decidedReport,
  fetchConflictPreview,
  previewBlockText,
  sendConflictDecision,
  type ConflictDecisionFailure,
} from '@/lib/ownership/conflict-api';
import {
  CONFLICT_REASON_MAX,
  canSubmitDecision,
  decisionRequestBody,
  firstErrorField,
  initialConflictDecisionForm,
  needsSecondConfirm,
  selectDecision,
  validateConflictForm,
  type ConflictDecisionErrors,
  type ConflictDecisionFormState,
  type ConflictPreviewState,
} from '@/lib/ownership/conflict-form';
import { CONFLICT_BASES, CONFLICT_DECISIONS, type ConflictDecisionField } from '@/lib/ownership/conflict-forms';
import { CONFLICT_BASIS_LABELS, CONFLICT_DECISION_HINTS, CONFLICT_DECISION_LABELS } from '@/lib/ownership/conflict-view';
import { CONFLICT_ALREADY_DECIDED_MESSAGE } from '@/lib/ownership/messages';
import { OUTCOME_CHANGED_MESSAGE, lapsingLine } from '@/lib/ownership/outcome-display';
import type { OwnershipConflictBasis, OwnershipConflictDecision, OwnershipConflictDecisionPreview } from '@/lib/types';
import ConflictConfirmModal from './ConflictConfirm';
import ConflictField, { describedBy, focusField } from './ConflictField';
import styles from './Conflict.module.css';

// 營運者的三種決定（MIL-225 畫面段二）：後來的成立、後來的不成立、加入為共有人。
// 流程：選一種決定，畫面立刻打 conflict-preview。預覽回不能做時，顯示錯誤碼對應的說明，送出按鈕停用。
//   按下送出時先檢查欄位，再重新打一次預覽（數字可能已變）。後來的成立多一道確認視窗，其他決定直接送出。
//   決定回 409 時顯示對應的說明，表單不清空。成功後顯示結果，router.refresh() 讓項目回到已處理的狀態。
// 規則在 lib/ownership/conflict-form.ts 與 conflict-api.ts，有單元測試。這裡只管畫面與焦點。

const fetcher: typeof fetch = (input, init) => fetch(input, init);

export const DECISION_FIELD_IDS: Record<ConflictDecisionField, string> = {
  decision: 'conflict-decision',
  basis: 'conflict-basis',
  reason: 'conflict-reason',
};
export const DECISION_BLOCK_ID = 'conflict-block';
export const DECISION_FAILURE_ID = 'conflict-failure';
export const DECISION_SUBMIT_TEXT = '送出決定';
export const PREVIEW_LOADING_TEXT = '正在檢查這個決定能不能做。';

const DECISION_OPTIONS = CONFLICT_DECISIONS.map((value) => ({
  value,
  label: (
    <span>
      {CONFLICT_DECISION_LABELS[value]}
      <span className={`${styles.optionHint} type-caption`}>{CONFLICT_DECISION_HINTS[value]}</span>
    </span>
  ),
}));
const BASIS_OPTIONS = CONFLICT_BASES.map((value) => ({ value, label: CONFLICT_BASIS_LABELS[value] }));

/** 預覽區有沒有要顯示的提醒（失敗、不能做、後來的成立的數字）。沒有時送出按鈕不引用它的 id。 */
export function hasPreviewAlert(form: ConflictDecisionFormState, preview: ConflictPreviewState): boolean {
  if (form.decision === null) return false;
  if (preview.kind === 'error') return true;
  if (preview.kind !== 'ok' || preview.preview.decision !== form.decision) return false;
  return previewBlockText(preview.preview) !== null || needsSecondConfirm(preview.preview);
}

/** 預覽區的內容：載入中、失敗、不能做、後來的成立要看的數字。能做而且不需要數字時沒有內容。 */
export function PreviewNotice({ form, preview }: { form: ConflictDecisionFormState; preview: ConflictPreviewState }) {
  if (form.decision === null) return null;
  if (preview.kind === 'loading') return <p className={`${styles.hint} type-caption`}>{PREVIEW_LOADING_TEXT}</p>;
  if (preview.kind === 'error') return <Alert id={DECISION_BLOCK_ID} type="error" showIcon role="alert" title={preview.message} />;
  if (preview.kind !== 'ok' || preview.preview.decision !== form.decision) return null;
  const blocked = previewBlockText(preview.preview);
  if (blocked) return <Alert id={DECISION_BLOCK_ID} type="warning" showIcon role="alert" title={blocked} />;
  if (needsSecondConfirm(preview.preview)) {
    return (
      <Alert
        id={DECISION_BLOCK_ID}
        type="info"
        showIcon
        title={lapsingLine({ lapsingOrgCount: preview.preview.lapsingOrgCount, activeCaseCount: preview.preview.activeCaseCount })}
        description="送出時還要再確認一次。"
      />
    );
  }
  return null;
}

interface FieldsProps {
  form: ConflictDecisionFormState;
  errors: ConflictDecisionErrors;
  preview: ConflictPreviewState;
  /** 決定送出後的失敗說明（409 的說明、網路錯誤等）。 */
  failure: string | null;
  busy: boolean;
  canSubmit: boolean;
  submitRef?: RefObject<HTMLButtonElement | null>;
  onDecision: (decision: OwnershipConflictDecision) => void;
  onBasis: (basis: OwnershipConflictBasis) => void;
  onReason: (reason: string) => void;
  onSubmit: () => void;
}

/** 決定表單的畫面。狀態由 ConflictDecision 管，這裡只負責欄位、label 與錯誤的關聯。 */
export function DecisionFields({ form, errors, preview, failure, busy, canSubmit, submitRef, onDecision, onBasis, onReason, onSubmit }: FieldsProps) {
  const ids = DECISION_FIELD_IDS;
  const blockShown = hasPreviewAlert(form, preview);
  const describedIds = [failure ? DECISION_FAILURE_ID : null, blockShown ? DECISION_BLOCK_ID : null].filter((x): x is string => x !== null).join(' ');
  return (
    <div className={styles.form}>
      <ConflictField id={ids.decision} label="你的決定" group error={errors.decision}>
        <Radio.Group
          name="conflict-decision"
          className={styles.options}
          orientation="vertical"
          options={DECISION_OPTIONS}
          value={form.decision}
          disabled={busy}
          onChange={(e) => onDecision(e.target.value)}
        />
      </ConflictField>
      <PreviewNotice form={form} preview={preview} />
      {form.decision === 'later_rejected' && (
        <ConflictField id={ids.basis} label="不符的項目" group error={errors.basis}>
          <Radio.Group name="conflict-basis" options={BASIS_OPTIONS} value={form.basis} disabled={busy} onChange={(e) => onBasis(e.target.value)} />
        </ConflictField>
      )}
      <ConflictField id={ids.reason} label="決定的理由" error={errors.reason} hint="理由記在判定紀錄，申請人與先前的一方看不到。" className={styles.medium}>
        <Input.TextArea
          id={ids.reason}
          name="conflict-reason"
          rows={3}
          maxLength={CONFLICT_REASON_MAX}
          showCount
          value={form.reason}
          disabled={busy}
          status={errors.reason ? 'error' : undefined}
          aria-invalid={errors.reason ? true : undefined}
          aria-describedby={describedBy(ids.reason, { error: errors.reason, hint: '理由記在判定紀錄，申請人與先前的一方看不到。' })}
          onChange={(e) => onReason(e.target.value)}
        />
      </ConflictField>
      {failure && <Alert id={DECISION_FAILURE_ID} type="error" showIcon role="alert" title={failure} />}
      <div>
        <Button ref={submitRef} type="primary" loading={busy} disabled={!canSubmit} onClick={onSubmit} aria-describedby={describedIds || undefined}>
          {DECISION_SUBMIT_TEXT}
        </Button>
      </div>
    </div>
  );
}

interface ConfirmState {
  preview: OwnershipConflictDecisionPreview;
  checked: boolean;
  notice: string | null;
  error: string | null;
}

export default function ConflictDecision({ itemId }: { itemId: string }) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [form, setForm] = useState<ConflictDecisionFormState>(initialConflictDecisionForm);
  const [preview, setPreview] = useState<ConflictPreviewState>({ kind: 'idle' });
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<ConflictDecisionErrors>({});
  // 決定回 409 的錯誤碼之後，同一種決定不能再送出，直到營運者換決定
  const [serverBlocked, setServerBlocked] = useState<OwnershipConflictDecision | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const submitRef = useRef<HTMLButtonElement>(null);
  const previewToken = useRef(0);
  // 確認視窗關閉動畫結束後要做的事：預設把焦點還給「送出決定」按鈕，有欄位錯誤時移到那個欄位
  const afterCloseFocus = useRef<(() => void) | null>(null);

  const shownErrors: ConflictDecisionErrors = { ...(submitted ? validateConflictForm(form) : {}), ...serverErrors };
  const canSubmit = canSubmitDecision(form, preview, busy) && serverBlocked !== form.decision;

  const closeConfirm = (focusAfter?: () => void) => {
    afterCloseFocus.current = focusAfter ?? null;
    setConfirmOpen(false);
  };

  const runPreview = async (decision: OwnershipConflictDecision) => {
    const token = ++previewToken.current;
    setPreview({ kind: 'loading', decision });
    const result = await fetchConflictPreview(fetcher, itemId, decision);
    if (token !== previewToken.current) return;
    if (result.kind === 'failure') {
      setPreview({ kind: 'error', message: result.message });
      return;
    }
    setPreview({ kind: 'ok', preview: result.preview });
    if (result.preview.status === 'decided') router.refresh();
  };

  const choose = (decision: OwnershipConflictDecision) => {
    setForm((f) => selectDecision(f, decision));
    setFailure(null);
    setServerErrors({});
    setServerBlocked(null);
    void runPreview(decision);
  };

  const showFailure = (f: ConflictDecisionFailure, inModal: boolean) => {
    switch (f.kind) {
      case 'blocked':
        if (f.code === 'ownership_change_unconfirmed') {
          // 預覽之後情況變了：重新預覽，留在確認視窗，核取方塊重新勾
          void (async () => {
            const again = await fetchConflictPreview(fetcher, itemId, 'later_prevails');
            if (again.kind === 'ok') {
              setPreview({ kind: 'ok', preview: again.preview });
              setConfirm({ preview: again.preview, checked: false, notice: OUTCOME_CHANGED_MESSAGE, error: null });
            } else if (inModal) setConfirm((c) => (c ? { ...c, error: again.message } : c));
          })();
          return;
        }
        if (inModal) closeConfirm();
        setServerBlocked(form.decision);
        setFailure(blockExplanation(f.code));
        return;
      case 'resolved':
        if (inModal) closeConfirm();
        message.error(f.message);
        router.refresh();
        return;
      case 'field':
        if (inModal) closeConfirm(() => focusField(DECISION_FIELD_IDS[f.field]));
        else setTimeout(() => focusField(DECISION_FIELD_IDS[f.field]), 0);
        setServerErrors({ [f.field]: f.message });
        return;
      case 'other':
        if (inModal) setConfirm((c) => (c ? { ...c, error: f.message } : c));
        else setFailure(f.message);
    }
  };

  const send = async (confirmed: boolean, inModal: boolean) => {
    setBusy(true);
    const result = await sendConflictDecision(fetcher, itemId, decisionRequestBody(form, confirmed));
    setBusy(false);
    if (result.kind === 'failure') {
      showFailure(result.failure, inModal);
      return;
    }
    if (inModal) closeConfirm();
    message.success(decidedReport(result));
    router.refresh();
  };

  // 按下「送出決定」：先檢查欄位（有錯就把焦點移到第一個錯誤欄位），再重新預覽。後來的成立開確認視窗，其他決定直接送出
  const attempt = async () => {
    setSubmitted(true);
    const first = firstErrorField(validateConflictForm(form));
    if (first) {
      focusField(DECISION_FIELD_IDS[first]);
      return;
    }
    const decision = form.decision;
    if (decision === null) return;
    setFailure(null);
    setBusy(true);
    const fresh = await fetchConflictPreview(fetcher, itemId, decision);
    setBusy(false);
    if (fresh.kind === 'failure') {
      setFailure(fresh.message);
      setTimeout(() => submitRef.current?.focus(), 0);
      return;
    }
    setPreview({ kind: 'ok', preview: fresh.preview });
    if (fresh.preview.status === 'decided') {
      message.error(previewBlockText(fresh.preview) ?? CONFLICT_ALREADY_DECIDED_MESSAGE);
      router.refresh();
      return;
    }
    if (previewBlockText(fresh.preview)) return;
    if (needsSecondConfirm(fresh.preview)) {
      setConfirm({ preview: fresh.preview, checked: false, notice: null, error: null });
      setConfirmOpen(true);
      return;
    }
    await send(false, false);
  };

  const confirmNow = async () => {
    if (!confirm || !confirm.checked) return;
    setConfirm({ ...confirm, error: null });
    await send(true, true);
  };

  return (
    <>
      <DecisionFields
        form={form}
        errors={shownErrors}
        preview={preview}
        failure={failure}
        busy={busy && !confirmOpen}
        canSubmit={canSubmit}
        submitRef={submitRef}
        onDecision={choose}
        onBasis={(basis) => {
          setServerErrors({});
          setForm((f) => ({ ...f, basis }));
        }}
        onReason={(reason) => {
          setServerErrors({});
          setForm((f) => ({ ...f, reason }));
        }}
        onSubmit={() => void attempt()}
      />
      {confirm && (
        <ConflictConfirmModal
          open={confirmOpen}
          busy={busy}
          counts={{ lapsingOrgCount: confirm.preview.lapsingOrgCount, activeCaseCount: confirm.preview.activeCaseCount }}
          checked={confirm.checked}
          onCheckedChange={(checked) => setConfirm((c) => (c ? { ...c, checked } : c))}
          notice={confirm.notice}
          error={confirm.error}
          onConfirm={() => void confirmNow()}
          onCancel={() => !busy && closeConfirm()}
          afterClose={() => {
            const focusAfter = afterCloseFocus.current ?? (() => submitRef.current?.focus());
            afterCloseFocus.current = null;
            focusAfter();
          }}
        />
      )}
    </>
  );
}
