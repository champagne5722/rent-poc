'use client';

import { useId, useState } from 'react';
import { App as AntApp, Alert, Button, Flex, Modal, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import type { InspectionView } from '@/lib/inspection-records/types';
import { MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';
import { deemComplete } from './inspection-api';
import { deemState } from './move-out-view';
import styles from './inspection.module.css';

// 標記視為完成（MIL-136 畫面段）。條例第 12 條第 1 項：催告的所定期限屆至後，出租人自己標記。
// 按鈕是否可按以 demand.canDeemCompleted 為準，畫面不另判斷是否逾期。不能按時，原因寫在按鈕旁。
// 按下先開確認視窗，文字寫明平台不判斷期限是否相當、標記後不能撤銷。畫面沒有任何自動視為完成的說法。
// 成功後案件進入結算中，呼叫 router.refresh() 讓案件狀態更新。

export interface DeemCompleteButtonProps {
  caseId: string;
  view: InspectionView;
  onChanged: (view: InspectionView) => void;
}

export default function DeemCompleteButton({ caseId, view, onChanged }: DeemCompleteButtonProps) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const scope = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = deemState(view.demand);
  const reasonId = `${scope}-deem-reason`;

  const onConfirm = async () => {
    setBusy(true);
    try {
      const result = await deemComplete(caseId, view.record.id);
      setOpen(false);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setError(null);
      message.success(MOVE_OUT_TEXT.deemDone);
      onChanged(result.data.view);
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Flex vertical gap="small">
      {error && <Alert type="error" showIcon title={error} closable onClose={() => setError(null)} />}
      <div className={styles.deemRow}>
        <Button
          type="primary"
          disabled={!state.enabled}
          aria-describedby={state.reason ? reasonId : undefined}
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
        >
          {MOVE_OUT_TEXT.deemButton}
        </Button>
        {state.reason && (
          <Typography.Text id={reasonId} className={styles.deemReason}>
            {state.reason}
          </Typography.Text>
        )}
      </div>
      <Modal
        open={open}
        title={MOVE_OUT_TEXT.deemConfirmTitle}
        okText={MOVE_OUT_TEXT.deemConfirmOk}
        cancelText={MOVE_OUT_TEXT.deemConfirmCancel}
        confirmLoading={busy}
        onOk={() => void onConfirm()}
        onCancel={() => setOpen(false)}
        destroyOnHidden
      >
        <Typography.Paragraph>{MOVE_OUT_TEXT.deemConfirmBody}</Typography.Paragraph>
      </Modal>
    </Flex>
  );
}
