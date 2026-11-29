'use client';

import { useState } from 'react';
import { App as AntApp, Alert, Button, Flex, Modal, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import EmptyState from '@/components/page/EmptyState';
import type { InspectionView } from '@/lib/inspection-records/types';
import { MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';
import { InspectionPanelBody, useInspectionPanel, type CaseInspectionPanelProps, type PanelLoad } from './CaseInspectionPanel';
import { cancelMoveOut, startMoveOut } from './inspection-api';
import { isCancelBlocked } from './move-out-view';
import styles from './inspection.module.css';

// 案件詳情的「退租點交」區段（MIL-136 畫面段）。與「入住點交」分開，包含：
// 發起退租、取消退租、退租點交（草稿、送出、唯讀、補充紀錄）、與入住點交的逐列對照、催告、標記視為完成、等待點交證明。
// 案件狀態由 server component 傳入。發起或取消退租成功後呼叫 router.refresh()，案件狀態與下一步會更新。
// 委託管理案件沒有退租，CaseDetail 不顯示這一區。

export type CaseMoveOutPanelProps = Omit<CaseInspectionPanelProps, 'kind'>;

export interface MoveOutLifecycle {
  busy: 'start' | 'cancel' | null;
  failure: string | null;
  onStart: () => void | Promise<void>;
  onCancel: () => void | Promise<void>;
  onDismissFailure: () => void;
}

export default function CaseMoveOutPanel(props: CaseMoveOutPanelProps) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const { load, creating, createFailure, onCreate, onChanged, reload } = useInspectionPanel(props.caseId, 'move_out');
  const [busy, setBusy] = useState<'start' | 'cancel' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const run = async (action: 'start' | 'cancel') => {
    setBusy(action);
    setFailure(null);
    try {
      const result = await (action === 'start' ? startMoveOut(props.caseId) : cancelMoveOut(props.caseId));
      if (!result.ok) {
        setFailure(result.message);
        return;
      }
      message.success(action === 'start' ? MOVE_OUT_TEXT.startDone : MOVE_OUT_TEXT.cancelDone);
      await reload();
      router.refresh();
    } finally {
      setBusy(null);
    }
  };

  return (
    <MoveOutPanelBody
      {...props}
      load={load}
      creating={creating}
      createFailure={createFailure}
      onCreate={onCreate}
      onChanged={onChanged}
      onReload={reload}
      lifecycle={{ busy, failure, onStart: () => run('start'), onCancel: () => run('cancel'), onDismissFailure: () => setFailure(null) }}
    />
  );
}

export interface MoveOutPanelBodyProps extends CaseMoveOutPanelProps {
  load: PanelLoad;
  creating: boolean;
  createFailure: { code: string | null; message: string } | null;
  onCreate: () => void | Promise<void>;
  onChanged: (view: InspectionView | null) => void;
  onReload: () => Promise<void>;
  lifecycle: MoveOutLifecycle;
  /** 測試用：指定台北時間的今天。 */
  today?: string;
}

/** 區段的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function MoveOutPanelBody({ lifecycle, ...props }: MoveOutPanelBodyProps) {
  const { caseState, load } = props;
  if (load.status !== 'ready') return <InspectionPanelBody {...props} kind="move_out" />;

  const canWrite = props.canWrite && load.canWrite !== false;
  const moveOut = load.views.find((v) => v.record.kind === 'move_out');

  // 案件在生效中：入口是「發起退租」。先前取消退租時留下的草稿，重新發起後沿用
  if (caseState === 'active') {
    return (
      <Flex vertical gap="middle" className={styles.panel}>
        {lifecycle.failure && <Alert type="error" showIcon title={lifecycle.failure} closable onClose={lifecycle.onDismissFailure} />}
        <EmptyState
          description={
            <Flex vertical gap="var(--space-xxs)" align="center">
              <strong>{MOVE_OUT_TEXT.startTitle}</strong>
              <span>{canWrite ? `${MOVE_OUT_TEXT.startDetail}${moveOut ? MOVE_OUT_TEXT.startDraftKept : ''}` : MOVE_OUT_TEXT.startReadOnly}</span>
            </Flex>
          }
          action={
            canWrite ? (
              <ConfirmButton
                type="primary"
                label={MOVE_OUT_TEXT.startButton}
                title={MOVE_OUT_TEXT.startConfirmTitle}
                body={MOVE_OUT_TEXT.startConfirmBody}
                okText={MOVE_OUT_TEXT.startConfirmOk}
                cancelText={MOVE_OUT_TEXT.keepButton}
                loading={lifecycle.busy === 'start'}
                onConfirm={lifecycle.onStart}
              />
            ) : undefined
          }
        />
      </Flex>
    );
  }

  // 還沒有退租點交，而且案件不在退租中：沒有入口可以顯示
  if (!moveOut && caseState !== 'move_out') {
    const before = caseState === 'draft' || caseState === 'signing';
    return <EmptyState description={before ? MOVE_OUT_TEXT.notActive : MOVE_OUT_TEXT.noRecord} />;
  }

  const showLifecycle = caseState === 'move_out';
  const cancelBlocked = isCancelBlocked(moveOut);
  return (
    <Flex vertical gap="large" className={styles.panel}>
      {showLifecycle && (
        <div className={styles.lifecycle}>
          {cancelBlocked ? (
            <Typography.Text type="secondary">{MOVE_OUT_TEXT.cancelBlocked}</Typography.Text>
          ) : (
            canWrite && (
              <ConfirmButton
                label={MOVE_OUT_TEXT.cancelButton}
                title={MOVE_OUT_TEXT.cancelConfirmTitle}
                body={MOVE_OUT_TEXT.cancelConfirmBody}
                okText={MOVE_OUT_TEXT.cancelConfirmOk}
                cancelText={MOVE_OUT_TEXT.keepButton}
                loading={lifecycle.busy === 'cancel'}
                onConfirm={lifecycle.onCancel}
              />
            )
          )}
        </div>
      )}
      {lifecycle.failure && <Alert type="error" showIcon title={lifecycle.failure} closable onClose={lifecycle.onDismissFailure} />}
      <InspectionPanelBody {...props} kind="move_out" certificateSlot={<CertificateSlot />} />
    </Flex>
  );
}

/** 點交證明的位置。MIL-138 畫面段把證明的狀態放進來，現在只有說明文字。 */
function CertificateSlot() {
  return (
    <section aria-labelledby="move-out-certificate-title" className={styles.certificateSlot}>
      <h3 id="move-out-certificate-title" className="type-section-title">
        {MOVE_OUT_TEXT.certificateSlotTitle}
      </h3>
      <Typography.Text type="secondary">{MOVE_OUT_TEXT.certificateSlotDetail}</Typography.Text>
    </section>
  );
}

interface ConfirmButtonProps {
  label: string;
  title: string;
  body: string;
  okText: string;
  cancelText: string;
  loading: boolean;
  type?: 'primary';
  onConfirm: () => void | Promise<void>;
}

/** 按鈕加確認視窗。確認後才執行，關閉視窗後焦點回到按鈕（antd Modal 的預設行為）。 */
function ConfirmButton({ label, title, body, okText, cancelText, loading, type, onConfirm }: ConfirmButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type={type} onClick={() => setOpen(true)} loading={loading}>
        {label}
      </Button>
      <Modal
        open={open}
        title={title}
        okText={okText}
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
