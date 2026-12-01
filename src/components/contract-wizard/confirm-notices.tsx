'use client';

// 確認送簽步驟的提示（#261）。委託管理的精靈把這一步的所有提示合成一個提示框，租賃類沿用各自獨立的 Alert。
// 兩邊共用同一份送簽原因清單與標題，字串只有一個來源。

import { Flex, Typography } from 'antd';
import type { NoticeItem } from '@/components/ContractNotice';
import { CoOwnerConsentBody } from '@/components/ownership/CoOwnerConsentNotice';
import type { ConsentNotice } from '@/lib/ownership/consent-notice';
import { REVIEW_DELIVERY_TEXT } from '@/lib/labels/review-period-labels';

/** 送簽被擋時的提示標題。 */
export const SEND_BLOCK_TITLE = '目前無法送簽，請先處理下列事項';

/** 送簽原因清單，逐條列出。 */
export function SendReasonList({ reasons }: { reasons: readonly string[] }) {
  return (
    <Flex vertical gap={4}>
      {reasons.map((reason) => (
        <Typography.Text key={reason}>・{reason}</Typography.Text>
      ))}
    </Flex>
  );
}

export interface ConfirmNoticeInput {
  /** 擋下一步或送簽失敗的原因。 */
  stepError: string | null;
  sendReasons: readonly string[];
  consentNotice: ConsentNotice | null;
  /** 草稿內容改動，交付日被清空。 */
  reviewCleared: boolean;
  renewalNotices: ReadonlyArray<{ seatRuleId: string; message: string }>;
  /** 簽署順序的標題與說明。 */
  sequence: { title: string; body: string };
}

/** 確認送簽步驟的提示項目，嚴重的在前：失敗原因、送簽原因、共有人同意、交付日被清空、換證期限，最後是簽署順序。 */
export function confirmNoticeItems(input: ConfirmNoticeInput): NoticeItem[] {
  return [
    ...(input.stepError ? [{ key: 'step-error', type: 'error' as const, title: input.stepError, body: null }] : []),
    ...(input.sendReasons.length > 0
      ? [{ key: 'send-reasons', type: 'error' as const, title: SEND_BLOCK_TITLE, body: <SendReasonList reasons={input.sendReasons} /> }]
      : []),
    ...(input.consentNotice
      ? [{ key: 'consent', type: 'warning' as const, title: input.consentNotice.title, body: <CoOwnerConsentBody notice={input.consentNotice} /> }]
      : []),
    ...(input.reviewCleared ? [{ key: 'review-cleared', type: 'warning' as const, title: REVIEW_DELIVERY_TEXT.cleared, body: null }] : []),
    ...input.renewalNotices.map((notice) => ({
      key: `renewal-${notice.seatRuleId}`,
      type: 'warning' as const,
      title: '換證期限將到',
      body: `${notice.message}。換證窗口內仍可送簽。`,
    })),
    { key: 'sequence', type: 'info' as const, title: input.sequence.title, body: input.sequence.body },
  ];
}
