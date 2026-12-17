// 轉租簽約後通知屋主的內文（MIL-211 資料段二甲，條例第 29 條第 3 項）。純函式，沒有 I/O。
//
// 法律依據：條例第 29 條第 3 項。包租業應於轉租契約書簽訂後三十日內，把轉租標的範圍、租賃期間及次承租人資訊，
// 以書面通知出租人。包租公告第 11 點與範本第 11 條第 1 項第 4 款寫明次承租人資訊是姓名與通訊地址。
// 個資法第 20 條第 1 項第 1 款允許法律明文規定的利用。調研：docs/research/contracts-law-seven-questions.md 第 3、5 題。
//
// 內文只有四項：轉租標的範圍、租賃期間、次承租人的姓名、次承租人的通訊地址。
// 不含身分證字號、電話、email、租金、押金與合約欄位的其他內容。這是最小必要：欄位清單固定，輸入物件沒有那些欄位，
// 呼叫端想帶也帶不進來（測試鎖定）。
//
// 文字規則：每句 40 字以內，不用分號。待法務確認：通知的措辭。

/** 取自轉租合約欄位的輸入。只列通知用得到的欄位。 */
export interface SubleaseOwnerNoticeInput {
  /** 寄件名義，也是內文的包租業名稱。 */
  operatorName: string;
  propertyAddress: string;
  /** 租賃範圍：全部或一部。沒填視為全部。 */
  scope: 'whole' | 'part' | undefined;
  scopeNote: string | undefined;
  startDate: string;
  endDate: string;
  tenantName: string;
  /** 次承租人的通訊地址。沒有時是空字串。 */
  tenantAddress: string;
}

export interface SubleaseOwnerNotice {
  subject: string;
  text: string;
}

/** 契約沒有載明次承租人通訊地址時，內文寫的字。 */
export const ADDRESS_NOT_STATED = '契約尚未載明';

/** 站內通知與 email 共用的信件種類。 */
export const SUBLEASE_OWNER_NOTICE_KIND = 'sublease.owner_notice';

const oneLine = (value: string, max: number): string => value.replace(/\s+/g, ' ').trim().slice(0, max);

export function buildSubleaseOwnerNotice(input: SubleaseOwnerNoticeInput): SubleaseOwnerNotice {
  const operator = oneLine(input.operatorName, 100) || '包租業者';
  const address = oneLine(input.propertyAddress, 200) || '契約尚未載明';
  const scopeText =
    input.scope === 'part'
      ? `一部：${oneLine(input.scopeNote ?? '', 300) || '契約尚未載明位置'}`
      : '全部';
  const tenantName = oneLine(input.tenantName, 100) || '契約尚未載明';
  const tenantAddress = oneLine(input.tenantAddress, 300) || ADDRESS_NOT_STATED;
  const subject = `轉租通知：${address}`.slice(0, 200);
  const text = [
    '您好。',
    `${operator}已與次承租人簽訂住宅轉租契約書。`,
    '依租賃住宅市場發展及管理條例第 29 條第 3 項，通知您下列事項。',
    '',
    `轉租標的範圍：${address}（${scopeText}）`,
    `租賃期間：${oneLine(input.startDate, 10)} 至 ${oneLine(input.endDate, 10)}`,
    `次承租人姓名：${tenantName}`,
    `次承租人通訊地址：${tenantAddress}`,
    '',
    '這封通知不含次承租人的身分證字號、電話與電子郵件。',
    '請妥善保管這封通知，並勿轉寄給無關的人。',
    `如有疑問，請聯絡${operator}。`,
  ].join('\n');
  return { subject, text };
}
