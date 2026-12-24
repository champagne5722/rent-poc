'use client';

import { useEffect, useState } from 'react';
import type { RequestLite } from '@/lib/case-create/businesses';
import type { AssetCaseFacts, CreateCaseData } from '@/lib/case-create/dialog-state';
import { assetChoices, type AssetChoice, type PropertyGroupLite } from '@/lib/case-create/submit';

// 新增案件對話框要讀的資料（#946 到 #948、#1255；#1392 從 CreateCaseDialog 抽出，案件列表的對話框與資產頁的對話框共用）：
// 自己的資產、已接受的申請，以及選了資產之後這件資產在伺服端看到的事（能建哪些案件、角色、使用者能排除的原因）。
// 怎麼組成畫面在 lib/case-create/dialog-state.ts，這裡只讀資料。

export function useCreateCaseData({ open, hasFixedAsset, targetId }: { open: boolean; hasFixedAsset: boolean; targetId: string }) {
  const [choices, setChoices] = useState<AssetChoice[] | null>(null);
  const [requests, setRequests] = useState<RequestLite[] | null>(null);
  const [requestsFailed, setRequestsFailed] = useState(false);
  const [choicesError, setChoicesError] = useState<string | null>(null);
  // 資產清單讀失敗時不記住：下次打開再讀一次
  const [choicesFailed, setChoicesFailed] = useState(false);
  const [assetFacts, setAssetFacts] = useState<AssetCaseFacts | null>(null);
  // 讀這件資產的資料失敗後重試：改變它就重讀
  const [factsTry, setFactsTry] = useState(0);

  // 資產清單：要選資產，或要用租賃單位對照包租申請時讀
  useEffect(() => {
    if (!open || choices !== null) return;
    let cancelled = false;
    fetch('/api/properties?group=object')
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { data?: PropertyGroupLite[]; error?: string };
        if (cancelled) return;
        if (!res.ok || !body.data) {
          if (!hasFixedAsset) setChoicesError(body.error ?? '載入資產失敗，請關閉後再試一次');
          setChoicesFailed(true);
          setChoices([]);
        } else setChoices(assetChoices(body.data));
      })
      .catch(() => {
        if (cancelled) return;
        if (!hasFixedAsset) setChoicesError('網路連線失敗，請檢查連線後再試');
        setChoicesFailed(true);
        setChoices([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, hasFixedAsset, choices]);

  // 申請清單：每次打開重讀，申請可能剛被接受。讀不到時當作沒有申請，租賃仍能建立
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch('/api/mandate-requests')
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { data?: RequestLite[] };
        if (cancelled) return;
        setRequestsFailed(!(res.ok && Array.isArray(body.data)));
        setRequests(res.ok && Array.isArray(body.data) ? body.data : []);
      })
      .catch(() => {
        if (cancelled) return;
        setRequestsFailed(true);
        setRequests([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // 伺服端說這件資產能建哪些案件，轉租的原因靠它
  useEffect(() => {
    if (!open || !targetId) return;
    let cancelled = false;
    fetch(`/api/properties/${encodeURIComponent(targetId)}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { data?: { available_case_kinds?: string[]; host_role?: 'owner' | 'practice'; case_blocks?: AssetCaseFacts['caseBlocks'] } };
        if (cancelled) return;
        // HTTP 錯誤也是讀取失敗：不能當成「這件資產沒有能建的案件」（#1255）
        setAssetFacts(res.ok ? { id: targetId, availableKinds: body.data?.available_case_kinds ?? [], hostRole: body.data?.host_role, caseBlocks: body.data?.case_blocks } : { id: targetId, availableKinds: [], failed: true });
      })
      .catch(() => {
        if (!cancelled) setAssetFacts({ id: targetId, availableKinds: [], failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [open, targetId, factsTry]);

  const data: Pick<CreateCaseData, 'choices' | 'choicesError' | 'requests' | 'requestsFailed' | 'assetFacts'> = { choices, choicesError, requests, requestsFailed, assetFacts };
  return {
    data,
    /** 重讀這件資產的資料。 */
    retryFacts: () => {
      setAssetFacts(null);
      setFactsTry((n) => n + 1);
    },
    /** 關上時呼叫：下次打開重讀申請與這件資產能建的種類，不用舊資料；資產清單讀失敗過也重讀。 */
    reset: () => {
      setChoicesError(null);
      setRequests(null);
      setAssetFacts(null);
      if (choicesFailed) {
        setChoices(null);
        setChoicesFailed(false);
      }
    },
  };
}
