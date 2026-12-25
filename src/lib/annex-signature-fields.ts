// 落點固定的附件頁簽名框，由平台放置（#855）。純函式，沒有 I/O。
//
// 下列幾處的簽署欄位置由版面決定，使用者沒有要選的事，所以不要求在精靈裡放框，送簽時直接補上：
//   包租契約書範本 v4 的附件一：出租人、包租業、租賃住宅管理人員三位都簽（ADR-0112 決議 5）。
//   包租契約書範本 v4 的附件三：只有出租人簽（#862）。
//   房屋委託租賃契約書的封面：受託人與委託人在契約審閱權的欄位簽（範本封面）。
//   住宅轉租契約書範本 v4 的附件一：包租業、租賃住宅管理人員、承租人三方都簽（#1318，轉租公告附件一的簽章欄）。
//   住宅轉租契約書範本 v5 的附件三：只有包租業簽（#1319，轉租公告附件三的簽章欄）。
//   住宅租賃契約書範本 v7 的附件一與附件三：出租人、承租人兩方都簽（#1338，住宅租賃公告兩份附件的簽章欄）。
// 契約本文的簽名框仍由使用者在精靈放置。

import type { LettingMandatePages } from './letting-mandate/pdf';
import { SUBLEASE_CONDITION_ANNEX_PRINT_ORDER } from './master-lease-annex/sublease';
import { signatureBlockLayout, statusAnnexStampBaseline, type PdfPageMap } from './pdf-layout';
import type { SignaturePlan } from './signature-routing';
import { stampFieldRect } from './signature-layout';
import type { Signer } from './signing-module/provider';
import type { SignatureField } from './types';

const isLettingPages = (pages: PdfPageMap): pages is LettingMandatePages => 'coverStamps' in pages;

/** 這份契約的附件頁要補的簽名框。已有同一席位、同一頁的框時不重複放。 */
export function annexSignatureFields(plan: SignaturePlan, pages: PdfPageMap, existing: readonly SignatureField[]): SignatureField[] {
  const field = (seat: SignaturePlan['seats'][number] | undefined, page: number, stampBaseline: number): SignatureField[] => {
    if (!seat || existing.some((f) => f.page === page && (f.slot ?? f.signer) === (f.slot ? seat.ruleId : seat.role))) return [];
    return [{ id: `annex-${page}-${seat.ruleId}`, signer: seat.role, slot: seat.ruleId, page, ...stampFieldRect(stampBaseline) }];
  };
  const seatOf = (role: SignatureField['signer']) => plan.seats.find((s) => s.role === role);

  if (isLettingPages(pages)) return pages.coverStamps.flatMap(({ role, stampBaseline }) => field(seatOf(role), pages.coverPage, stampBaseline));
  // 住宅租賃附件一與附件三的簽署欄印列順序是出租人、承租人（pdf-lease-annexes.ts）
  if (pages.tenantRepairAnnexPage !== undefined && pages.conditionAnnexPage !== undefined) {
    const spots = signatureBlockLayout([{ role: 'party_a' }, { role: 'party_b' }]);
    return [pages.conditionAnnexPage, pages.tenantRepairAnnexPage].flatMap((page) =>
      [seatOf('party_a'), seatOf('party_b')].flatMap((seat, index) => field(seat, page, spots[index]!.stampBaseline)),
    );
  }
  // 轉租附件一的簽署欄照 SUBLEASE_CONDITION_ANNEX_PRINT_ORDER 印列。每一列形狀相同，落點只看第幾列
  if (plan.baseRuleId === 'lease.master_lease' && pages.conditionAnnexPage !== undefined) {
    const page = pages.conditionAnnexPage;
    const manager = plan.seats.find((s) => s.practitioner?.certificateKinds.includes('rental_housing_manager'));
    const spots = signatureBlockLayout([{ role: 'party_a' }, { role: 'party_b' }, { role: 'practitioner' }]);
    return [
      ...SUBLEASE_CONDITION_ANNEX_PRINT_ORDER.flatMap((role, index) => field(role === 'practitioner' ? manager : seatOf(role), page, spots[index]!.stampBaseline)),
      // 範本 v5 起的附件三只有包租業簽，簽署欄固定在頁底（pdf-operator-repair-annex.ts）
      ...(pages.repairAnnexPage === undefined ? [] : field(seatOf('party_a'), pages.repairAnnexPage, statusAnnexStampBaseline())),
    ];
  }
  if (plan.baseRuleId !== 'lease.self_managed_lessee_master_lessor' || pages.statusAnnexPage === null || pages.repairAnnexPage === undefined) return [];
  // 附件一的簽署欄印列順序是出租人、包租業、管理人員（pdf-condition-annex.ts）
  const printed = [seatOf('party_a'), seatOf('party_b'), plan.seats.find((s) => s.practitioner?.certificateKinds.includes('rental_housing_manager'))];
  const spots = signatureBlockLayout([{ role: 'party_a' }, { role: 'party_b' }, { role: 'practitioner' }]);
  return [
    ...printed.flatMap((seat, index) => field(seat, pages.statusAnnexPage!, spots[index]!.stampBaseline)),
    ...field(seatOf('party_a'), pages.repairAnnexPage, statusAnnexStampBaseline()),
  ];
}

/** 把附件頁的簽名框分給對應的簽署人。同一人兼任時，兼任席位的框歸合併後的那一位。 */
export function withAnnexFields(signers: readonly Signer[], plan: SignaturePlan, pages: PdfPageMap): Signer[] {
  const added = annexSignatureFields(plan, pages, signers.flatMap((s) => s.signatureFields));
  const ownerOf = (field: SignatureField) =>
    signers.findIndex((s) => s.signatureFields.some((f) => f.slot === field.slot)) >= 0
      ? signers.findIndex((s) => s.signatureFields.some((f) => f.slot === field.slot))
      : signers.findIndex((s) => s.role === field.signer || s.concurrentRoles?.includes(field.signer));
  return signers.map((signer, index) => ({ ...signer, signatureFields: [...signer.signatureFields, ...added.filter((f) => ownerOf(f) === index)] }));
}
