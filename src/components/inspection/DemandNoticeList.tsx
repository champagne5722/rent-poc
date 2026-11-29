'use client';

import { Flex, Typography } from 'antd';
import { formatTaipei } from '@/lib/case-display';
import type { InspectionDemandNotice } from '@/lib/inspection-records/types';
import { DEMAND_METHOD_LABELS, MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';
import styles from './inspection.module.css';

// 退租點交的催告紀錄（MIL-136 畫面段）。由早到晚。只增不改，沒有編輯與刪除。
// 催告日、所定期限與內容是出租人的自述。這裡不評論期限是否相當，也不顯示建議的天數。

/** 催告的唯讀欄位。承租人端沒有記錄人姓名，業者端有。 */
export type ReadableNotice = Omit<InspectionDemandNotice, 'recordedByName'> & { recordedByName?: string };

export interface DemandNoticeListProps {
  notices: readonly ReadableNotice[];
  /** 列表上方的標題 id，讓區塊的 aria-labelledby 指到它。 */
  titleId: string;
}

export default function DemandNoticeList({ notices, titleId }: DemandNoticeListProps) {
  return (
    <Flex vertical gap="small">
      <h3 id={titleId} className="type-section-title">
        {MOVE_OUT_TEXT.demandTitle}
      </h3>
      {notices.length === 0 ? (
        <Typography.Text type="secondary">{MOVE_OUT_TEXT.demandEmpty}</Typography.Text>
      ) : (
        <>
          <Typography.Text>{MOVE_OUT_TEXT.demandUnmet}</Typography.Text>
          <Typography.Text type="secondary" className="type-caption">
            {MOVE_OUT_TEXT.demandOnly}
          </Typography.Text>
          <ul className={styles.noticeList}>
            {notices.map((notice) => (
              <li key={notice.id} className={styles.noticeItem}>
                <div className={styles.noticeMeta}>
                  <span>
                    {MOVE_OUT_TEXT.demandNoticedLabel}：{notice.noticedOn}
                  </span>
                  <span>
                    {MOVE_OUT_TEXT.demandDeadlineLabel}：{notice.deadlineOn}
                  </span>
                  <span>
                    {MOVE_OUT_TEXT.demandMethodLabel}：{DEMAND_METHOD_LABELS[notice.method]}
                  </span>
                </div>
                <p className={styles.supplementBody}>{notice.content}</p>
                <Typography.Text type="secondary" className="type-caption">
                  {notice.recordedByName ? `${MOVE_OUT_TEXT.demandRecordedBy}：${notice.recordedByName}，` : ''}
                  {formatTaipei(notice.createdAt)}
                </Typography.Text>
              </li>
            ))}
          </ul>
        </>
      )}
    </Flex>
  );
}
