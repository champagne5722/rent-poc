'use client';

import { useState } from 'react';
import { App as AntApp, Alert, Card, Flex, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import type { AbandonView } from '@/lib/case-abandon-view';
import { CASE_ABANDON_TEXT } from '@/lib/labels/case-abandon-labels';
import ConfirmButton from '../inspection/ConfirmButton';
import { postAbandon } from './case-abandon-api';
import styles from './case-abandon.module.css';

// 案件詳情的「放棄案件」區段（MIL-253）。顯示條件由 CaseDetail 判定（`abandonPanelView`）。
// - 草稿（abandon）：說明加「放棄案件」按鈕，確認視窗寫明唯讀、不能復原、合約不刪除。
// - 簽署中（withdraw_first）：只說明順序，沒有按鈕。先撤回送簽，案件回到草稿後才能放棄。
// 成功後 router.refresh()，案件顯示已放棄。409 與其他錯誤顯示固定文字。真正的授權與狀態檢查在 POST /api/cases/[id]/abandon。

export interface CaseAbandonPanelProps {
  caseId: string;
  view: NonNullable<AbandonView>;
}

export interface AbandonSubmit {
  busy: boolean;
  /** 上一次放棄失敗的固定文字。沒有失敗是 null。 */
  failure: string | null;
  onSubmit: () => Promise<boolean>;
  onDismissFailure: () => void;
}

export function useAbandon(caseId: string): AbandonSubmit {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const onSubmit = async (): Promise<boolean> => {
    setBusy(true);
    setFailure(null);
    try {
      const result = await postAbandon(caseId);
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

  return { busy, failure, onSubmit, onDismissFailure: () => setFailure(null) };
}

export default function CaseAbandonPanel({ caseId, view }: CaseAbandonPanelProps) {
  const submit = useAbandon(caseId);
  return <CaseAbandonPanelBody view={view} submit={submit} />;
}

/** 區段的畫面。不碰網路，方便測試。 */
export function CaseAbandonPanelBody({ view, submit }: { view: NonNullable<AbandonView>; submit: AbandonSubmit }) {
  return (
    <Card size="small" title={CASE_ABANDON_TEXT.title}>
      <Flex vertical gap="middle" className={styles.body}>
        {submit.failure && <Alert type="error" showIcon title={submit.failure} closable onClose={submit.onDismissFailure} />}
        {view.mode === 'abandon' ? (
          <>
            <ul className={styles.lines}>
              <li>
                <Typography.Text>{CASE_ABANDON_TEXT.draftLead}</Typography.Text>
              </li>
              <li>
                <Typography.Text type="secondary">{CASE_ABANDON_TEXT.draftContracts}</Typography.Text>
              </li>
            </ul>
            <div className={styles.action}>
              <ConfirmButton
                type="primary"
                danger
                label={CASE_ABANDON_TEXT.submit}
                title={CASE_ABANDON_TEXT.confirmTitle}
                body={CASE_ABANDON_TEXT.confirmBody}
                okText={CASE_ABANDON_TEXT.confirmOk}
                cancelText={CASE_ABANDON_TEXT.confirmCancel}
                loading={submit.busy}
                onConfirm={async () => {
                  await submit.onSubmit();
                }}
              />
            </div>
          </>
        ) : (
          <ul className={styles.lines}>
            <li>
              <Typography.Text>{CASE_ABANDON_TEXT.signingLead}</Typography.Text>
            </li>
            <li>
              <Typography.Text type="secondary">{CASE_ABANDON_TEXT.signingOrder}</Typography.Text>
            </li>
          </ul>
        )}
      </Flex>
    </Card>
  );
}
