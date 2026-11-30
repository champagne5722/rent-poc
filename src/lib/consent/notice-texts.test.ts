import { describe, expect, it } from 'vitest';
import { PAPER_NOTICE_TEXTS, PAPER_NOTICE_VERSION, findPaperNoticeParagraphs, noticeParagraphsFor } from '@/lib/paper-signing/texts';
import { PROXY_NOTICE_TEXTS, PROXY_NOTICE_VERSION, findProxyNoticeParagraphs, proxyNoticeParagraphsFor } from '@/lib/proxy-requests/texts';
import { NOTICE_CONTACT_EMAIL, NOTICE_REGION, NOTICE_RESPONSE_DEADLINE, PLATFORM_OPERATOR_NAME } from './notice-constants';
import { CO_OWNER_DISCLOSURE_LINE, NOTICE_CATALOG, currentNotice, findNotice, textSha256, type NoticeType } from './notices';

// MIL-262 資料段二：六份個資告知升版。使用者看得到的六份是謄本、證書、共有人同意書、申請送出者、紙本簽署與代辦。
// 電子簽署與案件資料共享兩份沒有人使用，不升版，不在這個檔的範圍。

const USED_TYPES = ['transcript_id_pii', 'certificate_pii', 'co_owner_consent_pii', 'request_principal_sharing'] as const satisfies readonly NoticeType[];
const PRACTICE = '安心代管';

/** 每一份現行版的全文。紙本與代辦的 {業者} 用 4 個字代入。 */
const CURRENT_TEXTS: Record<string, string> = {
  ...Object.fromEntries(USED_TYPES.map((type) => [type, currentNotice(NOTICE_CATALOG, type).text])),
  paper: noticeParagraphsFor(PRACTICE).join('\n'),
  proxy: proxyNoticeParagraphsFor(PRACTICE).join('\n'),
  proxyOtherKind: proxyNoticeParagraphsFor(PRACTICE, 'proxy-notice-v3', 'master_lease').join('\n'),
};

const sentencesOf = (text: string) =>
  text
    .split(/(?<=。)|\n/)
    .map((s) => s.trim())
    .filter(Boolean);

/** 使用者在 MIL-225 指定的原文，41 字，原文保留，不改字。 */
const FIXED_BY_USER = new Set(sentencesOf(CO_OWNER_DISCLOSURE_LINE));

describe('現行版的全文（驗收條件 3）', () => {
  it.each(Object.entries(CURRENT_TEXTS))('%s：不含「待法務確認」與「草稿」', (_name, text) => {
    expect(text).not.toContain('待法務確認');
    expect(text).not.toContain('草稿');
  });

  it.each(Object.entries(CURRENT_TEXTS))('%s：每句 40 字以內，不用分號與破折號，沒有 emoji 與留下的佔位', (_name, text) => {
    const tooLong = sentencesOf(text).filter((sentence) => sentence.length > 40 && !FIXED_BY_USER.has(sentence));
    expect(tooLong).toEqual([]);
    expect(text).not.toMatch(/[—–；;]/);
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(text).not.toContain('{業者}');
    expect(text).not.toMatch(/\$\{|undefined|null/);
  });

  it.each(Object.entries(CURRENT_TEXTS))('%s：不含票號，也沒有信箱', (_name, text) => {
    expect(text).not.toMatch(/MIL-\d+/);
    expect(text).not.toContain('@');
    expect(text).not.toContain('信箱');
  });

  it('新版的 legalReview 仍是 pending：法務還沒有確認，這個欄位只給內部看', () => {
    for (const type of USED_TYPES) expect(currentNotice(NOTICE_CATALOG, type).legalReview).toBe('pending');
  });
});

describe('第 8 條第 1 項各款都寫到（驗收條件 4、5）', () => {
  const RIGHTS = '請求查詢、閱覽、複製、補充、更正、停止蒐集處理利用，或刪除';
  // 款 1 名稱、款 2 目的、款 3 類別、款 4 期間、地區、對象、方式，款 5 權利與行使方式，款 6 不提供的影響
  const REQUIRED: Record<string, readonly string[]> = {
    transcript_id_pii: ['蒐集機關：', '蒐集目的：', '蒐集項目：', '利用對象與方式：', '利用地區：', '利用期間：', RIGHTS, '行使方式：', '你得不提供這份謄本。不提供時'],
    certificate_pii: ['蒐集機關：', '蒐集目的：', '蒐集項目：', '利用對象與方式：', '利用地區：', '利用期間：', RIGHTS, '行使方式：', '你得不提供這些資料。不提供時'],
    co_owner_consent_pii: ['蒐集機關：', '資料來源：', '蒐集目的：', '蒐集項目：', '利用對象與方式：', '利用地區：', '利用期間：', '得請求查詢、閱覽、複製、補充或更正這些資料', '也得請求停止蒐集處理利用，或刪除這些資料', '行使方式：', '你得不上傳同意書。不上傳時'],
    request_principal_sharing: ['蒐集機關：', '蒐集目的：', '蒐集項目：', '利用對象與方式：', '利用地區：', '利用期間：', RIGHTS, '行使方式：', '你得不同意。你不同意時'],
    paper: ['蒐集你的個人資料', '蒐集的目的', '資料的類別', '利用地區：', '資料的保存期間', `你得向${PRACTICE}行使五項權利`, '行使方式：', '你得不確認這份契約'],
    proxy: [`你的個人資料由${PRACTICE}蒐集`, `資料來源是${PRACTICE}`, '蒐集的目的', '資料的類別', '利用地區：', '資料的保存期間', '利用的對象', RIGHTS, '行使方式：', '你可以不同意'],
  };

  it.each(Object.entries(REQUIRED))('%s：款 1 到 6 的字樣都在', (name, parts) => {
    for (const part of parts) expect(CURRENT_TEXTS[name], part).toContain(part);
  });

  it.each(Object.entries(CURRENT_TEXTS))('%s：寫明蒐集者名稱、利用地區與答覆期限，三個值來自共用常數', (_name, text) => {
    expect(text).toContain(PLATFORM_OPERATOR_NAME);
    expect(text).toContain(NOTICE_REGION);
    expect(text).toContain(NOTICE_RESPONSE_DEADLINE);
  });

  it.each(Object.entries(CURRENT_TEXTS))('%s：保存期間是確定的，期滿後三十日內刪除，沒有「至少」', (_name, text) => {
    expect(text).toContain('三十日內刪除');
    expect(text).toContain('五年');
    expect(text).not.toContain('至少');
  });

  it('三個常數的值', () => {
    expect(PLATFORM_OPERATOR_NAME).toBe('租房雲端管理平台的營運者');
    expect(NOTICE_REGION).toBe('臺灣及其他亞洲地區的雲端機房');
    expect(NOTICE_RESPONSE_DEADLINE).toBe('查詢、閱覽與複製，本平台應在十五日內答覆。其他請求，應在三十日內答覆。');
    // 平台還沒有對外信箱，告知不得自己編一個
    expect(NOTICE_CONTACT_EMAIL).toBeNull();
  });

  it('沒有信箱時：四份登入後的告知寫「向業者提出，由業者轉知」，沒有業者時寫經由帳號登入後向營運者提出', () => {
    for (const type of USED_TYPES) {
      const { text } = currentNotice(NOTICE_CATALOG, type);
      expect(text, type).toContain('由業者轉知本平台');
      expect(text, type).toContain('經由本平台的帳號登入後，向本平台營運者提出');
    }
    expect(CURRENT_TEXTS.paper).toContain(`你得向${PRACTICE}提出，由${PRACTICE}轉知本平台`);
    expect(CURRENT_TEXTS.proxy).toContain(`你得向${PRACTICE}提出，由${PRACTICE}轉知本平台`);
  });
});

describe('謄本個資告知第三版（驗收條件 6）', () => {
  const v3 = currentNotice(NOTICE_CATALOG, 'transcript_id_pii');

  it('版本 3，標題「謄本個資告知」，不再列身分證件', () => {
    expect(v3.version).toBe(3);
    expect(v3.title).toBe('謄本個資告知');
    expect(v3.text).not.toContain('身分證');
    expect(v3.text).not.toContain('證件');
  });

  it('保留其他登記所有權人會看到的資料那一句，放在利用地區之前', () => {
    expect(v3.text).toContain('對方會看到謄本所有權部的遮罩姓名與應有部分');
    expect(v3.text.indexOf('對方會看到')).toBeLessThan(v3.text.indexOf('利用地區：'));
  });
});

describe('各版本的版本號與舊版保留', () => {
  it('四份目錄告知的現行版：謄本 3，證書、共有人同意書、申請送出者各 2', () => {
    expect(currentNotice(NOTICE_CATALOG, 'transcript_id_pii').version).toBe(3);
    expect(currentNotice(NOTICE_CATALOG, 'certificate_pii').version).toBe(2);
    expect(currentNotice(NOTICE_CATALOG, 'co_owner_consent_pii').version).toBe(2);
    expect(currentNotice(NOTICE_CATALOG, 'request_principal_sharing').version).toBe(2);
  });

  it('沒有人使用的兩份沒有升版', () => {
    expect(NOTICE_CATALOG.esign.map((v) => v.version)).toEqual([1]);
    expect(NOTICE_CATALOG.case_data_sharing.map((v) => v.version)).toEqual([1]);
  });

  it('每一版的文字雜湊都釘住：已記錄的雜湊對得回當時的文字，舊版沒有被改', () => {
    const pinned: Record<string, string> = {
      'transcript_id_pii:1': '1d697625f102c24a5a2c8dc25988d176194fb759d27beb90f67fb46a792ba8c4',
      'transcript_id_pii:2': '281b0e5e89a2b8f161bea449243c0e0952dfb97098edf0116ab800e82d2fecb4',
      'transcript_id_pii:3': '4d04bfc236a7d55dd35c5c662dd84bfe63ba1ce9b9983a0e27c3e5eadac42de8',
      'certificate_pii:1': '01743e03e31a31e3edfc77f2b966ad023de99ee0fcb905563914eeb26e0edcc5',
      'certificate_pii:2': '044250180841f3c6e3318bb8c116d0320f3027c372602bf1b471137b95b199c8',
      'co_owner_consent_pii:1': '0911d6da1bfa46545b27458b0ce9708d704356be5e3368c199ba97195338f9e9',
      'co_owner_consent_pii:2': 'a8832b9ef88e12365ab91f60196c11073884c0b6dcbddb15dce6d8d32f36b078',
      'request_principal_sharing:1': 'ade45d2d9ee754680e9950376f834458116dcf36abc853977dcb8e7523dfd7c0',
      'request_principal_sharing:2': '82d4f69ff093f582e392b7f57f16b90788bd480a448e969a1adaf6f8191c0888',
    };
    const actual = Object.fromEntries(USED_TYPES.flatMap((type) => NOTICE_CATALOG[type].map((v) => [`${type}:${v.version}`, textSha256(v.text)])));
    expect(actual).toEqual(pinned);
  });

  it('舊版仍查得到，而且保留當時的標示（舊紀錄對得回當時顯示的文字）', () => {
    for (const type of USED_TYPES) {
      const current = currentNotice(NOTICE_CATALOG, type);
      for (const old of NOTICE_CATALOG[type].filter((v) => v.version < current.version)) {
        expect(findNotice(NOTICE_CATALOG, type, old.version)?.text).toContain('待法務確認');
      }
    }
  });
});

describe('紙本簽署告知與代辦告知的版本對照表（驗收條件 7）', () => {
  it('現行版：紙本是 v2，代辦是 v3（MIL-265）。舊版 v1 的文字原樣留著', () => {
    expect(PAPER_NOTICE_VERSION).toBe('paper-notice-v2');
    expect(PROXY_NOTICE_VERSION).toBe('proxy-notice-v3');
    expect(Object.keys(PAPER_NOTICE_TEXTS)).toEqual(['paper-notice-v1', 'paper-notice-v2']);
    expect(Object.keys(PROXY_NOTICE_TEXTS)).toEqual(['proxy-notice-v1', 'proxy-notice-v2', 'proxy-notice-v3']);
    expect(findPaperNoticeParagraphs('paper-notice-v1')?.join('')).toContain('資料的保存期間至少五年');
    expect(findProxyNoticeParagraphs('proxy-notice-v1')?.join('')).toContain('資料的保存期間至少五年');
  });

  it('每一版的文字雜湊都釘住', () => {
    const hashOf = (paragraphs: readonly string[]) => textSha256(paragraphs.join('\n'));
    expect(hashOf(PAPER_NOTICE_TEXTS['paper-notice-v1'])).toBe('45549509ee3409a07ddbf01537cdf14f65aa6c3923b28008747ffb279ffac680');
    expect(hashOf(PAPER_NOTICE_TEXTS['paper-notice-v2'])).toBe('aa7a6d035c4f0a7df9697da3b0b79126f87736340868f9e521155d8b12708760');
    expect(hashOf(PROXY_NOTICE_TEXTS['proxy-notice-v1'])).toBe('80cd9c8133df5168be20cf1a0b1e78af2988129321785a2bfca5741dda469465');
    // v2 的文字一個字都沒改：舊的同意仍然綁 v2
    expect(hashOf(PROXY_NOTICE_TEXTS['proxy-notice-v2'])).toBe('5def82c18cddcab351be49e7866e4508cd34f71a90751a389572f407406f4c9f');
    // v3：委託管理的全文含三項。其他種類（住宅包租）的全文與 v2 相同
    expect(hashOf(PROXY_NOTICE_TEXTS['proxy-notice-v3'])).toBe('7179bb1d579f3a0ed5ffe577d624662eb0cb19978015e72b4bd6da2b5a0ccbf0');
    expect(hashOf(findProxyNoticeParagraphs('proxy-notice-v3', 'master_lease') ?? [])).toBe('5def82c18cddcab351be49e7866e4508cd34f71a90751a389572f407406f4c9f');
  });

  it('查不到的版本回 undefined，原型鏈上的名稱不當成版本', () => {
    for (const version of ['paper-notice-v0', 'paper-notice-v3', 'toString', '__proto__', '']) expect(findPaperNoticeParagraphs(version)).toBeUndefined();
    for (const version of ['proxy-notice-v0', 'proxy-notice-v4', 'constructor', '__proto__', '']) expect(findProxyNoticeParagraphs(version)).toBeUndefined();
  });

  it('依版本取全文時代入業者名稱；舊版沒有地區，新版有', () => {
    expect(noticeParagraphsFor(PRACTICE, 'paper-notice-v1').join('')).not.toContain('利用地區');
    expect(noticeParagraphsFor(PRACTICE, 'paper-notice-v2').join('')).toContain('利用地區');
    expect(proxyNoticeParagraphsFor(PRACTICE, 'proxy-notice-v1').join('')).not.toContain('利用地區');
    expect(proxyNoticeParagraphsFor(PRACTICE, 'proxy-notice-v2').join('')).toContain('利用地區');
    expect(proxyNoticeParagraphsFor(PRACTICE, 'proxy-notice-v3').join('')).toContain('利用地區');
  });
});
