import { caseModel, type CaseLinkKind } from '../case-model';
import type { CaseDocumentType } from '../case-documents/repository';

// 附給承租人的文件副本（#929）：案件的文件宣告 enclosedCopies（例如轉租契約書附包租案件的附件二，條例第 29 條第 2 項），
// 這裡把宣告換成「經哪一種前提關係、到前提案件找哪一種文件」。只讀業務定義，沒有 I/O。

export interface EnclosedCopySource {
  /** 從這件案件到前提案件的關係。 */
  link: CaseLinkKind;
  /** 前提案件上的文件種類（org.documents.document_type）。 */
  documentType: CaseDocumentType;
}

const isCaseDocumentType = (type: string): type is CaseDocumentType => type === 'sublease_consent' || type === 'property_disclosure';

/**
 * 這種案件要附給承租人的文件。項目鍵是「前提案件的業務.項目」，前提關係由業務定義的 prerequisites 找到。
 * 附副本的文件與它的前提目前都沒有適用條件（appliesWhen），所以不看案件條件；有了條件時這裡要改，測試會擋下。
 */
export function enclosedCopySources(caseKind: string): EnclosedCopySource[] {
  const definition = caseModel.definitionOf(caseKind);
  const sources: EnclosedCopySource[] = [];
  for (const key of definition.documents.flatMap((d) => d.enclosedCopies ?? [])) {
    const [prerequisiteKind] = key.split('.');
    const prerequisite = definition.prerequisites.find((p) => p.caseKind === prerequisiteKind);
    const item = caseModel.definitionOf(prerequisiteKind).documents.find((d) => d.key === key);
    if (!prerequisite || !item || !isCaseDocumentType(item.documentType)) {
      throw new RangeError(`${definition.caseName}要附的文件 ${key} 找不到前提案件或不是簽署文件`);
    }
    sources.push({ link: prerequisite.link, documentType: item.documentType });
  }
  return sources;
}
