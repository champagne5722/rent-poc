'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Flex } from 'antd';
import EmptyState from '@/components/page/EmptyState';
import type { CaseMemberRecord } from '@/lib/case-store/types';
import type { InspectionView } from '@/lib/inspection-records/types';
import {
  createBlockedCode,
  CREATE_BLOCKED_CODES,
  INSPECTION_KIND_TEXT,
  INSPECTION_TEXT,
  inspectionErrorText,
  type InspectionKind,
} from '@/lib/labels/inspection-labels';
import InspectionDraftForm from './InspectionDraftForm';
import InspectionReadView from './InspectionReadView';
import InspectionSupplementForm from './InspectionSupplementForm';
import MoveOutDemandActions from './MoveOutDemandActions';
import InspectionCertificateSection from './InspectionCertificateSection';
import { awaitsCertificate, hasCertificate } from './move-out-view';
import { createInspection, listInspections } from './inspection-api';
import styles from './inspection.module.css';

// 案件詳情的「入住點交」與「退租點交」共用的面板（MIL-135、MIL-136 畫面段）。自己讀 /api/cases/[id]/inspections，不經 case-detail-load。
// kind 決定顯示哪一種點交，預設入住。沒有該種點交時顯示空狀態與建立按鈕。草稿用表單，已送出與已確認用唯讀顯示加補充紀錄。
// 寫入的控制項需要兩個條件：呼叫端傳的 canWrite（屋主從資產總覽進入時唯讀，MIL-94），以及伺服器回的 meta.canWrite（角色與案件狀態）。
// 讀不到時（代管業者目前被伺服器擋下，等 MIL-212 載入委託的事實）一律顯示「目前無法操作」，不在畫面另外判斷。

export interface CaseInspectionPanelProps {
  caseId: string;
  caseKind: string;
  caseState: string;
  /** 租賃案件的業務類型（自管或代管）。用它判斷案件有沒有點交證明，與退租點交確認後要不要等點交證明。入住與退租都要傳。 */
  businessType?: string | null;
  canWrite: boolean;
  members: readonly Pick<CaseMemberRecord, 'partyId' | 'displayName' | 'relation' | 'validUntil'>[];
  /** 預設入住點交。 */
  kind?: InspectionKind;
}

export type PanelLoad =
  | { status: 'loading' }
  | { status: 'unavailable' }
  /** canWrite 是伺服器回的 meta.canWrite。沒有時（舊的回應）不另外限制。 */
  | { status: 'ready'; views: InspectionView[]; canWrite?: boolean };

export interface CreateFailure {
  code: string | null;
  message: string;
}

/** 讀取與建立點交的狀態。入住與退租的面板共用。 */
export function useInspectionPanel(caseId: string, kind: InspectionKind) {
  const [load, setLoad] = useState<PanelLoad>({ status: 'loading' });
  const [creating, setCreating] = useState(false);
  const [createFailure, setCreateFailure] = useState<CreateFailure | null>(null);

  const reload = useCallback(async () => {
    const result = await listInspections(caseId);
    setLoad(result.ok ? { status: 'ready', views: result.data, canWrite: result.meta?.canWrite } : { status: 'unavailable' });
  }, [caseId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
  }, [reload]);

  const onCreate = async () => {
    setCreating(true);
    setCreateFailure(null);
    try {
      const result = await createInspection(caseId, kind);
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
    setLoad((prev) => (prev.status === 'ready' ? { ...prev, views: prev.views.map((v) => (v.record.id === view.record.id ? view : v)) } : prev));
  };

  return { load, creating, createFailure, onCreate, onChanged, reload };
}

export default function CaseInspectionPanel(props: CaseInspectionPanelProps) {
  const { load, creating, createFailure, onCreate, onChanged, reload } = useInspectionPanel(props.caseId, props.kind ?? 'move_in');
  return <InspectionPanelBody {...props} load={load} creating={creating} createFailure={createFailure} onCreate={onCreate} onChanged={onChanged} onReload={reload} />;
}

export interface InspectionPanelBodyProps extends CaseInspectionPanelProps {
  load: PanelLoad;
  creating: boolean;
  createFailure: CreateFailure | null;
  onCreate: () => void | Promise<void>;
  onChanged: (view: InspectionView | null) => void;
  onReload: () => Promise<void>;
  /** 測試用：指定台北時間的今天。 */
  today?: string;
}

/** 分頁的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function InspectionPanelBody({
  caseId,
  caseKind,
  caseState,
  businessType = null,
  canWrite: callerCanWrite,
  members,
  kind = 'move_in',
  load,
  creating,
  createFailure,
  onCreate,
  onChanged,
  onReload,
  today,
}: InspectionPanelBodyProps) {
  if (load.status === 'loading') {
    return <progress aria-label={INSPECTION_TEXT.loading} />;
  }
  if (load.status === 'unavailable') {
    return <Alert type="info" showIcon title={INSPECTION_TEXT.unavailable} description={INSPECTION_TEXT.unavailableDetail} />;
  }

  const canWrite = callerCanWrite && load.canWrite !== false;
  const text = INSPECTION_KIND_TEXT[kind];
  const view = load.views.find((v) => v.record.kind === kind);

  if (!view) {
    // 建立前就知道不行的原因，與按下去伺服器回的不可再試的原因，都不顯示按鈕
    const failedCode = createFailure?.code ?? null;
    const blocked = createBlockedCode(caseKind, caseState, kind) ?? (failedCode && (CREATE_BLOCKED_CODES as readonly string[]).includes(failedCode) ? failedCode : null);
    const retryable = createFailure !== null && blocked === null;
    return (
      <Flex vertical gap="middle" className={styles.panel}>
        {retryable && <Alert type="error" showIcon title={inspectionErrorText(failedCode, createFailure.message, kind)} />}
        <EmptyState
          description={
            <Flex vertical gap="var(--space-xxs)" align="center">
              <strong>{text.emptyTitle}</strong>
              <span>{blocked ? inspectionErrorText(blocked, null, kind) : canWrite ? text.emptyDetail : text.readOnlyEmpty}</span>
            </Flex>
          }
          action={
            canWrite && !blocked ? (
              <Button type="primary" loading={creating} onClick={() => void onCreate()}>
                {text.createButton}
              </Button>
            ) : undefined
          }
        />
      </Flex>
    );
  }

  const { record } = view;
  if (record.state === 'draft' && canWrite) {
    return <InspectionDraftForm key={record.id} caseId={caseId} view={view} onChanged={onChanged} onReload={onReload} />;
  }
  // 記催告與標記視為完成：退租點交待承租人確認，而且使用者能寫入
  const showDemandActions = kind === 'move_out' && canWrite && record.state === 'pending_lessee_confirmation';
  return (
    <Flex vertical gap="large" className={styles.panel}>
      {record.state === 'draft' && <Alert type="info" showIcon title={INSPECTION_TEXT.readOnlyDraft} />}
      <InspectionReadView
        caseId={caseId}
        view={view}
        members={members}
        caseState={caseState}
        awaitsCertificate={kind === 'move_out' && awaitsCertificate(caseKind, businessType)}
        hasCertificate={hasCertificate(caseKind, businessType)}
        certificateSlot={
          <InspectionCertificateSection
            caseId={caseId}
            inspectionId={record.id}
            kind={kind}
            caseKind={caseKind}
            caseState={caseState}
            canWrite={canWrite}
            externalSummary={view.certificateExternalCompletion}
          />
        }
        demandActions={showDemandActions ? <MoveOutDemandActions caseId={caseId} view={view} onChanged={onChanged} today={today} /> : undefined}
      />
      {canWrite && record.state !== 'draft' && <InspectionSupplementForm caseId={caseId} inspectionId={record.id} onAdded={onReload} />}
    </Flex>
  );
}
