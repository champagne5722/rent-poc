'use client';

import { useState } from 'react';
import { App as AntApp, Alert, Card, Flex, Tag, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import { CASE_RELEASE_TEXT } from '@/lib/labels/mandate-end-labels';
import type { ReleaseView } from '@/lib/mandate-end-view';
import ConfirmButton from '../inspection/ConfirmButton';
import { postRelease } from './mandate-end-api';
import styles from './mandate-end.module.css';

// 案件詳情的「結束此案件」區段（MIL-246 畫面段）。只給委託已無效的代管租賃案件（生效中或退租中），顯示條件由 CaseDetail 判定（`releasePanelView`）。
// 委託已無效的旗標是 loadCaseDetail 在案件所在的組織脈絡內判定的結果。真正的條件在 POST /api/cases/[id]/release 再判定一次。
// - 屋主頁（owner）：說明加按鈕。
// - 包租案件的屋主頁（owner_master_lease，MIL-257）：租期屆滿而且沒有進行中的轉租時，說明加按鈕。否則只寫原因，沒有按鈕。
//   畫面不顯示轉租案件的編號、次承租人與數量。
// - 主辦組織頁（host）：顯示「委託已結束，待屋主處理」。只有管理員（有權限的人）另有按鈕，給屋主不上線時用。
// 成功後 router.refresh()，案件顯示已結案。409 與其他錯誤顯示固定文字。

export interface CaseReleasePanelProps {
  caseId: string;
  view: NonNullable<ReleaseView>;
}

export interface ReleaseSubmit {
  busy: boolean;
  /** 上一次結束失敗的固定文字。沒有失敗是 null。 */
  failure: string | null;
  onSubmit: () => Promise<boolean>;
  onDismissFailure: () => void;
}

export function useRelease(caseId: string): ReleaseSubmit {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const onSubmit = async (): Promise<boolean> => {
    setBusy(true);
    setFailure(null);
    try {
      const result = await postRelease(caseId);
      if (!result.ok) {
        setFailure(result.message);
        return false;
      }
      message.success(CASE_RELEASE_TEXT.released);
      router.refresh();
      return true;
    } finally {
      setBusy(false);
    }
  };

  return { busy, failure, onSubmit, onDismissFailure: () => setFailure(null) };
}

export default function CaseReleasePanel({ caseId, view }: CaseReleasePanelProps) {
  const submit = useRelease(caseId);
  return <CaseReleasePanelBody view={view} submit={submit} />;
}

/** 包租案件屋主頁的說明。能結束時是說明，不能結束時是原因。 */
function masterLeaseLine(blocked: 'term_not_ended' | 'sublease_in_progress' | null): string {
  if (blocked === 'term_not_ended') return CASE_RELEASE_TEXT.masterLeaseTermNotEnded;
  if (blocked === 'sublease_in_progress') return CASE_RELEASE_TEXT.masterLeaseSubleaseInProgress;
  return CASE_RELEASE_TEXT.masterLeaseReady;
}

/** 區段的畫面。不碰網路，方便測試。 */
export function CaseReleasePanelBody({ view, submit }: { view: NonNullable<ReleaseView>; submit: ReleaseSubmit }) {
  const isMasterLease = view.mode === 'owner_master_lease';
  const showButton = view.mode === 'owner' || (view.mode === 'owner_master_lease' ? view.blocked === null : view.canRelease);
  return (
    <Card
      size="small"
      title={CASE_RELEASE_TEXT.title}
      extra={view.mode === 'host' ? <Tag color="warning">{CASE_RELEASE_TEXT.hostBadge}</Tag> : undefined}
    >
      <Flex vertical gap="middle" className={styles.body}>
        {submit.failure && <Alert type="error" showIcon title={submit.failure} closable onClose={submit.onDismissFailure} />}
        {view.mode === 'owner_master_lease' ? (
          <Typography.Text>{masterLeaseLine(view.blocked)}</Typography.Text>
        ) : view.mode === 'owner' ? (
          <ul className={styles.lines}>
            <li>
              <Typography.Text>{CASE_RELEASE_TEXT.ownerLead}</Typography.Text>
            </li>
            <li>
              <Typography.Text>{CASE_RELEASE_TEXT.ownerContinue}</Typography.Text>
            </li>
            <li>
              <Typography.Text type="secondary">{CASE_RELEASE_TEXT.ownerOutside}</Typography.Text>
            </li>
          </ul>
        ) : (
          <ul className={styles.lines}>
            <li>
              <Typography.Text>{CASE_RELEASE_TEXT.hostLead}</Typography.Text>
            </li>
            <li>
              <Typography.Text type="secondary">{view.canRelease ? CASE_RELEASE_TEXT.hostAdmin : CASE_RELEASE_TEXT.hostStaff}</Typography.Text>
            </li>
            <li>
              <Typography.Text type="secondary">{CASE_RELEASE_TEXT.ownerOutside}</Typography.Text>
            </li>
          </ul>
        )}
        {showButton && (
          <div className={styles.action}>
            <ConfirmButton
              type="primary"
              danger
              label={CASE_RELEASE_TEXT.submit}
              title={CASE_RELEASE_TEXT.confirmTitle}
              body={isMasterLease ? CASE_RELEASE_TEXT.masterLeaseConfirmBody : CASE_RELEASE_TEXT.confirmBody}
              okText={CASE_RELEASE_TEXT.confirmOk}
              cancelText={CASE_RELEASE_TEXT.confirmCancel}
              loading={submit.busy}
              onConfirm={async () => {
                await submit.onSubmit();
              }}
            />
          </div>
        )}
      </Flex>
    </Card>
  );
}
