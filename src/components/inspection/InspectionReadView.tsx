'use client';

import { Alert, Descriptions, Flex, Tag, Typography } from 'antd';
import { formatTaipei } from '@/lib/case-display';
import type { CaseMemberRecord } from '@/lib/case-store/types';
import type { InspectionPhoto, InspectionView } from '@/lib/inspection-records/types';
import {
  INSPECTION_STATE_LABELS,
  INSPECTION_STATE_TAG_COLORS,
  INSPECTION_TEXT,
  METER_FIELD_LABELS,
  SUPPLEMENT_SIDE_LABELS,
  SUPPLEMENT_STANCE_LABELS,
} from '@/lib/labels/inspection-labels';
import { CASE_MEMBER_RELATION_LABELS } from '@/lib/labels/case-labels';
import { REPAIR_RESPONSIBILITY_LABELS } from '@/lib/types';
import { tenantConfirmationRows } from './confirmation-status';
import InspectionPhotoGrid from './InspectionPhotoGrid';
import styles from './inspection.module.css';

// 已送出與已確認的點交紀錄，唯讀顯示（MIL-135 畫面段）：內容、照片、承租人的確認、補充紀錄。
// 承租人不上線時只寫「等待承租人確認」。這裡沒有代為確認的按鈕，也沒有任何自動確認的說法。
// 補充紀錄的列表同時放出租人與承租人的，每筆標明是哪一方，不同意另外標出。

export interface InspectionReadViewProps {
  caseId: string;
  view: InspectionView;
  members: readonly Pick<CaseMemberRecord, 'partyId' | 'displayName' | 'relation' | 'validUntil'>[];
}

const meterText = (value: number | null): string => (value === null ? '未填' : `${value} 度`);

export default function InspectionReadView({ caseId, view, members }: InspectionReadViewProps) {
  const { record, photos, supplements, confirmations, progress } = view;
  const recordPhotos = photos.filter((p) => p.supplementId === null);
  const photosOfSupplement = (supplementId: string): InspectionPhoto[] => photos.filter((p) => p.supplementId === supplementId);
  const tenants = tenantConfirmationRows(members, confirmations);

  return (
    <Flex vertical gap="large">
      <Flex align="center" gap="small" wrap>
        <Tag color={INSPECTION_STATE_TAG_COLORS[record.state]}>{INSPECTION_STATE_LABELS[record.state]}</Tag>
        {record.submittedAt && <Typography.Text type="secondary">送出時間：{formatTaipei(record.submittedAt)}</Typography.Text>}
        {record.confirmedAt && <Typography.Text type="secondary">確認時間：{formatTaipei(record.confirmedAt)}</Typography.Text>}
      </Flex>

      {record.state === 'pending_lessee_confirmation' && (
        <Alert type="info" showIcon title={INSPECTION_TEXT.waitingTitle} description={INSPECTION_TEXT.waitingDetail} />
      )}
      {record.state === 'confirmed' && <Alert type="success" showIcon title={INSPECTION_TEXT.confirmedTitle} description={INSPECTION_TEXT.confirmedDetail} />}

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

      <section aria-labelledby={`${record.id}-photos-title`}>
        <Flex vertical gap="small">
          <h3 id={`${record.id}-photos-title`} className="type-section-title">
            {INSPECTION_TEXT.photosTitle}
          </h3>
          <InspectionPhotoGrid caseId={caseId} inspectionId={record.id} photos={recordPhotos} rows={record.rows} />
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
                <li key={t.partyId}>
                  <Flex align="center" gap="small" wrap>
                    <Typography.Text>
                      {t.name}（{CASE_MEMBER_RELATION_LABELS[t.relation]}）
                    </Typography.Text>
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
                    {photosOfSupplement(s.id).length > 0 && <InspectionPhotoGrid caseId={caseId} inspectionId={record.id} photos={photosOfSupplement(s.id)} />}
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
