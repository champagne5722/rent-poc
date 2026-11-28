'use client';

import { Steps, Typography } from 'antd';
import { OWNER_STEP_TITLES, type OwnerStepsView } from '@/lib/mandate-requests/owner-steps';
import styles from './mandate-requests.module.css';

// 屋主的三個步驟（MIL-224 畫面段）：登錄物件並交謄本、平台核對、送出申請。
// 連結頁與申請詳情共用。位置來自資料段的 progress（由 ownerSteps 轉成 view），這裡不判斷任何狀態。
// 手機優先：垂直排列，每一步一行說明。狀態用圖示加文字，不只靠顏色。
// 業者端不得使用這個元件，也不得讀 progress（ADR-0028 決議 1）。

export default function OwnerRequestSteps({ view }: { view: OwnerStepsView }) {
  const active = view.items.findIndex((item) => item.state === 'process' || item.state === 'error');
  const current = active === -1 ? view.items.length : active;
  return (
    <section aria-label="申請的步驟" className={styles.steps}>
      <Steps
        orientation="vertical"
        size="small"
        current={current}
        status={active === -1 ? 'finish' : view.items[active].state === 'error' ? 'error' : 'process'}
        items={view.items.map((item) => ({
          key: item.key,
          title: OWNER_STEP_TITLES[item.key],
          content: item.note ? <Typography.Text type="secondary">{item.note}</Typography.Text> : undefined,
          status: item.state,
        }))}
      />
    </section>
  );
}
