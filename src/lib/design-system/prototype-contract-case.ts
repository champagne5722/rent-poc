import { caseNameOf } from '@/lib/case-detail/derive';
import { CASES_PROTOTYPE_HREF, PROTOTYPE_CASES } from './prototype-cases';
import { DOCUMENTS_PROTOTYPE_HREF, prototypeCaseDetail } from './prototype-case-detail';

// 屋主自租簽約流程（#1468）的合約文件頁與擬約頁共用：網址上的「案件代號~文件項目」換成這份契約所屬的案件。
// 案件與文件項目取自案件詳情原型（prototype-case-detail.ts 的 prototypeCaseDetail，只讀），兩頁的麵包屑、標題與當事人姓名和案件詳情同一個來源。
// 只認租賃案件的住宅租賃契約書（文件項目 lease.contract）；其他文件項目沿用「尚未製作」的暫用頁（prototypeDocument）。

const SEPARATOR = '~';
const LEASE_CONTRACT = 'lease.contract';

export interface ContractCase {
  /** 網址上的那一段（案件代號~文件項目），原樣。 */
  segment: string;
  caseId: string;
  /** 案件名稱：資產名稱。 */
  assetTitle: string;
  caseName: string;
  /** 法定文件名，取自案件詳情的文件項目。 */
  documentName: string;
  landlord: string;
  tenant: string;
  caseHref: string;
}

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** 找不到、不是租賃案件的住宅租賃契約書時是 null。 */
export function contractCaseOf(segment: string): ContractCase | null {
  const [caseId, key] = (decode(segment) ?? '').split(SEPARATOR);
  if (!caseId || key !== LEASE_CONTRACT) return null;
  const view = prototypeCaseDetail(caseId);
  const item = view && [...view.signingItems, ...view.otherItems].find((i) => i.requirementKey === key);
  if (!view || view.kind !== 'lease' || !item) return null;
  // 當事人姓名：案件列表假資料的當事人欄（第一位是出租人，第二位是承租人）；只有一位時承租人用假名
  const parties = (PROTOTYPE_CASES.find((r) => r.id === caseId)?.keywords ?? '').split(' ').slice(1).filter(Boolean);
  return {
    segment,
    caseId,
    assetTitle: view.title,
    caseName: caseNameOf(view.kind),
    documentName: item.title,
    landlord: parties[0] ?? '王小明',
    tenant: parties[1] ?? '蔡宜庭',
    caseHref: `${CASES_PROTOTYPE_HREF}/${encodeURIComponent(caseId)}`,
  };
}

const withQuery = (href: string, query: string) => (query ? `${href}?${query}` : href);
export const contractDocHref = (segment: string, query = '') => withQuery(`${DOCUMENTS_PROTOTYPE_HREF}/${encodeURIComponent(segment)}`, query);
export const contractDraftHref = (segment: string, query = '') => withQuery(`${DOCUMENTS_PROTOTYPE_HREF}/${encodeURIComponent(segment)}/edit`, query);
