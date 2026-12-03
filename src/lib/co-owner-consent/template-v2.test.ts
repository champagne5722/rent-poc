import { describe, expect, it } from 'vitest';
import { NOTICE_REGION, NOTICE_RESPONSE_DEADLINE, PLATFORM_OPERATOR_NAME } from '../consent/notice-constants';
import { checkItems } from './desk-view';
import { REJECT_REASONS } from './review';
import {
  CONSENT_MATTERS,
  CONSENT_V2_SIGN_LABEL,
  checkCoverage,
  consentTemplateBlocks,
  consentTemplateFieldIds,
  consentTemplateText,
  rejectCoverage,
  type ConsentPrefillValues,
} from './template';

// 同意書範本 v2（#535）：電子簽署版。v1 的全文雜湊測試在 template.test.ts，照舊通過。

const text = consentTemplateText('v2');

describe('v2 的全文', () => {
  // 全文雜湊測試在 template.test.ts 的 PUBLISHED_TEXT_HASHES，v1 與 v2 一起檢查。

  it('全文不含 v1 的「不蒐集聯絡方式」，也不含 v1 的「請勿填寫」', () => {
    expect(text).not.toContain('不蒐集同意人的聯絡方式');
    expect(text).not.toContain('不蒐集');
    expect(text).not.toContain('請勿填寫');
  });

  it('v1 的全文仍有「不蒐集同意人的聯絡方式」（v1 不動）', () => {
    expect(consentTemplateText('v1')).toContain('本平台不蒐集同意人的聯絡方式。');
  });
});

describe('v2 的本文', () => {
  it('載明簽署人已閱讀個人資料告知並同意採用電子形式，驗證後簽署等於再次確認', () => {
    expect(text).toContain('簽署人已閱讀第四項的個人資料告知，並同意採用電子形式。');
    expect(text).toContain('簽署人在驗證身分後簽署本文件，等於再次確認。');
  });

  it('個資處理的同意不在文件上簽，改在確認頁取得', () => {
    expect(text).toContain('同意個人資料處理，已在簽署前的確認頁取得，不在本文件簽署。');
    expect(text).not.toContain('同意個人資料處理\n簽名或蓋章');
  });

  it('簽章欄位只有一個，簽署日期由簽署服務商的時間填入', () => {
    const blocks = consentTemplateBlocks('v2');
    expect(blocks.filter((b) => b.kind === 'signature')).toHaveLength(1);
    expect(blocks.filter((b) => b.kind === 'table')).toHaveLength(0);
    expect(blocks.find((b) => b.kind === 'signature')).toMatchObject({ id: 'sign_lease', label: CONSENT_V2_SIGN_LABEL });
    expect(text).toContain('簽署日期：以簽署服務商記錄的簽署時間為準。');
    expect(consentTemplateFieldIds('v2')).not.toContain('sign_pii');
  });

  it('簽章用語對齊內政部附件二的「簽章」', () => {
    expect(CONSENT_V2_SIGN_LABEL).toContain('簽章');
  });

  it('有同意的三種事項，與 v1 的文字相同', () => {
    const choices = (version: 'v1' | 'v2') =>
      consentTemplateBlocks(version)
        .filter((b) => b.kind === 'choice')
        .map((b) => (b.kind === 'choice' ? b.text : ''));
    expect(choices('v2')).toEqual(choices('v1'));
    expect(choices('v2')).toHaveLength(CONSENT_MATTERS.length);
  });

  it('依據民法第 820 條第 1 項，不寫契約無效之類的法律效果', () => {
    expect(text).toContain('民法第 820 條第 1 項');
    expect(text).not.toMatch(/無效|視為|擔保|違約金|賠償/);
  });

  it('每一句 40 字以內', () => {
    for (const block of consentTemplateBlocks('v2')) {
      if (block.kind !== 'paragraph' && block.kind !== 'choice') continue;
      for (const sentence of block.text.split(/[。\n]/)) expect(sentence.length, sentence).toBeLessThanOrEqual(40);
    }
  });

  it('不用分號、破折號與 emoji', () => {
    expect(text).not.toMatch(/[—–；;]/);
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe('v2 的個人資料告知', () => {
  const notice = text.slice(text.indexOf('四、個人資料告知'), text.indexOf('五、同意人的確認與簽署'));

  it('九項都寫到：蒐集者、來源、目的、項目、利用對象、利用方式、地區、期間、權利與行使方式', () => {
    for (const part of ['蒐集機關：', '資料來源：申請人', '蒐集目的：', '蒐集項目：', '利用對象：', '利用方式：', '利用地區：', '利用期間：', '權利：', '行使方式：']) {
      expect(notice, part).toContain(part);
    }
  });

  it('蒐集者、地區與答覆期限取自告知的常數', () => {
    expect(notice).toContain(`蒐集機關：${PLATFORM_OPERATOR_NAME}`);
    expect(notice).toContain(`利用地區：${NOTICE_REGION}`);
    expect(notice).toContain(NOTICE_RESPONSE_DEADLINE);
  });

  it('寫明手機號碼與電子郵件的蒐集，以及簽署結束時刪除', () => {
    expect(notice).toContain('手機號碼');
    expect(notice).toContain('電子郵件由申請人選填');
    expect(notice).toContain('手機號碼與電子郵件，在這次簽署結束時刪除');
  });

  it('說明簽署服務商依其條款保存簽署資料，有自己的服務條款與隱私權政策', () => {
    expect(notice).toContain('簽署服務商依其服務條款保存簽署資料');
    expect(notice).toContain('簽署服務商有自己的服務條款與隱私權政策');
  });

  it('寫明可停止採用電子形式，以及「不要再聯絡我」', () => {
    expect(notice).toContain('同意人得停止採用電子形式，改用紙本');
    expect(notice).toContain('不要再聯絡我');
  });

  it('告知放在簽章欄之前', () => {
    const blocks = consentTemplateBlocks('v2');
    const noticeIndex = blocks.findIndex((b) => b.kind === 'paragraph' && b.text.startsWith('蒐集機關：'));
    const signIndex = blocks.findIndex((b) => b.kind === 'signature');
    expect(noticeIndex).toBeGreaterThan(-1);
    expect(noticeIndex).toBeLessThan(signIndex);
  });
});

describe('範本欄位對應表（v2）', () => {
  const fields = new Set(consentTemplateFieldIds('v2'));

  it('共有人同意書的每一個核對項都有對應的欄位，或明列不適用', () => {
    for (const item of checkItems('consent_letter')) {
      const covered = checkCoverage('v2')[item.key];
      expect(covered, `${item.key} 沒有登記`).toBeDefined();
      if (covered === 'not_applicable') continue;
      expect(covered!.length).toBeGreaterThan(0);
      for (const id of covered!) expect(fields.has(id), `${item.key} 對應的欄位 ${id} 不在 v2`).toBe(true);
    }
  });

  it('每一個退回原因不是有對應的欄位，就是明列不適用', () => {
    for (const reason of REJECT_REASONS) {
      const covered = rejectCoverage('v2')[reason];
      expect(covered, `${reason} 沒有登記`).toBeDefined();
      if (covered === 'not_applicable') continue;
      for (const id of covered) expect(fields.has(id), `${reason} 對應的欄位 ${id} 不在 v2`).toBe(true);
    }
  });

  it('同意個人資料處理的簽名在 v2 不適用，其餘與 v1 相同', () => {
    expect(checkCoverage('v2').sign_pii).toBe('not_applicable');
    expect(rejectCoverage('v2').missing_pii_signature).toBe('not_applicable');
    expect(checkCoverage('v1').sign_pii).toEqual(['sign_pii']);
    expect(rejectCoverage('v1').missing_pii_signature).toEqual(['sign_pii']);
    expect(rejectCoverage('v2').address_mismatch).toEqual(rejectCoverage('v1').address_mismatch);
  });

  it('有門牌、建號、租賃單位、三種事項、期間、姓名、應有部分、一個簽章欄與簽署日期', () => {
    for (const id of [
      'property_address',
      'building_no',
      'rental_unit',
      'matter_lease',
      'matter_management',
      'matter_master_lease',
      'period_start',
      'period_end',
      'co_owner_name',
      'co_owner_share',
      'sign_lease',
      'signed_on',
    ] as const) {
      expect(fields.has(id), id).toBe(true);
    }
  });
});

describe('預填的全文', () => {
  const base: ConsentPrefillValues = {
    propertyAddress: '臺北市中正區測試路 1 號 3 樓',
    buildingNo: '1234-000',
    rentalUnit: '整戶',
    matter: 'lease',
    periodStart: '民國 115 年 1 月 1 日',
    periodEnd: '民國 116 年 12 月 31 日',
    coOwnerName: '王小明',
    coOwnerShare: '1/2',
  };

  it('有預填值時印預填的值，沒有時是空白範本的全文', () => {
    const filled = consentTemplateText('v2', base);
    expect(filled).toContain('門牌：臺北市中正區測試路 1 號 3 樓');
    expect(filled).toContain('同意人姓名：王小明');
    expect(filled).not.toBe(text);
    expect(text).not.toContain('王小明');
  });

  it.each(CONSENT_MATTERS)('同意的事項 %s 只勾選自己的那一項', (matter) => {
    const checked = consentTemplateBlocks('v2', { ...base, matter }).filter((b) => b.kind === 'choice' && b.checked);
    expect(checked).toHaveLength(1);
    expect(checked[0]).toMatchObject({ id: matter === 'lease' ? 'matter_lease' : matter === 'management' ? 'matter_management' : 'matter_master_lease' });
  });

  it('預填值不改變欄位 id 與簽章欄的數量', () => {
    expect(consentTemplateFieldIds('v2')).toEqual(consentTemplateBlocks('v2', base).flatMap((b) => ('id' in b && b.id ? [b.id] : [])));
  });
});
