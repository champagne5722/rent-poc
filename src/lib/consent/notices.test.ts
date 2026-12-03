import { describe, expect, it } from 'vitest';
import {
  NOTICE_CATALOG,
  CO_OWNER_DISCLOSURE_LINE,
  NOTICE_TYPES,
  currentNotice,
  findNotice,
  textSha256,
  type NoticeCatalog,
} from './notices';

// MIL-84 AC1：每一種告知都是程式內常數，帶類型與版本。舊版文字標示待法務確認。
// MIL-262 起，使用者看得到的告知有新版，新版全文不含標示（見 notice-texts.test.ts）。

describe('謄本與身分證件個資告知：其他登記所有權人會看到的資料（MIL-225 畫面段二）', () => {
  const versions = NOTICE_CATALOG.transcript_id_pii;

  it('第二版仍留在清單裡，第三版（MIL-262）是目前版本', () => {
    expect(versions.map((v) => v.version)).toEqual([1, 2, 3]);
    expect(currentNotice(NOTICE_CATALOG, 'transcript_id_pii').version).toBe(3);
  });

  it('第一版的文字沒有改（舊的同意紀錄存的是它的雜湊）', () => {
    expect(textSha256(versions[0].text)).toBe('1d697625f102c24a5a2c8dc25988d176194fb759d27beb90f67fb46a792ba8c4');
    expect(versions[0].text).not.toContain('其他登記所有權人');
  });

  it('第二版寫明其他登記所有權人看得到與看不到的資料，放在利用方式之後、利用期間之前', () => {
    const text = versions[1].text;
    expect(text).toContain(CO_OWNER_DISCLOSURE_LINE);
    expect(text).toContain('對方會看到謄本所有權部的遮罩姓名與應有部分');
    expect(text).toContain('對方看不到你的聯絡方式、你上傳的謄本檔、你建立的租賃單位、設備與租金');
    expect(text.indexOf('利用方式：')).toBeLessThan(text.indexOf('其他登記所有權人'));
    expect(text.indexOf('其他登記所有權人')).toBeLessThan(text.indexOf('利用期間：'));
  });

  it('第二版除了多這一段與標示不再寫「第一版」，其餘與第一版相同', () => {
    const strip = (t: string) => t.replace(/^[^\n]*\n\n/, '').replace(CO_OWNER_DISCLOSURE_LINE, '');
    expect(strip(versions[1].text)).toBe(strip(versions[0].text));
    expect(versions[1].text).not.toContain('第一版');
    expect(versions[1].text).toContain('待法務確認');
  });
});

describe('告知文字常數', () => {
  it('八種告知類型齊全', () => {
    expect([...NOTICE_TYPES].sort()).toEqual([
      'case_data_sharing',
      'certificate_pii',
      'co_owner_consent_pii',
      'co_owner_esign_electronic_form',
      'co_owner_esign_pii',
      'esign',
      'request_principal_sharing',
      'transcript_id_pii',
    ]);
  });

  // 沒有人使用的兩份沒有升版，仍是第一版，仍標示待法務確認。其餘四份的新版不含標示，舊版保留標示。
  // 電子簽署用的兩份新告知（#535）第一版就不標示。
  const UPGRADED_FROM = { transcript_id_pii: 3, certificate_pii: 2, co_owner_consent_pii: 2, request_principal_sharing: 2, co_owner_esign_pii: 1, co_owner_esign_electronic_form: 1 } as const;

  it.each(NOTICE_TYPES)('%s：版本從 1 連續遞增，文字非空，舊版標示待法務確認，新版不標示', (type) => {
    const versions = NOTICE_CATALOG[type];
    expect(versions.length).toBeGreaterThanOrEqual(1);
    const firstClean = UPGRADED_FROM[type as keyof typeof UPGRADED_FROM] ?? Infinity;
    versions.forEach((v, i) => {
      expect(v.version).toBe(i + 1);
      expect(v.title.trim()).not.toBe('');
      expect(v.text.trim().length).toBeGreaterThan(50);
      expect(v.legalReview).toBe('pending');
      if (v.version < firstClean) expect(v.text).toContain('待法務確認');
      else expect(v.text).not.toContain('待法務確認');
    });
  });

  it('textSha256 對 UTF-8 位元組取 SHA-256，小寫十六進位（已知向量）', () => {
    expect(textSha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    // 非 ASCII 文字以 UTF-8 計算。期望值由 `printf '告知' | shasum -a 256` 得出
    expect(textSha256('告知')).toBe('30cc834bfca9bbe7aefbf555c08c36be1fc02d6a56d4348ac35c2118204b6e43');
  });

  describe('查版本', () => {
    const catalog: NoticeCatalog = {
      esign: [
        { version: 1, title: 't', text: 'v1 文字', legalReview: 'pending' },
        { version: 2, title: 't', text: 'v2 文字', legalReview: 'approved' },
      ],
      transcript_id_pii: [{ version: 1, title: 't', text: 'x', legalReview: 'pending' }],
      certificate_pii: [{ version: 1, title: 't', text: 'x', legalReview: 'pending' }],
      case_data_sharing: [{ version: 1, title: 't', text: 'x', legalReview: 'pending' }],
      co_owner_consent_pii: [{ version: 1, title: 't', text: 'x', legalReview: 'pending' }],
      request_principal_sharing: [{ version: 1, title: 't', text: 'x', legalReview: 'pending' }],
      co_owner_esign_pii: [{ version: 1, title: 't', text: 'x', legalReview: 'pending' }],
      co_owner_esign_electronic_form: [{ version: 1, title: 't', text: 'x', legalReview: 'pending' }],
    };

    it('currentNotice 回傳最高版本', () => {
      expect(currentNotice(catalog, 'esign').version).toBe(2);
    });
    it('findNotice 找得到舊版，找不到的版本回 undefined', () => {
      expect(findNotice(catalog, 'esign', 1)?.text).toBe('v1 文字');
      expect(findNotice(catalog, 'esign', 3)).toBeUndefined();
      expect(findNotice(catalog, 'esign', 0)).toBeUndefined();
    });
  });
});

describe('申請送出者資料告知（MIL-239）', () => {
  const [v1] = NOTICE_CATALOG.request_principal_sharing; // 第一版。第二版（MIL-262）的檢查在 notice-texts.test.ts

  it('寫明業者接受後會看到姓名與 email，看不到的是組織的其他成員、其他申請與其他物件', () => {
    expect(v1.text).toContain('業者接受你的申請後，業者可以看到你的姓名與電子郵件');
    expect(v1.text).toContain('業者看不到你所屬組織的其他成員，也看不到你的其他申請與其他物件');
  });

  it('寫明蒐集機關、目的、項目、利用方式、利用期間與當事人的權利（個資法第 8 條）', () => {
    for (const heading of ['蒐集機關：', '蒐集目的：', '蒐集項目：', '利用方式：', '利用期間：', '你可以請求查詢、閱覽、複製、補充、更正、停止蒐集處理利用，或刪除這些資料']) {
      expect(v1.text).toContain(heading);
    }
  });
});
