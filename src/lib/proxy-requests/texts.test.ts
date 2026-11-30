import { describe, expect, it } from 'vitest';
import { isReservedEmail, proxyAccountEmail } from '../auth/reserved-email';
import * as texts from './texts';
import { buildingTextOf } from './building-text';
import { proxyConfirmLinkPath } from './code';
import { PROXY_CHECK_FAILED_NEXT_STEP, PROXY_STAGES, PROXY_STAGE_LABEL } from './stage';
import {
  PROXY_CONSENT_SENTENCE,
  PROXY_NOTICE_PARAGRAPHS,
  PROXY_NOTICE_VERSION,
  PROXY_STATEMENT_SENTENCES,
  PROXY_STATEMENT_VERSION,
  proxyConsentSentenceFor,
  proxyNoticeParagraphsFor,
  proxyStatementSentencesFor,
} from './texts';

// 代辦申請確認頁的固定文字（MIL-258）：每句 40 字以內、不用破折號與分號、沒有留下未替換的佔位、有獨立的同意句。

const sentencesOf = (text: string) => text.split(/(?<=。)/).map((s) => s.trim()).filter(Boolean);

describe('告知與確認文字', () => {
  const all = [...PROXY_NOTICE_PARAGRAPHS, ...PROXY_STATEMENT_SENTENCES, PROXY_CONSENT_SENTENCE];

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
