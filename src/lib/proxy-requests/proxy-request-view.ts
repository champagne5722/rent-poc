// 代辦申請業者端畫面的純函式（MIL-258 畫面段甲）：階段標籤、下一步、能做的動作、連結位址。沒有 I/O。
// 判斷只用 API 回傳的 stage、status、link_revoked、has_transcript。不推測屋主有沒有開過連結（ADR-0033）。
// 階段的名稱與核對未通過的下一步取自 stage.ts，不另寫一份。

import { PROXY_REQUEST_TEXT as T } from '@/lib/labels/proxy-request-labels';
import { PROXY_CHECK_FAILED_NEXT_STEP, PROXY_STAGE_LABEL } from '@/lib/proxy-requests/stage';
import type { ProxyRequestView } from '@/lib/proxy-requests/repository';
import { statusPresentation, type StatusTone } from '@/lib/status-presentation';
import type { NextStepView } from '@/lib/mandate-requests/view';

export type { ProxyRequestView };

/** 一份代辦申請在畫面上的顯示狀態。 */
export type ProxyDisplay =
  /** 待屋主確認，連結還能用或能重發 */
  | 'awaiting_owner'
  /** 連結已失效（申請已是 expired）。代填資料已清除，出口是重新建立 */
  | 'expired'
  | 'checking'
  | 'check_failed'
  | 'submitted';

/** 申請本身已失效時，不管階段是哪一個，畫面都當成失效。 */
export function proxyDisplay(view: Pick<ProxyRequestView, 'stage' | 'status'>): ProxyDisplay {
  if (view.status === 'expired') return 'expired';
  return view.stage;
}

/** 標籤的文字與色調。已送出之後沿用申請本身的狀態名稱（已接受、未接受等）。 */
export function proxyTag(view: Pick<ProxyRequestView, 'stage' | 'status' | 'stage_label'>): { label: string; tone: StatusTone } {
  const display = proxyDisplay(view);
  if (display === 'expired' || display === 'submitted') return statusPresentation('mandateRequest', view.status);
  if (display === 'check_failed') return { label: PROXY_STAGE_LABEL.check_failed, tone: 'warning' };
  return { label: PROXY_STAGE_LABEL[display], tone: 'progress' };
}

/** 連結還能作廢、重發、補傳謄本的狀態：待屋主確認，而且申請沒有失效。 */
export function proxyLinkIsOpen(view: Pick<ProxyRequestView, 'stage' | 'status'>): boolean {
  return proxyDisplay(view) === 'awaiting_owner' && view.status === 'pending_owner';
}

export interface ProxyActions {
  /** 還沒代傳謄本時，顯示傳謄本的表單 */
  upload: boolean;
  /** 重發連結。沒有謄本時連結無效，所以要先傳謄本 */
  reissue: boolean;
  /** 作廢連結。還沒有謄本時連結從未顯示，已作廢時不再顯示 */
  revoke: boolean;
  /** 核對未通過或已失效時的出口：重新建立 */
  recreate: boolean;
  /** 已送出之後，接受與建案件走一般申請的詳情頁 */
  openRequest: boolean;
  /** 屋主確認了但沒填戶籍地址、通訊地址與聯絡電話（舊申請），而且申請仍然開著：請屋主補填（MIL-265） */
  contact: boolean;
}

/**
 * 要不要請屋主補填戶籍地址、通訊地址與聯絡電話：屋主確認過、而且真的缺這三項、申請仍然開著（owner_contact 是 missing）。
 * 進度頁的動作（proxyActions 的 contact）與申請列表的連結（proxyContactListHref）用這個函式，條件只寫在這裡（#1579）。
 * 列表與單筆讀取都帶 owner_contact；沒有值時（例如測試資料）當成不缺。
 */
export function proxyNeedsOwnerContact(view: Pick<ProxyRequestView, 'owner_contact'>): boolean {
  return view.owner_contact === 'missing';
}

export function proxyActions(view: Pick<ProxyRequestView, 'stage' | 'status' | 'link_revoked' | 'has_transcript' | 'owner_contact'>): ProxyActions {
  const open = proxyLinkIsOpen(view);
  const display = proxyDisplay(view);
  return {
    upload: open && !view.has_transcript,
    reissue: open && view.has_transcript,
    revoke: open && view.has_transcript && !view.link_revoked,
    recreate: display === 'check_failed' || display === 'expired',
    openRequest: display === 'submitted',
    contact: proxyNeedsOwnerContact(view),
  };
}

/** 「下一步」區塊的內容。 */
export function proxyNextStep(view: Pick<ProxyRequestView, 'stage' | 'status' | 'link_revoked' | 'has_transcript' | 'next_step'>): NextStepView {
  const display = proxyDisplay(view);
  switch (display) {
    case 'awaiting_owner':
      if (!view.has_transcript) return { headline: T.nextNoTranscriptHeadline, owner: T.ownerPractice, detail: T.nextNoTranscriptDetail, tone: 'warning' };
      if (view.link_revoked) return { headline: T.nextRevokedHeadline, owner: T.ownerPractice, detail: T.nextRevokedDetail, tone: 'warning' };
      return { headline: T.nextAwaitingHeadline, owner: T.ownerPractice, detail: T.nextAwaitingDetail, tone: 'progress' };
    case 'checking':
      return { headline: T.nextCheckingHeadline, owner: T.ownerPlatform, detail: T.nextCheckingDetail, tone: 'progress' };
    case 'check_failed':
      return { headline: T.nextCheckFailedHeadline, owner: T.ownerPractice, detail: view.next_step ?? PROXY_CHECK_FAILED_NEXT_STEP, tone: 'warning' };
    case 'submitted':
      return { headline: T.nextSubmittedHeadline, owner: T.ownerPractice, detail: T.nextSubmittedDetail, tone: 'success' };
    case 'expired':
      return { headline: T.nextExpiredHeadline, owner: T.ownerPractice, detail: T.nextExpiredDetail, tone: 'warning' };
  }
}

/**
 * 列表與進度頁互相連結的目的地。已送出之後走一般申請的詳情頁（接受、建案件），其餘走代辦申請的進度頁。
 * 已失效的申請沒有後續動作，也看進度頁，頁面說明出口。
 */
export function proxyDetailHref(view: Pick<ProxyRequestView, 'id' | 'stage' | 'status'>): string {
  return proxyDisplay(view) === 'submitted' ? `/requests/${view.id}` : `/requests/proxy/${view.id}`;
}

/**
 * 申請列表上「補填」連結的目的地：進度頁是請屋主補填戶籍地址、通訊地址與聯絡電話的入口（MIL-265）。
 * 只在進度頁真的有補填動作時才有連結：條件與 proxyActions 的 contact 相同（proxyNeedsOwnerContact，#1579）。
 * 沒有這個連結時是 null。
 */
export function proxyContactListHref(view: Pick<ProxyRequestView, 'id' | 'owner_contact'>): string | null {
  return proxyNeedsOwnerContact(view) ? `/requests/proxy/${view.id}` : null;
}

export const PROXY_NEW_HREF = '/requests/proxy/new';
