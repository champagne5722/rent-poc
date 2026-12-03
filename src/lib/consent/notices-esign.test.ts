import { describe, expect, it } from 'vitest';
import { NOTICE_REGION, NOTICE_RESPONSE_DEADLINE, PLATFORM_OPERATOR_NAME } from './notice-constants';
import { NOTICE_CATALOG, currentNotice, findNotice, textSha256, type NoticeType } from './notices';

// 共有人電子簽署用的兩份告知（#535）：個資告知、同意採用電子形式的告知。
// 規則同其他告知：文字有版本與全文雜湊，文字改了必須升版，不得改已發佈版本的文字。

const ESIGN_NOTICES = ['co_owner_esign_pii', 'co_owner_esign_electronic_form'] as const satisfies readonly NoticeType[];

// 各告知第 1 版發佈時算出來的全文雜湊，不是用程式現算的。同意紀錄存的就是這個雜湊。
const PUBLISHED_HASHES: Record<(typeof ESIGN_NOTICES)[number], string> = {
  co_owner_esign_pii: 'ed911cabcccb13556c086a60ab086837450fc35d716084a88e1c13f8281bc7f3',
  co_owner_esign_electronic_form: '5f71e1c3600595d0cb21aec7e11e4a6406a50c44c720af94a9eb7a46d34a42c3',
};

const sentencesOf = (text: string) =>
  text
    .split(/(?<=。)|\n/)
    .map((s) => s.trim())
    .filter(Boolean);

describe.each(ESIGN_NOTICES)('%s', (type) => {
  const first = findNotice(NOTICE_CATALOG, type, 1)!;

  it('登記在告知清單，現行版是第 1 版，全文雜湊與已發佈的相同（文字改了必須升版）', () => {
    expect(NOTICE_CATALOG[type].map((v) => v.version)).toEqual([1]);
    expect(currentNotice(NOTICE_CATALOG, type).version).toBe(1);
    expect(textSha256(first.text), `${type} 第 1 版的文字被改了，請升版`).toBe(PUBLISHED_HASHES[type]);
  });

  it('標題非空，全文不含草稿標示、票號、信箱與 emoji', () => {
    expect(first.title.trim()).not.toBe('');
    expect(first.text).not.toContain('待法務確認');
    expect(first.text).not.toContain('草稿');
    expect(first.text).not.toMatch(/MIL-\d+|#\d+/);
    expect(first.text).not.toContain('@');
    expect(first.text).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it('每句 40 字以內，不用分號與破折號', () => {
    expect(sentencesOf(first.text).filter((sentence) => sentence.length > 40)).toEqual([]);
    expect(first.text).not.toMatch(/[—–；;]/);
  });
});

describe('co_owner_esign_pii：九項與簽署服務商的說明', () => {
  const { text } = findNotice(NOTICE_CATALOG, 'co_owner_esign_pii', 1)!;

  it('九項都寫到：蒐集者、來源（申請人）、目的、項目、利用對象、利用方式、地區、期間、權利與行使方式', () => {
    for (const part of [
      `蒐集機關：${PLATFORM_OPERATOR_NAME}`,
      '資料來源：申請人',
      '蒐集目的：',
      '蒐集項目：',
      '利用對象：',
      '利用方式：',
      `利用地區：${NOTICE_REGION}`,
      '利用期間：',
      '你得請求查詢、閱覽、複製、補充、更正、停止蒐集處理利用，或刪除這些資料',
      '行使方式：',
      NOTICE_RESPONSE_DEADLINE,
    ]) {
      expect(text, part).toContain(part);
    }
  });

  it('寫明簽署服務商依其條款保存簽署資料，有自己的服務條款與隱私權政策', () => {
    expect(text).toContain('簽署服務商依其服務條款保存簽署資料');
    expect(text).toContain('簽署服務商有自己的服務條款與隱私權政策');
    expect(text).toContain('本平台無法刪除簽署服務商端的副本');
  });

  it('寫明手機號碼與電子郵件由申請人提供，簽署結束時刪除，以及不同意時的出口', () => {
    expect(text).toContain('申請人提供你的姓名、應有部分與手機號碼');
    expect(text).toContain('手機號碼與電子郵件，在這次簽署結束時刪除');
    expect(text).toContain('請改用紙本');
    expect(text).toContain('不要再聯絡我');
  });
});

describe('co_owner_esign_electronic_form：同意採用電子形式', () => {
  const { text } = findNotice(NOTICE_CATALOG, 'co_owner_esign_electronic_form', 1)!;

  it('對象是申請人與本平台，並寫明可隨時停止採用、可不同意、不同意改用紙本', () => {
    expect(text).toContain('採用電子形式的對象：申請人與本平台');
    expect(text).toContain('你得隨時停止採用電子形式，改用紙本');
    expect(text).toContain('你得不同意採用電子形式。不同意時，請改用紙本');
    expect(text).toContain('停止前已完成的行為，不受影響');
  });

  it('寫明簽署前會先驗證身分，同意與版本會被保存', () => {
    expect(text).toContain('簽署服務商會先驗證你的身分');
    expect(text).toContain('告知版本與時間，都會被保存');
  });
});
