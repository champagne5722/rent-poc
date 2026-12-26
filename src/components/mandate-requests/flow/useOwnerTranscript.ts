'use client';

import { useCallback, useEffect, useState } from 'react';
import { fetchOwnership } from '@/lib/ownership/transcript-client';
import type { OwnerRequestStep, PropertyOwnership, RegistrationStep } from '@/lib/types';

// 步驟 1 的謄本入口的資料（MIL-224 決定 3、#1538）。舊的後台區塊與屋主連結頁的官方版畫面共用，這裡沒有畫面元件。
// 資料用 GET /api/properties/[id]/ownership 讀，id 是屋主剛確認的租賃單位所在的物件列。

/** 申請走到哪一步，對應物件的登錄申請子狀態。 */
export const REGISTRATION_STEP: Partial<Record<OwnerRequestStep, RegistrationStep>> = {
  confirmed_awaiting_transcript: 'awaiting_transcript',
  under_review: 'under_review',
  not_passed: 'failed',
};

export function useOwnerTranscript(propertyId: string) {
  const [ownership, setOwnership] = useState<PropertyOwnership | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const next = await fetchOwnership(propertyId);
    if (next) {
      setOwnership(next);
      setFailed(false);
    } else {
      setFailed(true);
    }
  }, [propertyId]);

  useEffect(() => {
    let cancelled = false;
    void fetchOwnership(propertyId).then((next) => {
      if (cancelled) return;
      setOwnership(next);
      setFailed(next === null);
    });
    return () => {
      cancelled = true;
    };
  }, [propertyId]);

  return { ownership, failed, reload: load };
}
