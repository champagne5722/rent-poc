'use client';

import type { ReactNode } from 'react';
import { Alert, Descriptions, Tag } from 'antd';
import { completionItems, processItems, reporterText } from '@/components/repairs/RepairDetail';
import RepairPhotoGrid from '@/components/repairs/RepairPhotoGrid';
import { formatTaipei } from '@/lib/case-display';
import { REPAIR_FORWARDED_NOTE, repairStateLabel, repairStateTagColor } from '@/lib/labels/repair-labels';
import { TENANT_REPAIR_TEXT } from '@/lib/labels/tenant-repair-labels';
import type { TenantRepairView } from '@/lib/tenant';
import { tenantRepairPhotoUrl } from './tenant-repair-api';
import styles from './tenant-repairs.module.css';

// 承租人端的修繕紀錄列表（MIL-141）。新的在前（伺服器已排序）。每筆是一張卡片，內容全部攤開，不另開詳情畫面，手機上少一次點擊。
// 顯示：狀態、報修日、內容、損壞部位、照片、出租人的回應與責任依據、完成資料。
// 費用與付款方只在伺服器回了值時顯示（付款方或墊付人是承租人，民法第 430 條）。內部備註與 party ID 不在 view 裡，畫面不處理。
// 「是不是我報的」用 reportedByMe。平台只記錄，不判斷期限是否相當，不推論誰該付費。

export interface TenantRepairListProps {
  caseId: string;
  views: readonly TenantRepairView[];
  /** 沒有任何紀錄時顯示的空狀態內容。 */
  emptyNode: ReactNode;
}

function RepairCard({ caseId, view }: { caseId: string; view: TenantRepairView }) {
  const { record, photos } = view;
  const forwarded = record.kind === 'forwarded_to_owner';
  const process = processItems(record);
  const completion = record.state === 'completed' ? completionItems(record) : [];
  const basic = [
    ...(record.location.trim() !== '' ? [{ key: 'location', label: TENANT_REPAIR_TEXT.location, children: record.location }] : []),
    { key: 'reporter', label: TENANT_REPAIR_TEXT.reporter, children: reporterText(record) },
    ...(record.handlerName ? [{ key: 'handler', label: TENANT_REPAIR_TEXT.handler, children: record.handlerName }] : []),
    ...(record.startedAt ? [{ key: 'startedAt', label: TENANT_REPAIR_TEXT.startedAt, children: formatTaipei(record.startedAt) }] : []),
  ];
  return (
    <li className={styles.card}>
      <div className={styles.cardHead}>
        <span className={`${styles.cardDate} type-caption`}>
          {TENANT_REPAIR_TEXT.reportedOn} {record.reportedOn}
        </span>
        <span className={styles.cardTags}>
          <Tag color={repairStateTagColor(record.kind, record.state)}>
            {repairStateLabel(record.kind, record.state)}
          </Tag>
          {record.reportedByMe && <Tag>{TENANT_REPAIR_TEXT.mineTag}</Tag>}
        </span>
      </div>
      {forwarded && <Alert type="info" showIcon title={REPAIR_FORWARDED_NOTE} />}
      <p className={styles.description}>{record.description}</p>
      <Descriptions column={1} size="small" items={basic} />
      {!forwarded && photos.length > 0 && (
        <section className={styles.cardSection} aria-label={TENANT_REPAIR_TEXT.photosTitle}>
          <RepairPhotoGrid caseId={caseId} repairId={record.id} photos={photos} photoUrlOf={(photoId) => tenantRepairPhotoUrl(caseId, record.id, photoId)} />
        </section>
      )}
      <section className={styles.cardSection} aria-label={TENANT_REPAIR_TEXT.processTitle}>
        <h3 className={`${styles.sectionTitle} type-section-title`}>{TENANT_REPAIR_TEXT.processTitle}</h3>
        {process.length > 0 ? (
          <>
            <Descriptions column={1} size="small" items={process} />
            <p className={`${styles.sectionNote} type-caption`}>{TENANT_REPAIR_TEXT.processNote}</p>
          </>
        ) : (
          <p className={styles.sectionNote}>{TENANT_REPAIR_TEXT.processEmpty}</p>
        )}
      </section>
      {completion.length > 0 && (
        <section className={styles.cardSection} aria-label={TENANT_REPAIR_TEXT.completionTitle}>
          <h3 className={`${styles.sectionTitle} type-section-title`}>{TENANT_REPAIR_TEXT.completionTitle}</h3>
          <Descriptions column={1} size="small" items={completion} />
        </section>
      )}
      {record.state === 'cancelled' && (
        <section className={styles.cardSection} aria-label={TENANT_REPAIR_TEXT.cancellationTitle}>
          <h3 className={`${styles.sectionTitle} type-section-title`}>{TENANT_REPAIR_TEXT.cancellationTitle}</h3>
          <Descriptions column={1} size="small" items={[{ key: 'reason', label: TENANT_REPAIR_TEXT.cancelReason, children: record.cancelReason.trim() === '' ? TENANT_REPAIR_TEXT.noCancelReason : record.cancelReason }]} />
        </section>
      )}
    </li>
  );
}

export default function TenantRepairList({ caseId, views, emptyNode }: TenantRepairListProps) {
  if (views.length === 0) return <>{emptyNode}</>;
  return (
    <ul className={styles.cardList} aria-label={TENANT_REPAIR_TEXT.listTitle}>
      {views.map((view) => (
        <RepairCard key={view.record.id} caseId={caseId} view={view} />
      ))}
    </ul>
  );
}
