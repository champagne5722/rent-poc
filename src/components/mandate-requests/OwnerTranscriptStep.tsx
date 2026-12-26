'use client';

import { Alert, Skeleton } from 'antd';
import OwnershipPanel from '@/components/OwnershipPanel';
import CardNote from '@/components/page/CardNote';
import SettingsSection from '@/components/page/SettingsSection';
import type { OwnerRequestStep } from '@/lib/types';
import { REGISTRATION_STEP, useOwnerTranscript } from './flow/useOwnerTranscript';
import styles from './mandate-requests.module.css';

// 步驟 1 的謄本上傳入口（MIL-224 畫面段，決定 3）。重用物件頁的 OwnershipPanel：個資告知、同意、上傳與核對結果都是同一份。
// 資料用 GET /api/properties/[id]/ownership 讀，id 是屋主剛確認的租賃單位所在的物件列。
// 送件成功或同意告知之後，先更新自己，再通知父層重讀申請與選單（進度會變成「平台核對」）。

export interface OwnerTranscriptStepProps {
  propertyId: string;
  /** 申請走到哪一步。決定謄本區塊的標籤。 */
  step: OwnerRequestStep;
  /** 送件成功或狀態改變後呼叫，父層重讀申請與選單。 */
  onChanged: () => void;
}

/** 物件成立的條件，放在上傳控制項之前。含法律效果，原文不改。 */
const TRANSCRIPT_NOTE = '上傳第二類謄本，平台核對後，物件才會成立。';

export default function OwnerTranscriptStep({ propertyId, step, onChanged }: OwnerTranscriptStepProps) {
  // 資料的讀取在 flow/useOwnerTranscript.ts，屋主連結頁的官方版畫面共用同一份
  const { ownership, failed, reload } = useOwnerTranscript(propertyId);

  return (
    <SettingsSection title="謄本">
      <CardNote>{TRANSCRIPT_NOTE}</CardNote>
      {ownership ? (
        <OwnershipPanel
          ownership={ownership}
          archived={false}
          registrationStep={REGISTRATION_STEP[step]}
          buttonClassName={styles.touchTarget}
          onChanged={() => {
            void reload();
            onChanged();
          }}
        />
      ) : failed ? (
        <Alert type="error" showIcon title="謄本的狀態讀取失敗。請重新整理頁面。" />
      ) : (
        <Skeleton active aria-busy="true" aria-label="正在讀取謄本的狀態" />
      )}
    </SettingsSection>
  );
}
