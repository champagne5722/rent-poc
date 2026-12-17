// 房屋委託租賃契約書的 PDF（#862）。頁序：封面（契約審閱權）、條文與三方基本資料、簽署欄、簽約注意事項。
// 簽署欄的印列順序是委託人、受託人、經紀人，和其他合約相同（甲方、乙方、執業人員），
// 所以簽名框的落點由 pdf-layout.ts 的 signatureBlockLayout 推得。範本的順序是受託人、經紀人、委託人。

import { LETTING_MANDATE_TEMPLATE } from '../clause-library';
import { blank } from '../contract-clauses';
import { TERMS, practitionerTitle } from '../labels';
import { createPdfWriter, drawSignatureBlock } from '../pdf';
import { BODY_SIZE, SIGNATURE_BLOCK_HEADING, SIGN_STAMP_BLANK, type PdfPageMap } from '../pdf-layout';
import type { SeatView } from '../signature-routing';
import type { SigningMethod } from '../signing-module/provider';
import { unreviewedNotice } from '../template-registry';
import { LETTING_MANDATE_DEVIATIONS, buildLettingMandateClauses, lettingMandateNotes, lettingMandatePreamble, lettingMandateReviewText } from './index';
import type { LettingMandateFields, LettingPartyContact } from './types';

const BROKER_LABEL = '經紀人';

/** 封面契約審閱權的一個簽署欄。 */
export interface CoverStamp {
  role: 'party_a' | 'party_b';
  /** 「受託人簽章：」「委託人簽章：」的 baseline y（PDF 座標，原點左下）。 */
  stampBaseline: number;
}

export interface LettingMandatePages extends PdfPageMap {
  /** 封面的頁碼（0-based）。 */
  coverPage: number;
  coverStamps: readonly CoverStamp[];
}

const seat = (role: SeatView['role'], label: string): SeatView => ({ ruleId: role, role, label, fullLabel: label, areaLabel: label });

/** #855 第二步在簽章分流規則表加入委託租賃的列之後，改由 `evaluateRouting` 取席位。 */
const SEATS: readonly SeatView[] = [seat('party_a', TERMS.mandator), seat('party_b', TERMS.mandatary), seat('practitioner', BROKER_LABEL)];

const contactLines = (c: LettingPartyContact) => [`電話：${blank(c.phone)}`, `通訊住址：${blank(c.mailingAddress)}`, `地址：${blank(c.registeredAddress)}`];

/** 範本「立契約書人」的三方基本資料。和範本不同的地方見 LETTING_MANDATE_LAYOUT_DEVIATIONS。 */
function partyData(f: LettingMandateFields): readonly (readonly [title: string, lines: readonly string[]])[] {
  return [
    [TERMS.mandatary, [`姓名：${blank(f.mandataryName)}`, ...contactLines(f.mandatary), `統一編號：${blank(f.mandatary.taxId)}`, `負責人：${blank(f.mandatary.representative)}`]],
    [BROKER_LABEL, [`姓名：${blank(f.broker.name)}`, ...contactLines(f.broker), `經紀人證書字號：${blank(f.broker.certificateNo)}`]],
    [TERMS.mandator, [`姓名：${blank(f.mandatorName)}`, ...contactLines(f.mandatorContact)]],
  ];
}

export async function generateLettingMandatePdf(
  fields: LettingMandateFields,
  { reviewDeliveredOn, signingMethod }: { reviewDeliveredOn: string | null; signingMethod: SigningMethod },
): Promise<{ pdf: Uint8Array; pages: LettingMandatePages }> {
  const w = await createPdfWriter();

  // 封面
  w.y -= 120;
  w.center(LETTING_MANDATE_TEMPLATE.name, 24, 60);
  w.text('契約審閱權', 13, { gapAfter: 6 });
  const [reviewText, ...stampLabels] = lettingMandateReviewText(reviewDeliveredOn);
  w.text(reviewText, BODY_SIZE, { gapAfter: 16 });
  const coverRoles = ['party_b', 'party_a'] as const;
  const coverStamps = stampLabels.map((label, index): CoverStamp => {
    const stampBaseline = w.y - BODY_SIZE;
    w.text(label, BODY_SIZE, { gapAfter: SIGN_STAMP_BLANK });
    return { role: coverRoles[index], stampBaseline };
  });
  w.text('條文依內政部 91 年 3 月 13 日台內中地字第 0910083195 號公告之房屋委託租賃契約書範本。', BODY_SIZE);

  // 條文
  w.addPage();
  w.text(lettingMandatePreamble(fields), BODY_SIZE, { gapAfter: 10, strict: true });
  for (const clause of buildLettingMandateClauses(fields, signingMethod)) {
    w.text(clause.title, 12, { gapAfter: 2 });
    w.text(clause.body, BODY_SIZE, { indent: 14, gapAfter: 8, strict: true });
  }
  w.text('當事人及經紀人基本資料', 12, { gapAfter: 2 });
  for (const [title, lines] of partyData(fields)) {
    w.text(title, BODY_SIZE, { indent: 14 });
    w.text(lines.join('\n'), BODY_SIZE, { indent: 28, gapAfter: 4, strict: true });
  }

  const linesOf = ({ role }: SeatView): [string, string] => {
    if (role === 'party_a') return [`${TERMS.mandator}：${blank(fields.mandatorName)}`, `Email：${blank(fields.mandatorEmail)}`];
    if (role === 'party_b') return [`${TERMS.mandatary}：${blank(fields.mandataryName)}`, `負責人：${blank(fields.mandatary.representative)}`];
    return [`${BROKER_LABEL}：${blank(fields.broker.name)}（${practitionerTitle('real_estate_broker')}）`, `執業主體：${blank(fields.mandataryName)}`];
  };
  // 紙本簽署照範本留日期的填寫處，線上簽署用共用的結尾文字
  drawSignatureBlock(w, SEATS, linesOf, signingMethod === 'paper' ? { heading: SIGNATURE_BLOCK_HEADING, closing: '中華民國＿＿年＿＿月＿＿日' } : undefined);
  const signaturePage = w.doc.getPageCount() - 1;

  w.addPage();
  w.text('簽約注意事項', 13, { gapAfter: 6 });
  for (const note of lettingMandateNotes()) w.text(`${note.no}、${note.text}`, BODY_SIZE, { gapAfter: 6, strict: true });

  const changed = LETTING_MANDATE_DEVIATIONS.filter((d) => d.where.startsWith('簽約注意事項'))
    .map((d) => d.where.replace('簽約注意事項', ''))
    .join('、');
  w.text(`${changed}的文字與公告的範本不同，依現行法律或範本的內容更正。`, BODY_SIZE, { strict: true });

  const notice = unreviewedNotice(LETTING_MANDATE_TEMPLATE);
  if (notice) w.footer(notice);
  const pdf = await w.doc.save();
  return { pdf, pages: { pageCount: w.doc.getPageCount(), signaturePage, statusAnnexPage: null, coverPage: 0, coverStamps } };
}
