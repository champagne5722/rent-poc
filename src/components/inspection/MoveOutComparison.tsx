'use client';

import { Flex, Tag, Typography } from 'antd';
import type { MoveOutComparison as MoveOutComparisonData } from '@/lib/inspection-records/types';
import type { RowDiff } from '@/lib/tenancy-records/compare';
import {
  COMPARISON_METER_LABELS,
  COMPARISON_ROW_LABELS,
  COMPARISON_ROW_TAG_COLORS,
  METER_SHORT_LABELS,
  MOVE_OUT_TEXT,
} from '@/lib/labels/inspection-labels';
import { deltaText, meterReading } from './move-out-view';
import styles from './inspection.module.css';

// 退租點交與入住點交的逐列對照（MIL-136 畫面段）。草稿與唯讀都顯示。
// 只描述差異：每列入住時與退租時的狀態，度數的入住、退租與差值。
// 不寫誰該負責，不寫扣多少，也不評論差異是否合理。
// 基準是合約附件時沒有入住的狀態：只顯示退租時的狀態，度數寫「無入住度數可比」。

export interface MoveOutComparisonProps {
  /** 區塊標題的 id 前綴，讓 aria-labelledby 在同一頁不重複。 */
  idPrefix: string;
  data: MoveOutComparisonData;
  /** 草稿時加一句說明：對照的是已儲存的內容。 */
  draft?: boolean;
}

const stateText = (text: string): string => (text === '' ? MOVE_OUT_TEXT.comparisonUnfilled : text);

export default function MoveOutComparison({ idPrefix, data, draft = false }: MoveOutComparisonProps) {
  const { comparison, baseline } = data;
  const annex = baseline === 'contract_annex';
  const titleId = `${idPrefix}-comparison-title`;

  return (
    <section aria-labelledby={titleId}>
      <Flex vertical gap="small">
        <h3 id={titleId} className="type-section-title">
          {MOVE_OUT_TEXT.comparisonTitle}
        </h3>
        {annex && <Typography.Text type="secondary">{MOVE_OUT_TEXT.comparisonAnnexNote}</Typography.Text>}
        {draft && (
          <Typography.Text type="secondary" className="type-caption">
            {MOVE_OUT_TEXT.comparisonDraftNote}
          </Typography.Text>
        )}

        {comparison.rows.length === 0 ? (
          <Typography.Text type="secondary">{MOVE_OUT_TEXT.comparisonEmpty}</Typography.Text>
        ) : (
          <>
            {!annex && <Typography.Text type="secondary">{MOVE_OUT_TEXT.comparisonCounts(comparison.counts)}</Typography.Text>}
            <ul className={styles.compareList} aria-label={MOVE_OUT_TEXT.comparisonTitle}>
              {comparison.rows.map((row) => (
                <li key={`${row.kind}-${row.rowNo}`} className={styles.compareItem}>
                  <ComparisonRow row={row} annex={annex} />
                </li>
              ))}
            </ul>
          </>
        )}

        <h4 className={`${styles.compareSubtitle} type-body`}>{MOVE_OUT_TEXT.comparisonMeters}</h4>
        <ul className={styles.compareList} aria-label={MOVE_OUT_TEXT.comparisonMeters}>
          {comparison.meters.map((meter) => (
            <li key={meter.meter} className={styles.compareItem}>
              <div className={styles.compareName}>
                <strong>{METER_SHORT_LABELS[meter.meter]}</strong>
                <Tag>{COMPARISON_METER_LABELS[meter.status]}</Tag>
              </div>
              {!annex && (
                <Typography.Text>
                  {MOVE_OUT_TEXT.comparisonMoveIn}：{meterReading(meter.moveIn)}
                </Typography.Text>
              )}
              <Typography.Text>
                {MOVE_OUT_TEXT.comparisonMoveOut}：{meterReading(meter.moveOut)}
              </Typography.Text>
              {meter.delta !== null && meter.status !== 'same' && (
                <Typography.Text type="secondary">
                  {MOVE_OUT_TEXT.comparisonDelta}：{deltaText(meter.delta)}
                </Typography.Text>
              )}
            </li>
          ))}
        </ul>
      </Flex>
    </section>
  );
}

function ComparisonRow({ row, annex }: { row: RowDiff; annex: boolean }) {
  // 合約附件沒有入住的狀態，每列只顯示退租時的狀態，不標「有變動」
  if (annex) {
    const to = row.kind === 'changed' ? row.to : row.kind === 'missing' ? '' : row.condition;
    return (
      <>
        <div className={styles.compareName}>
          <strong>{row.name}</strong>
        </div>
        <Typography.Text>
          {MOVE_OUT_TEXT.comparisonMoveOut}：{stateText(to)}
        </Typography.Text>
      </>
    );
  }
  return (
    <>
      <div className={styles.compareName}>
        <strong>{row.name}</strong>
        <Tag color={COMPARISON_ROW_TAG_COLORS[row.kind]}>{COMPARISON_ROW_LABELS[row.kind]}</Tag>
      </div>
      {row.kind === 'unchanged' && (
        <Typography.Text>
          {MOVE_OUT_TEXT.comparisonMoveIn}與{MOVE_OUT_TEXT.comparisonMoveOut}：{stateText(row.condition)}
        </Typography.Text>
      )}
      {row.kind === 'changed' && (
        <>
          <Typography.Text>
            {MOVE_OUT_TEXT.comparisonMoveIn}：{stateText(row.from)}
          </Typography.Text>
          <Typography.Text>
            {MOVE_OUT_TEXT.comparisonMoveOut}：{stateText(row.to)}
          </Typography.Text>
        </>
      )}
      {row.kind === 'added' && (
        <>
          <Typography.Text type="secondary">{MOVE_OUT_TEXT.comparisonRowAdded}</Typography.Text>
          <Typography.Text>
            {MOVE_OUT_TEXT.comparisonMoveOut}：{stateText(row.condition)}
          </Typography.Text>
        </>
      )}
      {row.kind === 'missing' && (
        <>
          <Typography.Text>
            {MOVE_OUT_TEXT.comparisonMoveIn}：{stateText(row.condition)}
          </Typography.Text>
          <Typography.Text type="secondary">{MOVE_OUT_TEXT.comparisonRowMissing}</Typography.Text>
        </>
      )}
    </>
  );
}
