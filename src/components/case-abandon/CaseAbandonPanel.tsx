'use client';

import { useId, useState } from 'react';
import { App as AntApp, Card, Checkbox, Flex, Input, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import type { AbandonView } from '@/lib/case-abandon-view';
import { CASE_ABANDON_TEXT } from '@/lib/labels/case-abandon-labels';
import ConfirmButton from '../inspection/ConfirmButton';
import { postAbandon, type AbandonAgreement } from './case-abandon-api';
import styles from './case-abandon.module.css';

// 案件詳情的「放棄案件」區段（MIL-253）。顯示條件由 CaseDetail 判定（`abandonPanelView`）。
// - 草稿，或簽署中但沒有文件在簽（abandon）：說明加「放棄案件」按鈕，確認視窗寫明唯讀、不能復原、合約不刪除。
// - 還有文件在簽（withdraw_first）：只說明順序，沒有按鈕。
// - 契約已簽完（abandon_completed）：要勾選雙方已同意終止契約，並填原因。
// 成功後 router.refresh()，案件顯示已放棄。409 與其他錯誤顯示固定文字。真正的授權與狀態檢查在 POST /api/cases/[id]/abandon。

export interface CaseAbandonPanelProps {
  caseId: string;
  view: NonNullable<AbandonView>;
}

export interface AbandonSubmit {
  busy: boolean;
  /** 上一次放棄失敗的固定文字。沒有失敗是 null。 */
  failure: string | null;
  /** 回 false 代表失敗，確認視窗維持開啟並顯示 failure。 */
  onSubmit: (agreement?: AbandonAgreement) => Promise<boolean>;
}

export function useAbandon(caseId: string): AbandonSubmit {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const onSubmit = async (agreement?: AbandonAgreement): Promise<boolean> => {
    setBusy(true);
    setFailure(null);
    try {
      const result = await postAbandon(caseId, agreement);
      if (!result.ok) {
        setFailure(result.message);
        return false;
      }
      message.success(CASE_ABANDON_TEXT.abandoned);
      router.refresh();
      return true;
    } finally {
      setBusy(false);
    }
  };

  return { busy, failure, onSubmit };
}

export default function CaseAbandonPanel({ caseId, view }: CaseAbandonPanelProps) {
  const submit = useAbandon(caseId);
  return <CaseAbandonPanelBody view={view} submit={submit} />;
}

/** 區段的畫面。不碰網路，方便測試。 */
export function CaseAbandonPanelBody({ view, submit }: { view: NonNullable<AbandonView>; submit: AbandonSubmit }) {
  const [agreed, setAgreed] = useState(false);
  const [reason, setReason] = useState('');
  const reasonId = useId();
  if (view.mode === 'withdraw_first') {
    return (
      <Card size="small" title={CASE_ABANDON_TEXT.title}>
        <Lines lead={CASE_ABANDON_TEXT.signingLead} note={CASE_ABANDON_TEXT.signingOrder} />
      </Card>
    );
  }
  const completed = view.mode === 'abandon_completed';
  const button = (
    <div className={styles.action}>
      <ConfirmButton
        danger
        dangerTrigger
        label={CASE_ABANDON_TEXT.submit}
        title={CASE_ABANDON_TEXT.confirmTitle}
        body={CASE_ABANDON_TEXT.confirmBody}
        okText={CASE_ABANDON_TEXT.confirmOk}
        cancelText={CASE_ABANDON_TEXT.confirmCancel}
        loading={submit.busy}
        error={submit.failure}
        disabled={completed && (!agreed || reason.trim() === '')}
        onConfirm={() => submit.onSubmit(completed ? { reason: reason.trim(), contractEndedByAgreement: agreed } : undefined)}
      />
    </div>
  );
  return (
    <Card size="small" title={CASE_ABANDON_TEXT.title}>
      <Flex vertical gap="middle" className={styles.body}>
        {completed ? (
          <>
            {/* 法律效果要在動作之前看到，所以說明排在欄位前面 */}
            <Lines lead={CASE_ABANDON_TEXT.completedLead} note={CASE_ABANDON_TEXT.completedOrder} />
            <Checkbox checked={agreed} onChange={(e) => setAgreed(e.target.checked)}>
              {CASE_ABANDON_TEXT.agreed}
            </Checkbox>
            <div>
              <label htmlFor={reasonId}>{CASE_ABANDON_TEXT.reasonLabel}</label>
              <Input.TextArea id={reasonId} rows={2} maxLength={200} showCount value={reason} onChange={(e) => setReason(e.target.value)} />
              <Typography.Text type="secondary">{CASE_ABANDON_TEXT.reasonHint}</Typography.Text>
            </div>
            {button}
          </>
        ) : (
          <>
            {/* 說明在內容之後的註記（#260），原文不改 */}
            {button}
            <Lines lead={view.draft ? CASE_ABANDON_TEXT.draftLead : CASE_ABANDON_TEXT.signingIdleLead} note={CASE_ABANDON_TEXT.draftContracts} />
          </>
        )}
      </Flex>
    </Card>
  );
}

function Lines({ lead, note }: { lead: string; note: string }) {
  return (
    <ul className={styles.lines}>
      <li>
        <Typography.Text>{lead}</Typography.Text>
      </li>
      <li>
        <Typography.Text type="secondary">{note}</Typography.Text>
      </li>
    </ul>
  );
}
