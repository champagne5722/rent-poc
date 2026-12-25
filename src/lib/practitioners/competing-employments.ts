// 任職核對時，同一證號在別的執業主體也有任職的提示（MIL-111，ADR-0017 決議 7、10）。純函式，沒有 I/O，前端與伺服器端都能匯入。
// 這是送出前的提早提示。擋下的規則在伺服器：registry-rules 的 decideEmploymentVerification 與資料庫索引 employments_exclusive_verified。
// 這裡只看別處的任職是不是已驗證，不比對任職期間。

import { isExclusiveKind, type CertificateKind } from '../registry-rules';
import type { CompetingEmployment, CredentialReview } from './desk';

export interface CompetingEmploymentNotice {
  /** 別處已有已驗證的專任任職，這一筆不能判定相符。 */
  blocksMatch: boolean;
  text: string;
}

export function competingEmploymentNotice(input: {
  itemType: CredentialReview['item']['type'];
  /** 讀不到執業人員時是 null。 */
  certificateKind: CertificateKind | null;
  competing: ReadonlyArray<Pick<CompetingEmployment, 'state'>>;
}): CompetingEmploymentNotice | null {
  if (input.itemType !== 'employment' || input.competing.length === 0) return null;
  const verifiedElsewhere = input.competing.some((c) => c.state === 'verified');
  if (verifiedElsewhere && input.certificateKind !== null && isExclusiveKind(input.certificateKind)) {
    return { blocksMatch: true, text: '同一證號在別的執業主體已有已驗證的專任任職，不能判定這一筆相符，除非那一筆先結束。' };
  }
  return { blocksMatch: false, text: '同一證號在別的執業主體也有任職。請依 resim 任職查詢判定哪一家相符。' };
}
