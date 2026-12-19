'use client';

import { useCallback, useEffect, useState } from 'react';
import { Typography } from 'antd';
import SignLinkControl from '@/components/SignLinkControl';
import type { InspectionCertificateView } from '@/lib/inspection-certificates/types';
import { CERTIFICATE_TEXT } from '@/lib/labels/certificate-labels';
import { copySignLink, type SignLinkOutcome } from '@/lib/sign-link/copy-sign-link';
import { getCertificateSignLink, getCertificateSigning, type CertificateSigningInfo } from './certificate-api';

// 點交證明送簽之後的簽署輔助（MIL-267），與合約頁的同名功能一致：「取得〈姓名〉的簽署連結」，email 沒收到時的備案。
// 按下後直接複製，畫面不顯示網址（#979），文字與複製行為在 @/lib/sign-link/copy-sign-link。
// 任何環境都是同一個畫面（#982）：沒有模擬簽署與模擬拒簽；沒有真實任務時，簽署模組回的錯誤照取得連結失敗的回饋顯示。
// 分兩層：useCertificateSigningAid 管網路與狀態，CertificateSigningAidView 只畫畫面，方便測試。

export type SigningInfoLoad = { status: 'loading' } | { status: 'unavailable' } | { status: 'ready'; info: CertificateSigningInfo };

export interface CertificateSigningAidState {
  info: SigningInfoLoad;
  /** 最近一次取得簽署連結的結果（不含網址）。當前簽署人改變後作廢。 */
  outcome: SignLinkOutcome | null;
  linkLoading: boolean;
  onFetchLink: () => void;
}

/**
 * 簽署輔助的狀態。證明在簽署中而且使用者能寫入時才讀簽署進度，其他情況回 null。
 */
export function useCertificateSigningAid(
  caseId: string,
  inspectionId: string,
  certificate: InspectionCertificateView | null,
  canWrite: boolean,
): CertificateSigningAidState | null {
  const certId = canWrite && certificate?.state === 'signing' ? certificate.id : null;
  const [loaded, setLoaded] = useState<{ certId: string; load: SigningInfoLoad } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [linkState, setLinkState] = useState<{ key: string; outcome: SignLinkOutcome; keep: boolean } | null>(null);
  const [linkLoading, setLinkLoading] = useState(false);

  useEffect(() => {
    if (!certId) return;
    let stale = false;
    void getCertificateSigning(caseId, inspectionId, certId).then((result) => {
      if (stale) return;
      setLoaded({ certId, load: result.ok ? { status: 'ready', info: result.data } : { status: 'unavailable' } });
    });
    return () => {
      stale = true;
    };
  }, [caseId, inspectionId, certId, refresh]);

  const info: SigningInfoLoad = loaded?.certId === certId && loaded.load ? loaded.load : { status: 'loading' };
  // 連結屬於當時的簽署人。簽署人改變（有人簽完）後，舊連結不再顯示
  const signerKey = certId && info.status === 'ready' ? `${certId}|${info.info.currentSigner?.role ?? ''}|${info.info.pendingCount}` : null;
  const outcome = linkState && (linkState.keep || linkState.key === signerKey) ? linkState.outcome : null;

  const signerName = info.status === 'ready' ? (info.info.currentSigner?.name ?? null) : null;

  // 必須在點擊事件裡同步呼叫 copySignLink（Safari 的剪貼簿規則），所以這裡不得先 await 任何東西
  const onFetchLink = useCallback(async () => {
    if (!certId || !signerKey) return;
    setLinkLoading(true);
    setLinkState(null); // 先清掉舊結果，連按兩次的結果才讀得出來
    const result = await copySignLink(async () => {
      const r = await getCertificateSignLink(caseId, inspectionId, certId);
      return r.ok ? { ok: true, data: { name: r.data.name, signLink: r.data.signLink } } : { ok: false, message: r.message };
    });
    setLinkLoading(false);
    // API 回的姓名和按鈕上的不同：簽署人已換人，重新讀簽署進度讓按鈕更新（#989）。回饋仍留著，直到下一次按下
    const changed = result.kind !== 'fetch_failed' && result.name !== signerName;
    setLinkState({ key: signerKey, outcome: result, keep: changed });
    if (changed) setRefresh((n) => n + 1);
  }, [caseId, inspectionId, certId, signerKey, signerName]);

  if (!certId) return null;
  return { info, outcome, linkLoading, onFetchLink: () => void onFetchLink() };
}

export interface CertificateSigningAidViewProps {
  state: CertificateSigningAidState;
}

/** 簽署輔助的畫面。讀取中與沒有當前簽署人時不畫任何東西。 */
export function CertificateSigningAidView({ state }: CertificateSigningAidViewProps) {
  const { info } = state;
  if (info.status === 'loading') return null;
  if (info.status === 'unavailable') return <Typography.Text type="secondary">{CERTIFICATE_TEXT.signingUnavailable}</Typography.Text>;
  const { currentSigner } = info.info;
  if (!currentSigner) return null;
  return <SignLinkControl signerName={currentSigner.name} outcome={state.outcome} loading={state.linkLoading} onFetch={state.onFetchLink} />;
}
