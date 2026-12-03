import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { NOTICE_REGION, NOTICE_RESPONSE_DEADLINE, PLATFORM_OPERATOR_NAME } from '../consent/notice-constants';
import { checkItems } from './desk-view';
import { CONSENT_TEMPLATE_VERSIONS, CURRENT_CONSENT_TEMPLATE_VERSION, REJECT_REASONS } from './review';
import { FORM_REQUIREMENTS_NOTE } from './rules';
import {
  CHECK_COVERAGE,
  CONSENT_TEMPLATE_FILE_NAME,
  REJECT_COVERAGE,
  consentTemplateBlocks,
  consentTemplateFieldIds,
  consentTemplateText,
} from './template';

// 同意書範本的內容規則（MIL-269）。範本的欄位要涵蓋審核台的每一個核對項，版本字串與審核台選項同一個來源。

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

// 每個版本的全文雜湊。範本的文字改了，必須新增版本，不得改已發佈版本的文字（與告知文字的規則相同）。
// 這裡的值是各版發佈時算出來的，不是用程式現算的。v2 是空白範本（沒有預填值）的全文。
const PUBLISHED_TEXT_HASHES: Record<string, string> = {
  v1: 'e5fc517e0c79e414786dad02835efc56b5b871cf49d586659260a2b41db59a9d',
  v2: 'ca46c4a835f318084d4743243852a0376030938b056c3bc9c8fc659f3dc5b38d',
};

describe('範本版本', () => {
  it('範本上印的版本是審核台能選的版本', () => {
    const text = consentTemplateText(CURRENT_CONSENT_TEMPLATE_VERSION);
    expect(text).toContain(`範本版本：${CURRENT_CONSENT_TEMPLATE_VERSION}`);
    expect(CONSENT_TEMPLATE_VERSIONS).toContain(CURRENT_CONSENT_TEMPLATE_VERSION);
  });

  it('審核台的每一個版本都有範本內容與已發佈的全文雜湊', () => {
    for (const version of CONSENT_TEMPLATE_VERSIONS) {
      expect(consentTemplateText(version)).toContain(`範本版本：${version}`);
      expect(PUBLISHED_TEXT_HASHES[version], `${version} 缺全文雜湊`).toBeTruthy();
      expect(sha256(consentTemplateText(version)), `${version} 的文字被改了，請新增版本`).toBe(PUBLISHED_TEXT_HASHES[version]);
    }
  });

  it('下載的檔名帶版本', () => {
    expect(CONSENT_TEMPLATE_FILE_NAME(CURRENT_CONSENT_TEMPLATE_VERSION)).toBe(`共有人同意書範本-${CURRENT_CONSENT_TEMPLATE_VERSION}.pdf`);
  });
});

describe('欄位涵蓋審核台的核對項', () => {
  const fields = new Set(consentTemplateFieldIds(CURRENT_CONSENT_TEMPLATE_VERSION));

  it('共有人同意書的每一個核對項都有對應的欄位', () => {
    for (const item of checkItems('consent_letter')) {
      const covered = CHECK_COVERAGE[item.key];
      expect(covered, `${item.key} 沒有對應`).toBeDefined();
      expect(covered!.length).toBeGreaterThan(0);
      for (const id of covered!) expect(fields.has(id), `${item.key} 對應的欄位 ${id} 不在範本`).toBe(true);
    }
  });

  it('每一個退回原因不是有對應的欄位，就是明列不適用', () => {
    for (const reason of REJECT_REASONS) {
      const covered = REJECT_COVERAGE[reason];
      expect(covered, `${reason} 沒有登記`).toBeDefined();
      if (covered === 'not_applicable') continue;
      for (const id of covered) expect(fields.has(id), `${reason} 對應的欄位 ${id} 不在範本`).toBe(true);
    }
  });

  it('有門牌、建號、同意的事項、期間、姓名、應有部分、兩個簽名與簽署日期', () => {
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
      'sign_pii',
      'signed_on',
    ] as const) {
      expect(fields.has(id), id).toBe(true);
    }
  });

  it('同意出租與同意個人資料處理是兩個各自獨立的簽名欄', () => {
    const table = consentTemplateBlocks(CURRENT_CONSENT_TEMPLATE_VERSION).find((b) => b.kind === 'table');
    expect(table).toBeDefined();
    const ids = table!.kind === 'table' ? table!.columns.map((c) => c.id) : [];
    expect(ids).toContain('sign_lease');
    expect(ids).toContain('sign_pii');
    expect(ids.indexOf('sign_lease')).not.toBe(ids.indexOf('sign_pii'));
  });
});

describe('範本的內容限制', () => {
  const text = consentTemplateText(CURRENT_CONSENT_TEMPLATE_VERSION);

  it('不設身分證字號、住址、電話與電子郵件的填寫欄位，並叫同意人不要填', () => {
    const labels = consentTemplateBlocks(CURRENT_CONSENT_TEMPLATE_VERSION).flatMap((b) => {
      if (b.kind === 'field') return [b.label];
      if (b.kind === 'table') return b.columns.map((c) => c.label);
      return [];
    });
    for (const label of labels) expect(label).not.toMatch(/身分證|住址|電話|電子郵件|email|Email/);
    expect(text).toContain('請勿填寫同意人的身分證字號、住址、電話與電子郵件');
    expect(text).toContain(FORM_REQUIREMENTS_NOTE);
  });

  it('告知用的蒐集機關、利用地區與答覆期限取自告知的常數', () => {
    expect(text).toContain(`蒐集機關：${PLATFORM_OPERATOR_NAME}`);
    expect(text).toContain(`利用地區：${NOTICE_REGION}`);
    expect(text).toContain(NOTICE_RESPONSE_DEADLINE);
  });

  it('告知放在簽名表格之前', () => {
    const blocks = consentTemplateBlocks(CURRENT_CONSENT_TEMPLATE_VERSION);
    const noticeIndex = blocks.findIndex((b) => b.kind === 'paragraph' && b.text.startsWith('蒐集機關：'));
    const tableIndex = blocks.findIndex((b) => b.kind === 'table');
    expect(noticeIndex).toBeGreaterThan(-1);
    expect(noticeIndex).toBeLessThan(tableIndex);
  });

  it('依據民法第 820 條第 1 項，不寫契約無效之類的法律效果', () => {
    expect(text).toContain('民法第 820 條第 1 項');
    expect(text).not.toMatch(/無效|視為|擔保|違約金|賠償/);
  });

  it('每一句 40 字以內', () => {
    for (const block of consentTemplateBlocks(CURRENT_CONSENT_TEMPLATE_VERSION)) {
      if (block.kind !== 'paragraph' && block.kind !== 'choice') continue;
      for (const sentence of block.text.split(/[。\n]/)) expect(sentence.length, sentence).toBeLessThanOrEqual(40);
    }
  });
});
