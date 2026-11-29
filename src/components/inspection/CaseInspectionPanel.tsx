'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Flex } from 'antd';
import EmptyState from '@/components/page/EmptyState';
import type { CaseMemberRecord } from '@/lib/case-store/types';
import type { InspectionView } from '@/lib/inspection-records/types';
import { createBlockedCode, CREATE_BLOCKED_CODES, INSPECTION_ERROR_TEXT, INSPECTION_TEXT, inspectionErrorText } from '@/lib/labels/inspection-labels';
import InspectionDraftForm from './InspectionDraftForm';
import InspectionReadView from './InspectionReadView';
import InspectionSupplementForm from './InspectionSupplementForm';
import { createMoveIn, listInspections } from './inspection-api';
import styles from './inspection.module.css';

// 案件詳情的「入住點交」分頁（MIL-135 畫面段）。自己讀 /api/cases/[id]/inspections，不經 case-detail-load。
// 沒有入住點交時顯示空狀態與建立按鈕。草稿用表單，已送出與已確認用唯讀顯示加補充紀錄。
// 寫入的控制項只給主辦組織（canWrite）。屋主從資產總覽進入時唯讀（MIL-94）。
// 讀不到時（代管業者目前被伺服器擋下，等 MIL-212 載入委託的事實）一律顯示「目前無法操作」，不在畫面另外判斷。

export interface CaseInspectionPanelProps {
  caseId: string;
  caseKind: string;
  caseState: string;
  canWrite: boolean;
  members: readonly Pick<CaseMemberRecord, 'partyId' | 'displayName' | 'relation' | 'validUntil'>[];
}

export type PanelLoad = { status: 'loading' } | { status: 'unavailable' } | { status: 'ready'; views: InspectionView[] };

export interface CreateFailure {
  code: string | null;
  message: string;
}

export default function CaseInspectionPanel(props: CaseInspectionPanelProps) {
  const { caseId } = props;
  const [load, setLoad] = useState<PanelLoad>({ status: 'loading' });
  const [creating, setCreating] = useState(false);
  const [createFailure, setCreateFailure] = useState<CreateFailure | null>(null);

  const reload = useCallback(async () => {
    const result = await listInspections(caseId);
    setLoad(result.ok ? { status: 'ready', views: result.data } : { status: 'unavailable' });
  }, [caseId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
  }, [reload]);

  const onCreate = async () => {
    setCreating(true);
    setCreateFailure(null);
    try {
      const result = await createMoveIn(caseId);
      if (!result.ok) {
        setCreateFailure({ code: result.code, message: result.message });
        // 已經有了：別的視窗剛建立過。重新讀，讓畫面換成那一筆
        if (result.code === 'already_exists') await reload();
        return;
      }
      await reload();
    } finally {
      setCreating(false);
    }
  };

  const onChanged = (view: InspectionView | null) => {
    if (!view) return void reload();
    setLoad((prev) => (prev.status === 'ready' ? { status: 'ready', views: prev.views.map((v) => (v.record.id === view.record.id ? view : v)) } : prev));
  };

  return <InspectionPanelBody {...props} load={load} creating={creating} createFailure={createFailure} onCreate={onCreate} onChanged={onChanged} onReload={reload} />;
}

export interface InspectionPanelBodyProps extends CaseInspectionPanelProps {
  load: PanelLoad;
  creating: boolean;
  createFailure: CreateFailure | null;
  onCreate: () => void | Promise<void>;
  onChanged: (view: InspectionView | null) => void;
  onReload: () => Promise<void>;
}

/** 分頁的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function InspectionPanelBody({ caseId, caseKind, caseState, canWrite, members, load, creating, createFailure, onCreate, onChanged, onReload }: InspectionPanelBodyProps) {
  if (load.status === 'loading') {
    return <progress aria-label={INSPECTION_TEXT.loading} />;
  }
  if (load.status === 'unavailable') {
    return <Alert type="info" showIcon title={INSPECTION_TEXT.unavailable} description={INSPECTION_TEXT.unavailableDetail} />;
  }

  const moveIn = load.views.find((v) => v.record.kind === 'move_in');

  if (!moveIn) {
    // 建立前就知道不行的原因，與按下去伺服器回的不可再試的原因，都不顯示按鈕
    const failedCode = createFailure?.code ?? null;
    const blocked = createBlockedCode(caseKind, caseState) ?? (failedCode && (CREATE_BLOCKED_CODES as readonly string[]).includes(failedCode) ? failedCode : null);
    const retryable = createFailure !== null && (blocked === null);
    return (
      <Flex vertical gap="middle" className={styles.panel}>
        {retryable && <Alert type="error" showIcon title={inspectionErrorText(failedCode, createFailure.message)} />}
        <EmptyState
          description={
            <Flex vertical gap="var(--space-xxs)" align="center">
              <strong>{INSPECTION_TEXT.emptyTitle}</strong>
              <span>{blocked ? INSPECTION_ERROR_TEXT[blocked] : canWrite ? INSPECTION_TEXT.emptyDetail : INSPECTION_TEXT.readOnlyEmpty}</span>
            </Flex>
          }
          action={
            canWrite && !blocked ? (
              <Button type="primary" loading={creating} onClick={() => void onCreate()}>
                {INSPECTION_TEXT.createButton}
              </Button>
            ) : undefined
          }
        />
      </Flex>
    );
  }

  const { record } = moveIn;
  if (record.state === 'draft' && canWrite) {
    return <InspectionDraftForm key={record.id} caseId={caseId} view={moveIn} onChanged={onChanged} onReload={onReload} />;
  }
  return (
    <Flex vertical gap="large" className={styles.panel}>
      {record.state === 'draft' && <Alert type="info" showIcon title={INSPECTION_TEXT.readOnlyDraft} />}
      <InspectionReadView caseId={caseId} view={moveIn} members={members} />
      {canWrite && record.state !== 'draft' && <InspectionSupplementForm caseId={caseId} inspectionId={record.id} onAdded={onReload} />}
    </Flex>
  );
}
