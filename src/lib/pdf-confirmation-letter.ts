// 一方出具的確認書的第一頁：本文、受文者，與固定在頁底的簽署欄。
// 包租契約書的附件二、附件三由出租人出具；轉租契約書的附件三由包租業出具（#1319）。
// 簽署欄固定在頁底，本文與後面的明細表多長都不影響簽名框的落點（pdf-layout.ts 的 statusAnnexStampBaseline）。

import type { SigningMethod } from './signing-module/provider';
import { blank } from './contract-clauses';
import { TERMS } from './labels';
import { repairAnnexSigningDateLine } from './master-lease-annex/repair';
import type { Writer } from './pdf';
import { ANNEX_TITLE_SIZE, BODY_SIZE, SIGN_ROW_GAP_AFTER, statusAnnexSignTop } from './pdf-layout';

export interface ConfirmationLetter {
  /** 「附件二」「附件三」。 */
  number: string;
  title: string;
  body: string;
  addressee: readonly [string, string];
  /** 簽署欄的日期句。包租契約書範本 v5 起由內容決定（#1315）；沒有時依簽署方式印 repairAnnexSigningDateLine。 */
  signingDateLine?: string;
  /** 出具的人的法定稱謂。沒有時是出租人。 */
  signerTitle?: string;
}

/** 畫在目前這一頁。呼叫端先換到新的一頁。 */
export function drawConfirmationLetter(w: Writer, letter: ConfirmationLetter, signerName: string, signingMethod: SigningMethod = 'online'): void {
  w.text(letter.number, BODY_SIZE, { gapAfter: 6 });
  w.center(letter.title, ANNEX_TITLE_SIZE, 16);
  w.text(letter.body, 12, { gapAfter: 14, strict: true });
  w.text(letter.addressee[0], 12, { indent: 48, gapAfter: 6 });
  w.text(letter.addressee[1], 12);

  w.y = statusAnnexSignTop();
  w.text(`${letter.signerTitle ?? TERMS.lessor}：${blank(signerName)}`, BODY_SIZE, { gapAfter: SIGN_ROW_GAP_AFTER });
  w.text(letter.signingDateLine ?? repairAnnexSigningDateLine(signingMethod), BODY_SIZE, { gapAfter: SIGN_ROW_GAP_AFTER });
  w.text('簽章：', BODY_SIZE);
}
