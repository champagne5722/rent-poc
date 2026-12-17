'use client';

import type { ReactNode } from 'react';
import { Alert, Descriptions, Flex, Tag, Typography } from 'antd';
import { formatTaipei } from '@/lib/case-display';
import type { CaseMemberRecord } from '@/lib/case-store/types';
import type { InspectionConfirmation, InspectionDisplayRow, InspectionProgress, InspectionSupplement, InspectionView, MoveOutComparison as MoveOutComparisonData } from '@/lib/inspection-records/types';
import {
  INSPECTION_STATE_LABELS,
  INSPECTION_STATE_TAG_COLORS,
  INSPECTION_TEXT,
  METER_FIELD_LABELS,
  MOVE_OUT_TEXT,
  SUPPLEMENT_SIDE_LABELS,
  SUPPLEMENT_STANCE_LABELS,
  currentMovableText,
} from '@/lib/labels/inspection-labels';
import { CASE_MEMBER_RELATION_LABELS } from '@/lib/labels/case-labels';
import { REPAIR_RESPONSIBILITY_LABELS } from '@/lib/types';
import { showsCertificateSection } from './certificate-view';
import { tenantConfirmationRows } from './confirmation-status';
import DemandNoticeList, { type ReadableNotice } from './DemandNoticeList';
import InspectionPhotoGrid, { type GridPhoto } from './InspectionPhotoGrid';
import MoveOutComparison from './MoveOutComparison';
import styles from './inspection.module.css';

// 已送出與已確認的點交紀錄，唯讀顯示（MIL-135 畫面段）：內容、照片、承租人的確認、補充紀錄。
// 承租人不上線時只寫「等待承租人確認」。這裡沒有代為確認的按鈕，也沒有任何自動確認的說法。
// 補充紀錄的列表同時放出租人與承租人的，每筆標明是哪一方，不同意另外標出。
// 退租點交（MIL-136）多顯示：與入住點交的逐列對照、催告紀錄、視為完成的依據。
// 視為完成不是承租人確認：狀態標籤用警告色，並寫明依據的催告。畫面沒有自動確認或自動視為完成的說法。

/**
 * 唯讀顯示用到的欄位。業者端的 InspectionView 與承租人端的 TenantInspectionView（沒有別人的 party ID）都符合。
 * 承租人端的確認列沒有 partyId，所以確認進度要靠 confirmationRows 另外給。
 */
export interface ReadableInspection {
  record: Pick<
    InspectionView['record'],
    'id' | 'kind' | 'state' | 'inspectedOn' | 'meters' | 'note' | 'submittedAt' | 'confirmedAt' | 'deemedCompletedAt' | 'deemedNoticeId'
  > & { rows: readonly InspectionDisplayRow[] };
  photos: readonly (GridPhoto & { supplementId: string | null })[];
  supplements: readonly Pick<InspectionSupplement, 'id' | 'authorSide' | 'authorName' | 'stance' | 'body' | 'createdAt'>[];
  confirmations: readonly (Pick<InspectionConfirmation, 'partyName' | 'relation' | 'confirmedAt'> & { partyId?: string })[];
  progress: InspectionProgress;
  demand: { notices: readonly ReadableNotice[] };
  comparison: MoveOutComparisonData | null;
}

/** 確認進度的一列。 */
export interface ConfirmationRow {
  key: string;
  name: string;
  /** 不知道關係時是 null，只寫名字。 */
  relation: 'lessee' | 'co_lessee' | null;
  confirmedAt: string | null;
  /** 這一列是目前登入的承租人。承租人端用，業者端不傳。 */
  isMe?: boolean;
}

const hasPartyId = (c: ReadableInspection['confirmations'][number]): c is InspectionConfirmation => c.partyId !== undefined;

export interface InspectionReadViewProps {
  caseId: string;
  view: ReadableInspection;
  /** 業者端用：案件成員，用來列出尚未確認的承租人。承租人端不傳。 */
  members?: readonly Pick<CaseMemberRecord, 'partyId' | 'displayName' | 'relation' | 'validUntil'>[];
  /** 承租人端用：直接給確認進度的每一列，不從 members 推。不傳時從 members 與 view.confirmations 推（業者端原本的行為）。 */
  confirmationRows?: readonly ConfirmationRow[];
  /** 照片的網址。不傳時是業者端的 /api/cases 路徑。承租人端傳 /api/tenant/cases 的路徑。 */
  photoSrc?: (inspectionId: string, photoId: string) => string;
  /** 案件現在的狀態。退租點交確認後，案件是否還在退租中會影響提示。 */
  caseState?: string;
  /** 退租點交：代管租賃、包租與轉租案件確認之後要等點交證明完成，案件才進結算中。 */
  awaitsCertificate?: boolean;
  /** 案件有點交證明（租賃代管、包租、轉租）。入住與退租點交都傳。點交紀錄已確認時顯示 certificateSlot，不看案件狀態。 */
  hasCertificate?: boolean;
  /** 催告列表下方的控制項（記催告、標記視為完成）。唯讀時不傳。 */
  demandActions?: ReactNode;
  /** 點交證明區塊（MIL-138 畫面段）。顯示條件是 showsCertificateSection：點交紀錄已確認，而且 hasCertificate。證明完成與案件進入結算中之後仍然顯示。 */
  certificateSlot?: ReactNode;
  /** 待承租人確認時的說明。不傳時用業者端的說明。承租人端換成給承租人看的文字。 */
  waitingDetail?: ReactNode;
  /** 已確認時的說明。不傳時用業者端的說明（提醒新增補充紀錄）。承租人端在不能補充時換掉。 */
  confirmedDetail?: ReactNode;
}

const meterText = (value: number | null): string => (value === null ? '未填' : `${value} 度`);

export default function InspectionReadView({
  caseId,
  view,
  members = [],
  confirmationRows,
  photoSrc,
  caseState,
  awaitsCertificate = false,
  hasCertificate = false,
  demandActions,
  certificateSlot,
  waitingDetail = INSPECTION_TEXT.waitingDetail,
  confirmedDetail = INSPECTION_TEXT.confirmedDetail,
}: InspectionReadViewProps) {
  const { record, photos, supplements, confirmations, progress, demand, comparison } = view;
  const moveOut = record.kind === 'move_out';
  const deemedNotice = record.deemedNoticeId ? demand.notices.find((n) => n.id === record.deemedNoticeId) : undefined;
  const waitsForCertificate = moveOut && record.state === 'confirmed' && awaitsCertificate && caseState === 'move_out';
  const recordPhotos = photos.filter((p) => p.supplementId === null);
  const photosOfSupplement = (supplementId: string) => photos.filter((p) => p.supplementId === supplementId);
  const tenants: readonly ConfirmationRow[] =
    confirmationRows ?? tenantConfirmationRows(members, confirmations.filter(hasPartyId)).map((t) => ({ key: t.partyId, name: t.name, relation: t.relation, confirmedAt: t.confirmedAt }));
  const gridPhotoSrc = photoSrc ? (photoId: string) => photoSrc(record.id, photoId) : undefined;

  return (
    <Flex vertical gap="large">
      <Flex align="center" gap="small" wrap>
        <Tag color={INSPECTION_STATE_TAG_COLORS[record.state]}>{INSPECTION_STATE_LABELS[record.state]}</Tag>
        {record.submittedAt && <Typography.Text type="secondary">送出時間：{formatTaipei(record.submittedAt)}</Typography.Text>}
        {record.confirmedAt && <Typography.Text type="secondary">確認時間：{formatTaipei(record.confirmedAt)}</Typography.Text>}
        {record.deemedCompletedAt && (
          <Typography.Text type="secondary">
            {MOVE_OUT_TEXT.deemedAt}：{formatTaipei(record.deemedCompletedAt)}
          </Typography.Text>
        )}
      </Flex>

      {record.state === 'pending_lessee_confirmation' && (
        <Alert type="info" showIcon title={INSPECTION_TEXT.waitingTitle} description={waitingDetail} />
      )}
      {record.state === 'confirmed' && !waitsForCertificate && (
        <Alert type="success" showIcon title={INSPECTION_TEXT.confirmedTitle} description={confirmedDetail} />
      )}
      {waitsForCertificate && <Alert type="info" showIcon title={MOVE_OUT_TEXT.awaitCertificateTitle} description={confirmedDetail} />}
      {record.state === 'deemed_completed' && (
        <Alert
          type="warning"
          showIcon
          title={MOVE_OUT_TEXT.deemedTitle}
          description={
            <Flex vertical gap="var(--space-xxs)">
              {deemedNotice && (
                <span>
                  {MOVE_OUT_TEXT.deemedBasis}：{MOVE_OUT_TEXT.demandNoticedLabel} {deemedNotice.noticedOn}，{MOVE_OUT_TEXT.demandDeadlineLabel} {deemedNotice.deadlineOn}
                </span>
              )}
              <span>{MOVE_OUT_TEXT.deemedDetail}</span>
            </Flex>
          }
        />
      )}
      {showsCertificateSection(record.state, hasCertificate) && certificateSlot}

      <Descriptions
        column={1}
        size="small"
        items={[
          { key: 'date', label: INSPECTION_TEXT.inspectedOn, children: record.inspectedOn ?? '未填' },
          { key: 'electricity', label: METER_FIELD_LABELS.electricity, children: meterText(record.meters.electricity) },
          { key: 'gas', label: METER_FIELD_LABELS.gas, children: meterText(record.meters.gas) },
          { key: 'water', label: METER_FIELD_LABELS.water, children: meterText(record.meters.water) },
          { key: 'note', label: INSPECTION_TEXT.note, children: record.note === '' ? '無' : <span className={styles.supplementBody}>{record.note}</span> },
        ]}
      />

      <section aria-labelledby={`${record.id}-rows-title`}>
        <Flex vertical gap="small">
          <h3 id={`${record.id}-rows-title`} className="type-section-title">
            {INSPECTION_TEXT.rowsTitle}
          </h3>
          {record.rows.length === 0 ? (
            <Typography.Text type="secondary">{INSPECTION_TEXT.rowsEmpty}</Typography.Text>
          ) : (
            <ul className={styles.rowList}>
              {record.rows.map((row) => (
                <li key={row.rowNo} className={styles.rowItem}>
                  <div className={styles.rowName}>
                    <strong>{row.name}</strong>
                    <Typography.Text type="secondary">
                      數量 {row.quantity}，修繕責任：{REPAIR_RESPONSIBILITY_LABELS[row.repair]}
                    </Typography.Text>
                  </div>
                  {row.notInUnit !== undefined && (
                    <Typography.Text>
                      {INSPECTION_TEXT.rowCurrent}：{row.current ? currentMovableText(row.current) : INSPECTION_TEXT.rowNotInUnit}
                    </Typography.Text>
                  )}
                  <Typography.Text>
                    {INSPECTION_TEXT.rowCondition}：{row.condition === '' ? '未填' : row.condition}
                  </Typography.Text>
                  {row.note !== '' && (
                    <Typography.Text type="secondary">
                      {INSPECTION_TEXT.rowNote}：{row.note}
                    </Typography.Text>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Flex>
      </section>

      {moveOut && comparison && <MoveOutComparison idPrefix={record.id} data={comparison} />}

      <section aria-labelledby={`${record.id}-photos-title`}>
        <Flex vertical gap="small">
          <h3 id={`${record.id}-photos-title`} className="type-section-title">
            {INSPECTION_TEXT.photosTitle}
          </h3>
          <InspectionPhotoGrid caseId={caseId} inspectionId={record.id} photos={recordPhotos} rows={record.rows} photoSrc={gridPhotoSrc} />
        </Flex>
      </section>

      {record.state !== 'draft' && (
        <section aria-labelledby={`${record.id}-confirm-title`}>
          <Flex vertical gap="small">
            <h3 id={`${record.id}-confirm-title`} className="type-section-title">
              {INSPECTION_TEXT.confirmationsTitle}
            </h3>
            <Typography.Text type="secondary">
              已確認 {progress.confirmedCount} 位，共需 {progress.requiredCount} 位
            </Typography.Text>
            <ul className={styles.confirmList}>
              {tenants.map((t) => (
                <li key={t.key}>
                  <Flex align="center" gap="small" wrap>
                    <Typography.Text>{t.relation ? `${t.name}（${CASE_MEMBER_RELATION_LABELS[t.relation]}）` : t.name}</Typography.Text>
                    {t.isMe && <Tag>{INSPECTION_TEXT.confirmationMe}</Tag>}
                    {t.confirmedAt ? (
                      <>
                        <Tag color="success">{INSPECTION_TEXT.confirmationDone}</Tag>
                        <Typography.Text type="secondary">{formatTaipei(t.confirmedAt)}</Typography.Text>
                      </>
                    ) : (
                      <Tag>{INSPECTION_TEXT.confirmationPending}</Tag>
                    )}
                  </Flex>
                </li>
              ))}
            </ul>
          </Flex>
        </section>
      )}

      {moveOut && record.state !== 'draft' && (
        <section aria-labelledby={`${record.id}-demand-title`}>
          <Flex vertical gap="middle">
            <DemandNoticeList notices={demand.notices} titleId={`${record.id}-demand-title`} />
            {demandActions}
          </Flex>
        </section>
      )}

      {record.state !== 'draft' && (
        <section aria-labelledby={`${record.id}-supplements-title`}>
          <Flex vertical gap="small">
            <h3 id={`${record.id}-supplements-title`} className="type-section-title">
              {INSPECTION_TEXT.supplementsTitle}
            </h3>
            {supplements.length === 0 ? (
              <Typography.Text type="secondary">{INSPECTION_TEXT.supplementsEmpty}</Typography.Text>
            ) : (
              <ul className={styles.supplementList}>
                {supplements.map((s) => (
                  <li key={s.id} className={styles.supplementItem}>
                    <Flex align="center" gap="small" wrap>
                      <Tag>{SUPPLEMENT_SIDE_LABELS[s.authorSide]}</Tag>
                      {s.stance === 'disagree' && <Tag color="warning">{SUPPLEMENT_STANCE_LABELS.disagree}</Tag>}
                      <Typography.Text>{s.authorName}</Typography.Text>
                      <Typography.Text type="secondary">{formatTaipei(s.createdAt)}</Typography.Text>
                    </Flex>
                    <p className={styles.supplementBody}>{s.body}</p>
                    {photosOfSupplement(s.id).length > 0 && <InspectionPhotoGrid caseId={caseId} inspectionId={record.id} photos={photosOfSupplement(s.id)} photoSrc={gridPhotoSrc} />}
                  </li>
                ))}
              </ul>
            )}
          </Flex>
        </section>
      )}
    </Flex>
  );
}
