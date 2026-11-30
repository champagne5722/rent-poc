import { describe, expect, it } from 'vitest';
import { isReservedEmail, proxyAccountEmail } from '../auth/reserved-email';
import * as texts from './texts';
import { buildingTextOf } from './building-text';
import { proxyConfirmLinkPath } from './code';
import { PROXY_CHECK_FAILED_NEXT_STEP, PROXY_STAGES, PROXY_STAGE_LABEL } from './stage';
import {
  PROXY_CONSENT_SENTENCE,
  PROXY_CONTACT_NOTICE_LINES,
  PROXY_NOTICE_PARAGRAPHS,
  PROXY_NOTICE_V2_PARAGRAPHS,
  PROXY_NOTICE_V3_PARAGRAPHS,
  PROXY_NOTICE_VERSION,
  PROXY_STATEMENT_SENTENCES,
  PROXY_STATEMENT_VERSION,
  proxyConsentSentenceFor,
  proxyContactNoticeLinesFor,
  proxyNoticeParagraphsFor,
  proxyStatementSentencesFor,
} from './texts';

// 代辦申請確認頁的固定文字（MIL-258）：每句 40 字以內、不用破折號與分號、沒有留下未替換的佔位、有獨立的同意句。

const sentencesOf = (text: string) => text.split(/(?<=。)/).map((s) => s.trim()).filter(Boolean);

describe('告知與確認文字', () => {
  const all = [...PROXY_NOTICE_PARAGRAPHS, ...PROXY_CONTACT_NOTICE_LINES, ...PROXY_STATEMENT_SENTENCES, PROXY_CONSENT_SENTENCE];

  it('每一句都在 40 字以內（業者名稱用 6 個字代入）', () => {
    const tooLong = all.flatMap((text) => sentencesOf(text.replaceAll('{業者}', '安心代管'))).filter((sentence) => sentence.length > 40);
    expect(tooLong).toEqual([]);
  });

  it('不用破折號、分號與 emoji', () => {
    for (const text of all) {
      expect(text).not.toMatch(/[—–；;]/);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });

  it('代入業者名稱後沒有留下佔位', () => {
    const joined = [...proxyNoticeParagraphsFor('安心代管有限公司'), ...proxyStatementSentencesFor('安心代管有限公司'), proxyConsentSentenceFor('安心代管有限公司')].join('');
    expect(joined).not.toContain('{業者}');
    expect(joined).toContain('安心代管有限公司');
  });

  it('同意句獨立成句，說明同意的對象與範圍；確認文字不稱電子簽署', () => {
    expect(sentencesOf(PROXY_CONSENT_SENTENCE)).toHaveLength(1);
    expect(PROXY_CONSENT_SENTENCE).toContain('同意');
    expect(PROXY_CONSENT_SENTENCE).toContain('蒐集、處理與利用');
    expect(PROXY_STATEMENT_SENTENCES.join('')).not.toContain('同意');
    for (const text of all) expect(text).not.toMatch(/電子簽/);
  });

  it('告知涵蓋個資法第 8 條第 1 項第 1 到 6 款與平台的角色', () => {
    const text = PROXY_NOTICE_PARAGRAPHS.join('');
    for (const part of ['蒐集', '受{業者}委託', '蒐集的目的', '資料的類別', '利用的對象', '資料的保存期間，自你確認之日起五年', '三十日內刪除', '請求查詢', '本平台不寄信']) {
      expect(text).toContain(part);
    }
    expect(text).toContain('核對物件的所有權');
    expect(text).toContain('不含你的 IP 位址');
    expect(text).not.toContain('不記錄你的 IP');
  });

  it('給屋主看的字串不得有「待法務確認」與「待訪談驗證」', () => {
    const strings = Object.values(texts).flatMap((value) => (typeof value === 'string' ? [value] : Array.isArray(value) ? value.map(String) : []));
    expect(strings.length).toBeGreaterThan(10);
    for (const text of strings) expect(text).not.toMatch(/待法務確認|待訪談驗證/);
  });

  it('版本號格式符合資料庫的檢查', () => {
    expect(PROXY_NOTICE_VERSION).toMatch(/^[A-Za-z0-9._-]{1,40}$/);
    expect(PROXY_STATEMENT_VERSION).toMatch(/^[A-Za-z0-9._-]{1,40}$/);
  });
});

describe('第三版告知（MIL-265）：三項只在委託管理申請顯示', () => {
  const PRACTICE = '安心代管';
  const THREE = '戶籍地址、通訊地址與聯絡電話';

  it('現行版是第三版，格式符合資料庫的檢查', () => {
    expect(PROXY_NOTICE_VERSION).toBe('proxy-notice-v3');
  });

  it('委託管理：目的、類別、利用的對象各補一句，其他段落與第二版逐字相同', () => {
    const v3 = PROXY_NOTICE_V3_PARAGRAPHS;
    const v2 = PROXY_NOTICE_V2_PARAGRAPHS;
    expect(v3).toHaveLength(v2.length);
    const changed = v3.map((paragraph, index) => (paragraph === v2[index] ? -1 : index)).filter((index) => index >= 0);
    expect(changed).toEqual([2, 3, 4]);
    expect(v3[2]).toContain(`四是把你的${THREE}記載在你與{業者}的委託管理契約`);
    expect(v3[3]).toContain(`四是你自己填的${THREE}`);
    expect(v3[4]).toContain(`{業者}也能看到你填的${THREE}。契約會印出這三項。`);
    expect(v3[2]).toContain('蒐集的目的有四項');
    expect(v3[3]).toContain('資料的類別有四類');
  });

  it('住宅包租：全文與第二版逐字相同，不出現三項', () => {
    const other = proxyNoticeParagraphsFor(PRACTICE, 'proxy-notice-v3', 'master_lease');
    expect(other).toEqual(proxyNoticeParagraphsFor(PRACTICE, 'proxy-notice-v2'));
    expect(other.join('')).not.toContain('戶籍地址');
    expect(other.join('')).toContain('蒐集的目的有三項');
  });

  it('委託管理或沒給種類：顯示三項；舊版不論種類都不顯示', () => {
    expect(proxyNoticeParagraphsFor(PRACTICE, 'proxy-notice-v3', 'management').join('')).toContain(THREE);
    expect(proxyNoticeParagraphsFor(PRACTICE, 'proxy-notice-v3').join('')).toContain(THREE);
    for (const version of ['proxy-notice-v1', 'proxy-notice-v2']) {
      expect(proxyNoticeParagraphsFor(PRACTICE, version, 'management').join('')).not.toContain('戶籍地址');
    }
  });

  it('補填頁的句子與全文同一個來源：目的、類別、利用的對象都在全文裡', () => {
    const lines = proxyContactNoticeLinesFor(PRACTICE).join('');
    const full = proxyNoticeParagraphsFor(PRACTICE, 'proxy-notice-v3', 'management').join('');
    for (const part of [`把你的${THREE}記載在你與${PRACTICE}的委託管理契約`, `你自己填的${THREE}`, `${PRACTICE}也能看到你填的${THREE}。契約會印出這三項。`]) {
      expect(lines).toContain(part);
      expect(full).toContain(part);
    }
    expect(lines).not.toContain('{業者}');
    expect(lines).toContain('其他告知事項，與你確認申請時讀過的代辦申請個資告知相同');
  });
});

describe('階段與連結路徑', () => {
  it('階段只有四個值，每個都有顯示文字', () => {
    expect(PROXY_STAGES).toEqual(['awaiting_owner', 'checking', 'check_failed', 'submitted']);
    expect(Object.keys(PROXY_STAGE_LABEL).sort()).toEqual([...PROXY_STAGES].sort());
    expect(PROXY_CHECK_FAILED_NEXT_STEP.length).toBeLessThanOrEqual(40);
  });

  it('連結路徑是 /proxy-confirm/<碼>', () => {
    expect(proxyConfirmLinkPath('abc')).toBe('/proxy-confirm/abc');
  });
});

describe('保留網域的 email', () => {
  it('代辦帳號的 email 是 owner-<小寫 ulid>@proxy.invalid', () => {
    expect(proxyAccountEmail('01ARZ3NDEKTSV4RRFFQ69G5FAV')).toBe('owner-01arz3ndektsv4rrffq69g5fav@proxy.invalid');
  });

  it.each(['a@proxy.invalid', 'a@x.invalid', 'a@INVALID', 'a@Proxy.Invalid.', 'a@sub.proxy.invalid'])('%s 是保留網域', (email) => {
    expect(isReservedEmail(email)).toBe(true);
  });

  it.each(['a@example.com', 'a@invalid.com', 'a@notinvalid', 'invalid', '', null, undefined])('%s 不是保留網域', (email) => {
    expect(isReservedEmail(email as string | null | undefined)).toBe(false);
  });
});

describe('建號文字', () => {
  it('把代填的建號鍵轉成給屋主讀的文字', () => {
    const text = buildingTextOf({ city: 'A', town: '02', section: '0021', buildingNo: '123', subNo: '' });
    expect(text).toMatch(/^.+ .+ .+ 建號 00123-000$/);
  });

  it.each([null, undefined, 'x', [], {}, { city: 'A' }])('存放的值不合格時回 null：%j', (raw) => {
    expect(buildingTextOf(raw)).toBeNull();
  });
});
