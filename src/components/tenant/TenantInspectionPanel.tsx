'use client';

import { useState, useTransition } from 'react';
import { App as AntApp, Alert, Flex, Typography } from 'antd';
import { useRouter } from 'next/navigation';
import ConfirmButton from '@/components/inspection/ConfirmButton';
import InspectionReadView from '@/components/inspection/InspectionReadView';
import InspectionSupplementForm from '@/components/inspection/InspectionSupplementForm';
import { awaitsCertificate, hasCertificate } from '@/components/inspection/move-out-view';
import EmptyState from '@/components/page/EmptyState';
import type { CaseState, TenantRelation } from '@/lib/cases';
import { INSPECTION_KIND_TEXT, type InspectionKind } from '@/lib/labels/inspection-labels';
import { TENANT_INSPECTION_TEXT } from '@/lib/labels/tenant-inspection-labels';
import type { TenantCertificateStatus, TenantInspectionView } from '@/lib/tenant/views';
import TenantCertificateLine from './TenantCertificateLine';
import { confirmInspection, submitTenantSupplement, tenantPhotoUrl } from './tenant-inspection-api';
import { canConfirm, canSupplement, caseModeOf, certificateOfInspection, confirmationRowsOf, inspectionOfKind, waitingDetailOf } from './tenant-inspection-view';
import styles from './tenant-inspection.module.css';

// 承租人案件頁的「點交」分頁（MIL-140、MIL-141 畫面段 B）。入住點交與退租點交各一區。
// 資料由頁面（server component）讀好傳進來，分頁不另外請求。寫入成功後呼叫 router.refresh()，頁面重新讀，分頁標籤的「待確認」也會更新。
// 唯讀部分重用業者端的 InspectionReadView、InspectionPhotoGrid、MoveOutComparison、DemandNoticeList，只換照片網址與確認進度的來源。
// 入口依案件狀態顯示：生效中與退租中有確認與補充，結算中只剩補充，結案後全部唯讀。伺服器仍會再檢查一次。
// 承租人讀不到草稿，所以這裡沒有草稿的畫面。平台不代承租人確認，也沒有自動確認的說法。

export interface TenantInspectionPanelProps {
  caseId: string;
  caseKind: string;
  businessType: string | null;
  caseState: CaseState;
  /** 我在這個案件的關係，用來在確認進度列出「尚未確認的你」。 */
  myRelation: TenantRelation;
  views: readonly TenantInspectionView[];
  /** 已送簽的點交證明，由新到舊。 */
  certificates: readonly TenantCertificateStatus[];
}

export default function TenantInspectionPanel(props: TenantInspectionPanelProps) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  // 讓頁面重新讀資料。補充紀錄的表單在 onAdded 完成後才清空，所以回傳 Promise
  const onChanged = async () => {
    startTransition(() => router.refresh());
  };
  return (
    <AntApp>
      <TenantInspectionBody {...props} onChanged={onChanged} />
    </AntApp>
  );
}

export interface TenantInspectionBodyProps extends TenantInspectionPanelProps {
  onChanged: () => Promise<void>;
}

/** 分頁的畫面。不碰網路（寫入的呼叫在確認與補充的元件裡），讀到什麼就畫什麼，方便測試。 */
export function TenantInspectionBody({ caseState, ...props }: TenantInspectionBodyProps) {
  const mode = caseModeOf(caseState);
  return (
    <Flex vertical gap="large" className={styles.panel}>
      {mode === 'settling' && <Alert type="info" showIcon title={TENANT_INSPECTION_TEXT.settlingNotice} />}
      {mode === 'closed' && <Alert type="info" showIcon title={TENANT_INSPECTION_TEXT.closedNotice} />}
      <KindSection kind="move_in" caseState={caseState} {...props} />
      <KindSection kind="move_out" caseState={caseState} {...props} />
    </Flex>
  );
}

function KindSection({ kind, caseState, ...props }: TenantInspectionBodyProps & { kind: InspectionKind }) {
  const { caseId, caseKind, businessType, myRelation, views, certificates, onChanged } = props;
  const text = INSPECTION_KIND_TEXT[kind];
  const titleId = `tenant-inspection-${kind}-title`;
  const view = inspectionOfKind(views, kind);
  const empty = kind === 'move_in' ? TENANT_INSPECTION_TEXT.moveInEmpty : TENANT_INSPECTION_TEXT.moveOutEmpty;

  return (
    <section aria-labelledby={titleId} className={styles.kind}>
      <h2 id={titleId} className="type-section-title">
        {text.label}
      </h2>
      {!view ? (
        <EmptyState description={empty} />
      ) : (
        <Flex vertical gap="large">
          <InspectionReadView
            caseId={caseId}
            view={view}
            confirmationRows={confirmationRowsOf(view, myRelation)}
            photoSrc={(inspectionId, photoId) => tenantPhotoUrl(caseId, inspectionId, photoId)}
            caseState={caseState}
            awaitsCertificate={kind === 'move_out' && awaitsCertificate(caseKind, businessType)}
            hasCertificate={kind === 'move_out' && hasCertificate(caseKind, businessType)}
            certificateSlot={
              kind === 'move_out' ? (
                <TenantCertificateLine
                  caseId={caseId}
                  certificate={certificateOfInspection(certificates, view.record.id)}
                  titleId={`${view.record.id}-certificate-title`}
                  externalCompletion={view.certificateExternalCompletion}
                />
              ) : undefined
            }
            waitingDetail={waitingDetailOf(view, caseState)}
            confirmedDetail={canSupplement(view, caseState) ? undefined : TENANT_INSPECTION_TEXT.confirmedClosed}
          />
          <ConfirmSection caseId={caseId} view={view} kindLabel={text.label} caseState={caseState} onChanged={onChanged} />
          {canSupplement(view, caseState) && (
            <InspectionSupplementForm
              caseId={caseId}
              inspectionId={view.record.id}
              onAdded={onChanged}
              subject={text.label}
              submit={submitTenantSupplement}
              disagree={{ label: TENANT_INSPECTION_TEXT.disagreeLabel, hint: TENANT_INSPECTION_TEXT.disagreeHint }}
            />
          )}
        </Flex>
      )}
    </section>
  );
}

/** 確認的入口。我還沒確認而且案件允許時才顯示。其他情況由 InspectionReadView 上方的說明交代原因。 */
function ConfirmSection({ caseId, view, kindLabel, caseState, onChanged }: { caseId: string; view: TenantInspectionView; kindLabel: string; caseState: string; onChanged: () => Promise<void> }) {
  return canConfirm(view, caseState) ? <ConfirmAction caseId={caseId} view={view} kindLabel={kindLabel} onChanged={onChanged} /> : null;
}

function ConfirmAction({ caseId, view, kindLabel, onChanged }: { caseId: string; view: TenantInspectionView; kindLabel: string; onChanged: () => Promise<void> }) {
  const { message } = AntApp.useApp();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const onConfirm = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const result = await confirmInspection(caseId, view.record.id);
      if (!result.ok) {
        setFailure(result.message);
        return;
      }
      message.success(result.data.completed ? TENANT_INSPECTION_TEXT.confirmDoneAllDone : TENANT_INSPECTION_TEXT.confirmDone);
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Flex vertical gap="small" className={styles.confirm}>
      <h3 className="type-section-title">{TENANT_INSPECTION_TEXT.confirmTitle(kindLabel)}</h3>
      <Typography.Text type="secondary">{TENANT_INSPECTION_TEXT.confirmHint}</Typography.Text>
      {failure && <Alert type="error" showIcon title={failure} closable onClose={() => setFailure(null)} />}
      <div>
        <ConfirmButton
          type="primary"
          label={TENANT_INSPECTION_TEXT.confirmButton(kindLabel)}
          title={TENANT_INSPECTION_TEXT.confirmModalTitle}
          body={TENANT_INSPECTION_TEXT.confirmModalBody}
          okText={TENANT_INSPECTION_TEXT.confirmOk}
          cancelText={TENANT_INSPECTION_TEXT.confirmCancel}
          loading={busy}
          onConfirm={onConfirm}
        />
      </div>
    </Flex>
  );
}
