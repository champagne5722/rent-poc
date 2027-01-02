import { BUSINESS_DEFINITIONS, type CaseKind } from '../case-model';
import { MEMBER_NAME_MISSING } from '../member-name-text';

// 案件詳情「屬性」裡的成員列（#1354）：純函式，不讀資料庫。正式頁（load.ts）與展示站的案件詳情原型匯入同一份規則。

/** 屬性裡的一列：標籤是席位的名稱，值是姓名。 */
export interface MemberFact {
  label: string;
  value: string;
}

/**
 * 有效的成員列成屬性：標籤用那一種案件的席位名稱，沒有席位名稱的關係不列。
 * 主辦組織看不到出租人與簽章人員這兩列；案件成員身分（isHost 是 false）全部列出。
 * 呼叫的人只傳還有效的成員。主辦組織還沒填姓名的，值是「未填姓名」，不留空白。
 */
export function memberFactsOf(kind: CaseKind, members: readonly { relation: string; name: string }[], isHost: boolean): MemberFact[] {
  const seats = BUSINESS_DEFINITIONS[kind].seats;
  return members.flatMap((m) => {
    const title = seats.find((s) => s.relation === m.relation)?.title;
    return title && (!isHost || (m.relation !== 'lessor' && m.relation !== 'practitioner')) ? [{ label: title, value: m.name || MEMBER_NAME_MISSING }] : [];
  });
}
