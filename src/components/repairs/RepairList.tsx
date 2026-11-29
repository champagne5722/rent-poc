'use client';

import type { ReactNode } from 'react';
import { Button, Tag } from 'antd';
import EmptyState from '@/components/page/EmptyState';
import ListTable from '@/components/page/ListTable';
import { REPAIR_FORWARDED_NOTE, REPAIR_TEXT, repairStateLabel, repairStateTagColor } from '@/lib/labels/repair-labels';
import type { RepairView } from '@/lib/repairs/types';
import { reporterText } from './RepairDetail';
import styles from './repairs.module.css';

// 修繕紀錄列表（MIL-133 畫面段）：新的在前（伺服器已排序）。桌面用 ListTable，窄螢幕用同一份資料的卡片列表。
// 兩份都在標記裡，用 CSS 在 48rem 切換，被隱藏的那份不進輔助技術。
// 「已轉知屋主」的紀錄用不同的標籤文字，並寫「業者只轉知，不處理修繕」。

const SUMMARY_CHARS = 60;

/** 內容摘要。超過字數時截斷並加刪節號。 */
export function summarize(text: string, max = SUMMARY_CHARS): string {
  const chars = [...text.trim().replace(/\s+/g, ' ')];
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max).join('')}…`;
}

/** 查看按鈕的可存取名稱，帶上對象（同一頁有多個同名按鈕）。 */
export const viewLabel = (view: RepairView): string => `${REPAIR_TEXT.viewButton}修繕紀錄：${summarize(view.record.description, 20)}`;

function StateCell({ view }: { view: RepairView }) {
  const { record } = view;
  return (
    <div className={styles.stateCell}>
      <Tag color={repairStateTagColor(record.kind, record.state)}>{repairStateLabel(record.kind, record.state)}</Tag>
      {record.kind === 'forwarded_to_owner' && <span className={`${styles.stateNote} type-caption`}>{REPAIR_FORWARDED_NOTE}</span>}
    </div>
  );
}

export interface RepairListProps {
  views: readonly RepairView[];
  /** 沒有任何紀錄時顯示的空狀態內容。 */
  emptyNode: ReactNode;
  onView: (view: RepairView) => void;
}

export default function RepairList({ views, emptyNode, onView }: RepairListProps) {
  if (views.length === 0) return <>{emptyNode}</>;
  return (
    <>
      <section className={styles.tableView} aria-label={REPAIR_TEXT.listTitle}>
        <ListTable<RepairView>
          table={{
            rowKey: (v) => v.record.id,
            dataSource: [...views],
            columns: [
              { title: REPAIR_TEXT.columnReportedOn, width: 110, render: (_, v) => v.record.reportedOn },
              { title: REPAIR_TEXT.columnReporter, width: 160, render: (_, v) => reporterText(v.record) },
              { title: REPAIR_TEXT.columnLocation, width: 120, render: (_, v) => (v.record.location.trim() === '' ? REPAIR_TEXT.noLocation : v.record.location) },
              { title: REPAIR_TEXT.columnDescription, render: (_, v) => summarize(v.record.description) },
              { title: REPAIR_TEXT.columnState, width: 160, render: (_, v) => <StateCell view={v} /> },
              {
                title: REPAIR_TEXT.columnAction,
                width: 80,
                render: (_, v) => (
                  <Button type="link" aria-label={viewLabel(v)} onClick={() => onView(v)}>
                    {REPAIR_TEXT.viewButton}
                  </Button>
                ),
              },
            ],
          }}
          emptyNode={<EmptyState description={REPAIR_TEXT.emptyTitle} />}
        />
      </section>
      <div className={styles.cardView}>
        <ul className={styles.cardList} aria-label={REPAIR_TEXT.listTitle}>
          {views.map((v) => (
            <li key={v.record.id} className={styles.card}>
              <div className={styles.cardHead}>
                <span className={`${styles.cardMeta} type-caption`}>{v.record.reportedOn}</span>
                <StateCell view={v} />
              </div>
              <p className={styles.summary}>{summarize(v.record.description)}</p>
              <span className={`${styles.cardMeta} type-caption`}>
                {reporterText(v.record)}
                {v.record.location.trim() !== '' ? `，${v.record.location}` : ''}
              </span>
              <div>
                <Button aria-label={viewLabel(v)} onClick={() => onView(v)}>
                  {REPAIR_TEXT.viewButton}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
