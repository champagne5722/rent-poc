'use client';

import { useId, useState, type ReactNode } from 'react';
import { App as AntApp, Alert, Button, Descriptions, Flex, Tag } from 'antd';
import { formatTaipei } from '@/lib/case-display';
import {
  formatRepairCost,
  LIABILITY_BASIS_LABELS,
  REPAIR_CHANNEL_LABELS,
  REPAIR_FORWARDED_NOTE,
  REPAIR_PAYER_LABELS,
  REPAIR_RESPONSIBILITY_TEXT,
  REPAIR_TEXT,
  repairStateLabel,
  repairStateTagColor,
  REPORTER_RELATION_LABELS,
  SETTLEMENT_METHOD_LABELS,
} from '@/lib/labels/repair-labels';
import type { RepairListMeta, RepairRecord, RepairView } from '@/lib/repairs/types';
import RepairNotes from './RepairNotes';
import RepairPhotoGrid from './RepairPhotoGrid';
import RepairPhotoUploader from './RepairPhotoUploader';
import RepairProcessForm from './RepairProcessForm';
import RepairTransitionModal from './RepairCompleteModal';
import { transitionRepair } from '@/lib/repairs/repair-api';
import styles from './repairs.module.css';

// 一筆修繕紀錄的詳情（MIL-133 畫面段）：報修內容、處理過程、完成或取消的資料、照片、內部備註。
// 寫入的控制項只看 meta.canManage（伺服器用 checkAccess 算的）與紀錄狀態，畫面不自己判斷角色與委託範圍。
// 完成與取消之後整列不能修改，所以處理過程、照片都改成唯讀顯示。
// 平台只記錄。這裡不顯示「逾期」，不推論誰該付費，所定期限只照填的日期顯示。

export type DetailItem = { key: string; label: string; children: ReactNode };

/** 處理過程與完成資料只讀這些欄位，所以承租人端的白名單 view 也能用（MIL-141）。 */
export type ProcessSource = Pick<
  RepairRecord,
  | 'kind'
  | 'liabilityBasis'
  | 'lessorNotifiedOn'
  | 'lessorNotifiedVia'
  | 'demandOn'
  | 'demandVia'
  | 'demandDeadline'
  | 'lessorRespondedOn'
  | 'lessorResponse'
  | 'entryNoticeOn'
  | 'impactScope'
  | 'impactFrom'
  | 'impactTo'
  | 'lesseeTerminatedOn'
>;
export type CompletionSource = Pick<RepairRecord, 'completedOn' | 'repairedBy' | 'cost' | 'payer' | 'advancedBy' | 'settlementMethod' | 'settlementOn'>;

/** 報修人的顯示文字。主辦組織代為登錄時，寫出登錄的人。 */
export function reporterText(record: Pick<RepairRecord, 'reporterName' | 'reporterRelation'>): string {
  return record.reporterRelation === 'host' ? `${REPORTER_RELATION_LABELS.host}（${record.reporterName}）` : `${record.reporterName}（${REPORTER_RELATION_LABELS[record.reporterRelation]}）`;
}

const channelText = (c: RepairRecord['reportChannel'] | null): string | null => (c ? REPAIR_CHANNEL_LABELS[c] : null);

/** 處理過程裡有填的欄位，唯讀顯示用。沒填的不列。 */
export function processItems(record: ProcessSource): DetailItem[] {
  // 「已轉知屋主」的紀錄只有轉知與屋主回覆，欄位用轉知的說法
  if (record.kind === 'forwarded_to_owner') {
    const forwardRows: Array<[string, string, string | null]> = [
      ['lessorNotifiedOn', REPAIR_TEXT.fieldLessorNotifiedOnForward, record.lessorNotifiedOn],
      ['lessorNotifiedVia', REPAIR_TEXT.fieldLessorNotifiedViaForward, channelText(record.lessorNotifiedVia)],
      ['lessorRespondedOn', REPAIR_TEXT.fieldForwardRespondedOn, record.lessorRespondedOn],
      ['lessorResponse', REPAIR_TEXT.fieldForwardResponse, record.lessorResponse.trim() === '' ? null : record.lessorResponse],
    ];
    return forwardRows
      .filter((r): r is [string, string, string] => r[2] !== null)
      .map(([key, label, value]) => ({ key, label: label.replace(/（選填.*?）$/, ''), children: <span className={styles.longText}>{value}</span> }));
  }
  const rows: Array<[string, string, string | null]> = [
    ['liabilityBasis', REPAIR_TEXT.fieldLiabilityBasis, record.liabilityBasis ? LIABILITY_BASIS_LABELS[record.liabilityBasis] : null],
    ['lessorNotifiedOn', REPAIR_TEXT.fieldLessorNotifiedOn, record.lessorNotifiedOn],
    ['lessorNotifiedVia', REPAIR_TEXT.fieldLessorNotifiedVia, channelText(record.lessorNotifiedVia)],
    ['demandOn', REPAIR_TEXT.fieldDemandOn, record.demandOn],
    ['demandVia', REPAIR_TEXT.fieldDemandVia, channelText(record.demandVia)],
    ['demandDeadline', REPAIR_TEXT.fieldDemandDeadline, record.demandDeadline],
    ['lessorRespondedOn', REPAIR_TEXT.fieldLessorRespondedOn, record.lessorRespondedOn],
    ['lessorResponse', REPAIR_TEXT.fieldLessorResponse, record.lessorResponse.trim() === '' ? null : record.lessorResponse],
    ['entryNoticeOn', REPAIR_TEXT.fieldEntryNoticeOn, record.entryNoticeOn],
    ['impactScope', REPAIR_TEXT.fieldImpactScope, record.impactScope.trim() === '' ? null : record.impactScope],
    ['impactFrom', REPAIR_TEXT.fieldImpactFrom, record.impactFrom],
    ['impactTo', REPAIR_TEXT.fieldImpactTo, record.impactTo],
    ['lesseeTerminatedOn', REPAIR_TEXT.fieldLesseeTerminatedOn, record.lesseeTerminatedOn],
  ];
  return rows.filter((r): r is [string, string, string] => r[2] !== null).map(([key, label, value]) => ({ key, label, children: <span className={styles.longText}>{value}</span> }));
}

/** 完成資料。費用被伺服器濾掉時（承租人端）cost 是 null，整組不顯示。 */
export function completionItems(record: CompletionSource): DetailItem[] {
  const items: DetailItem[] = [];
  if (record.completedOn) items.push({ key: 'completedOn', label: '完成日', children: record.completedOn });
  if (record.repairedBy.trim() !== '') items.push({ key: 'repairedBy', label: '完成人', children: record.repairedBy });
  if (record.cost !== null) items.push({ key: 'cost', label: '費用', children: formatRepairCost(record.cost) });
  if (record.payer) items.push({ key: 'payer', label: '付款方', children: REPAIR_PAYER_LABELS[record.payer] });
  if (record.advancedBy) items.push({ key: 'advancedBy', label: '墊付人', children: REPAIR_PAYER_LABELS[record.advancedBy] });
  if (record.settlementMethod) items.push({ key: 'settlementMethod', label: '償還方式', children: SETTLEMENT_METHOD_LABELS[record.settlementMethod] });
  if (record.settlementOn) items.push({ key: 'settlementOn', label: '償還日', children: record.settlementOn });
  return items;
}

export interface RepairDetailProps {
  caseId: string;
  view: RepairView;
  meta: RepairListMeta;
  /** 案件成員的唯讀版本（屋主從資產總覽進入）。為真時沒有任何寫入的控制項。 */
  readOnly: boolean;
  /** 有任何變動（儲存、轉移、上傳、備註）後呼叫。呼叫端重新讀列表。 */
  onChanged: () => Promise<void>;
}

/** 這筆紀錄現在能不能由目前的使用者修改。 */
export function isEditable(view: RepairView, meta: RepairListMeta, readOnly: boolean): boolean {
  const { record } = view;
  return !readOnly && meta.canManage && record.kind === 'repair' && (record.state === 'reported' || record.state === 'in_progress');
}

/** 屋主能不能推進這筆紀錄（票 1083）。只看 meta.canOwnerHandle 與紀錄狀態，業者能代為處理時伺服器回假。屋主只推進狀態，沒有處理過程表單與照片。 */
export function isOwnerHandling(view: RepairView, meta: RepairListMeta): boolean {
  const { record } = view;
  return meta.canOwnerHandle && record.kind === 'repair' && (record.state === 'reported' || record.state === 'in_progress');
}

export default function RepairDetail({ caseId, view, meta, readOnly, onChanged }: RepairDetailProps) {
  const { message } = AntApp.useApp();
  const scope = useId();
  const { record } = view;
  const editable = isEditable(view, meta, readOnly);
  const ownerHandling = !editable && isOwnerHandling(view, meta);
  const [modal, setModal] = useState<'start' | 'complete' | 'cancel' | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const forwarded = record.kind === 'forwarded_to_owner';
  const terminal = record.state === 'completed' || record.state === 'cancelled';

  const onStart = async () => {
    setStarting(true);
    setStartError(null);
    try {
      const result = await transitionRepair(caseId, record.id, { type: 'start' });
      if (!result.ok) {
        setStartError(result.message);
        return;
      }
      message.success(REPAIR_TEXT.started);
      await onChanged();
    } finally {
      setStarting(false);
    }
  };

  const onTransitionDone = async () => {
    setModal(null);
    await onChanged();
  };

  const basicItems: DetailItem[] = [
    { key: 'state', label: '狀態', children: <Tag color={repairStateTagColor(record.kind, record.state)}>{repairStateLabel(record.kind, record.state)}</Tag> },
    { key: 'reportedOn', label: REPAIR_TEXT.columnReportedOn, children: record.reportedOn },
    { key: 'reporter', label: REPAIR_TEXT.columnReporter, children: reporterText(record) },
    { key: 'channel', label: REPAIR_TEXT.fieldChannel, children: REPAIR_CHANNEL_LABELS[record.reportChannel] },
    ...(record.location.trim() !== '' ? [{ key: 'location', label: REPAIR_TEXT.columnLocation, children: record.location }] : []),
    { key: 'description', label: REPAIR_TEXT.fieldDescription, children: <span className={styles.longText}>{record.description}</span> },
    ...(record.annexRow
      ? [
          {
            key: 'annexRow',
            label: REPAIR_TEXT.annexRowLabel,
            children: (
              <Flex vertical gap="var(--space-xxs)">
                <span>{REPAIR_TEXT.annexRowText(record.annexRow.name, record.annexRow.quantity, REPAIR_RESPONSIBILITY_TEXT[record.annexRow.repair])}</span>
                <span className={`${styles.sectionNote} type-caption`}>{REPAIR_TEXT.annexRowDataNote}</span>
              </Flex>
            ),
          },
        ]
      : []),
    ...(record.handlerName ? [{ key: 'handler', label: '處理者', children: record.handlerName }] : []),
    ...(record.startedAt ? [{ key: 'startedAt', label: '開始處理', children: formatTaipei(record.startedAt) }] : []),
  ];

  const processReadOnly = processItems(record);
  const completion = completionItems(record);

  return (
    <Flex vertical gap="large">
      {forwarded && <Alert type="info" showIcon title={REPAIR_FORWARDED_NOTE} />}
      <section className={styles.section} aria-label={REPAIR_TEXT.basicTitle}>
        <h3 className={`${styles.sectionTitle} type-section-title`}>{REPAIR_TEXT.basicTitle}</h3>
        <Descriptions column={1} size="small" items={basicItems} />
      </section>

      <section className={styles.section} aria-label={REPAIR_TEXT.processTitle}>
        <h3 className={`${styles.sectionTitle} type-section-title`}>{forwarded ? REPAIR_TEXT.forwardDataTitle : REPAIR_TEXT.processTitle}</h3>
        {!forwarded && <p className={`${styles.sectionNote} type-caption`}>{REPAIR_TEXT.recordOnlyNote}</p>}
        {editable ? (
          <RepairProcessForm key={`${record.id}-${record.updatedAt ?? ''}`} caseId={caseId} record={record} onSaved={onChanged} />
        ) : processReadOnly.length > 0 ? (
          <Descriptions column={1} size="small" items={processReadOnly} />
        ) : (
          <span className={styles.sectionNote}>{REPAIR_TEXT.processEmpty}</span>
        )}
      </section>

      {record.state === 'completed' && completion.length > 0 && (
        <section className={styles.section} aria-label={REPAIR_TEXT.completionTitle}>
          <h3 className={`${styles.sectionTitle} type-section-title`}>{REPAIR_TEXT.completionTitle}</h3>
          <Descriptions column={1} size="small" items={completion} />
        </section>
      )}

      {record.state === 'cancelled' && (
        <section className={styles.section} aria-label={REPAIR_TEXT.cancellationTitle}>
          <h3 className={`${styles.sectionTitle} type-section-title`}>{REPAIR_TEXT.cancellationTitle}</h3>
          <Descriptions column={1} size="small" items={[{ key: 'reason', label: '取消原因', children: <span className={styles.longText}>{record.cancelReason.trim() === '' ? '沒有填原因' : record.cancelReason}</span> }]} />
        </section>
      )}

      {!forwarded && (
        <section className={styles.section} aria-label={REPAIR_TEXT.photosTitle}>
          <h3 className={`${styles.sectionTitle} type-section-title`}>{REPAIR_TEXT.photosTitle}</h3>
          <RepairPhotoGrid caseId={caseId} repairId={record.id} photos={view.photos} />
          {editable && <RepairPhotoUploader scope={scope} caseId={caseId} repairId={record.id} count={view.photos.length} onUploaded={onChanged} />}
        </section>
      )}

      {view.internalNotes !== null && <RepairNotes caseId={caseId} repairId={record.id} notes={view.internalNotes} onAdded={!readOnly && meta.canManage && !forwarded ? onChanged : undefined} />}

      {terminal && !forwarded && <Alert type="info" showIcon title={REPAIR_TEXT.immutableNotice} />}

      {(editable || ownerHandling) && (
        <section className={styles.section} aria-label="狀態轉移">
          {startError && <Alert type="error" showIcon title={startError} closable={{ onClose: () => setStartError(null) }} />}
          <div className={styles.actionRow}>
            {record.state === 'reported' && (
              <Button loading={starting} onClick={ownerHandling ? () => setModal('start') : () => void onStart()}>
                {REPAIR_TEXT.startButton}
              </Button>
            )}
            <Button type="primary" onClick={() => setModal('complete')}>
              {REPAIR_TEXT.completeButton}
            </Button>
            <Button danger onClick={() => setModal('cancel')}>
              {REPAIR_TEXT.cancelRecordButton}
            </Button>
          </div>
          <RepairTransitionModal kind={modal} caseId={caseId} record={record} asOwner={ownerHandling} onDone={onTransitionDone} onClose={() => setModal(null)} />
        </section>
      )}
    </Flex>
  );
}
