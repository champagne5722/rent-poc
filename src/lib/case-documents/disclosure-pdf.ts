import { PDFDocument } from 'pdf-lib';
import { createPdfWriter, drawSignatureBlock } from '../pdf';
import { signatureBlockLayout } from '../pdf-layout';
import { stampFieldRect } from '../signature-layout';
import type { SeatView } from '../signature-routing';
import type { SignatureField } from '../types';

// 不動產說明書的簽署頁（#855，ADR-0112 決議 6）。不動產說明書是經紀業者上傳的 PDF，平台不改內容，只在最後接一頁簽署欄：
// 經紀人（經紀業條例第 22 條第 1 項第 5 款）、出租人（第 23 條第 2 項）、承租人（第 24 條第 1 項）。

export interface DisclosureSigner {
  role: 'practitioner' | 'party_a' | 'party_b';
  title: string;
  name: string;
  /** 第二行：經紀人印所屬的經紀業者，當事人印 Email。 */
  detail: string;
}

/** 上傳的檔案能不能當不動產說明書：是 PDF，而且沒有加密。不行時回說明文字。 */
export async function disclosureFileProblem(bytes: Uint8Array): Promise<string | null> {
  try {
    const doc = await PDFDocument.load(bytes);
    return doc.getPageCount() > 0 ? null : '不動產說明書沒有任何一頁';
  } catch {
    return '無法讀取這份 PDF。檔案可能有密碼或已損壞，請重新匯出後再上傳';
  }
}

export async function appendDisclosureSignaturePage(
  source: Uint8Array,
  signers: readonly DisclosureSigner[],
): Promise<{ pdf: Uint8Array; fields: SignatureField[] }> {
  const w = await createPdfWriter();
  const seats = signers.map((s) => ({ ruleId: s.role, role: s.role, label: s.title, fullLabel: s.title, areaLabel: s.title }) satisfies SeatView);
  drawSignatureBlock(
    w,
    seats,
    (seat) => {
      const signer = signers.find((s) => s.role === seat.role)!;
      return [`${signer.title}：${signer.name}`, signer.detail];
    },
    { heading: '不動產說明書　簽署欄', closing: '簽章日期以電子簽署完成日為準' },
  );
  const signature = await PDFDocument.load(await w.doc.save());
  const merged = await PDFDocument.load(source);
  const [page] = await merged.copyPages(signature, [signature.getPageCount() - 1]);
  merged.addPage(page);
  const index = merged.getPageCount() - 1;
  const spots = signatureBlockLayout(signers.map((s) => ({ role: s.role })));
  return {
    pdf: await merged.save(),
    fields: signers.map((s, i) => ({ id: `disclosure-${s.role}`, signer: s.role, page: index, ...stampFieldRect(spots[i]!.stampBaseline) })),
  };
}
