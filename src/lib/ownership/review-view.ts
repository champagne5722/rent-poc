// 審核台出租權源與修正建號項目的核對頁：頂端的「下一步」與要顯示的區塊（MIL-201、MIL-219、MIL-225）。
// 純函式，沒有 I/O，前端與伺服器端都能匯入。其餘種類的項目用 practice-entities/desk-next-step.ts。
// 只給平台營運者的畫面用：待處理（held）的說明，登錄的一方看不到（ADR-0028 決議 1）。

import type { DeskNextStep } from '../practice-entities/desk-next-step';
import { formatWaiting } from '../practice-entities/display';
import { statusPresentation } from '../status-presentation';
import type { AnchorRekeyReview, OwnershipConflictView } from '../types';
import type { OwnershipReviewDetail } from './desk';
import { HELD_MESSAGE } from './messages';
import { REKEY_NEXT_STEP, rekeyResolution } from './rekey-display';
import { ownershipItemStatus } from './review-status';

type ReviewItem = Pick<OwnershipReviewDetail['item'], 'type' | 'status' | 'resolution' | 'waitingBusinessMs' | 'overdue' | 'held'>;

export interface OwnershipNextStepInput {
  item: ReviewItem;
  /** 項目有謄本送件。 */
  hasSubmission: boolean;
  /** 修正建號項目的內容。其他種類，或讀不到時是 null。 */
  rekey: Pick<AnchorRekeyReview, 'has_transcript' | 'blocker' | 'blocker_message'> | null;
}

const waitingText = (item: ReviewItem): string => `等待時間：${formatWaiting(item.waitingBusinessMs)}（只算週一到週五）。目標是 1 個工作日內完成核對。`;

/** 修正建號項目的下一步。 */
function rekeyNextStep({ item, rekey }: OwnershipNextStepInput): Omit<DeskNextStep, 'tone'> {
  if (item.status !== 'open') return REKEY_NEXT_STEP[rekeyResolution(item.resolution)];
  if (!rekey) return { ...REKEY_NEXT_STEP.review, detail: '讀不到這個項目的內容。請重新整理頁面。' };
  if (!rekey.has_transcript) return REKEY_NEXT_STEP.awaitingTranscript;
  if (rekey.blocker) return { ...REKEY_NEXT_STEP.rejectOnly, detail: rekey.blocker_message ?? '核准被擋下，只能駁回。' };
  return { ...REKEY_NEXT_STEP.review, detail: waitingText(item) };
}

function leasingNextStep({ item, hasSubmission }: OwnershipNextStepInput): Omit<DeskNextStep, 'tone'> {
  if (!hasSubmission) return { headline: '這個項目沒有謄本送件', owner: '平台營運者', detail: '項目沒有送件資料，無法在這裡核對。' };
  switch (ownershipItemStatus(item)) {
    case 'pending':
    case 'overdue':
      return { headline: '核對謄本與登錄資料', owner: '平台營運者', detail: waitingText(item) };
    case 'held':
      return { headline: '個別聯絡雙方後處理', owner: '平台營運者', detail: HELD_MESSAGE };
    case 'verified':
      return { headline: '已通過核對', owner: '平台營運者', detail: '物件對外狀態是「已核對」，登錄的一方已收到站內通知。' };
    case 'failed':
      return { headline: '核對未通過，等待登錄的一方補件', owner: '登錄的一方', detail: '登錄的一方已收到站內通知，補件後會有新的項目。' };
    case 'superseded':
      return { headline: '項目已被新的項目取代', owner: '平台營運者', detail: '不需要處理。' };
  }
}

/** 核對頁頂端的「下一步」。色調跟著項目的狀態標籤。 */
export function ownershipNextStep(input: OwnershipNextStepInput): DeskNextStep {
  const step = input.item.type === 'anchor_rekey' ? rekeyNextStep(input) : leasingNextStep(input);
  return { ...step, tone: statusPresentation('ownershipItem', ownershipItemStatus(input.item)).tone };
}

export interface OwnershipReviewBlocks {
  /** 判定表單。 */
  decisionForm: boolean;
  /** 判定結果，唯讀。 */
  result: boolean;
  /** 所有權部，唯讀。停在待處理時是暫存的草稿，已結案時是記下的內容。 */
  roster: boolean;
}

/**
 * 有謄本送件的出租權源項目，核對頁要顯示哪些區塊。矛盾個案有就顯示，不在這裡判斷。
 * 個案開著時，所有權部的草稿在個案的比對裡，這裡不重複。
 */
export function ownershipReviewBlocks(input: {
  status: ReviewItem['status'];
  held: boolean;
  /** 沒有個案時是 null。 */
  conflictStatus: OwnershipConflictView['status'] | null;
  hasRoster: boolean;
}): OwnershipReviewBlocks {
  const open = input.status === 'open';
  return {
    decisionForm: open && !input.held && input.conflictStatus === null,
    result: !open,
    roster: input.hasRoster && input.conflictStatus !== 'open' && (input.held || !open),
  };
}
