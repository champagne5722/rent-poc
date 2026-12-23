import { describe, expect, it } from 'vitest';
import {
  MANAGEMENT_STATUS_ANNEX_ITEMS,
  MANAGEMENT_STATUS_ANNEX_VERSION,
  STATUS_ANNEX_NOTE_MAX,
  defaultManagementStatusAnnex,
  defaultStatusAnnex,
  managementStatusAnnexIssues,
  managementStatusLabel,
  requiresContentWhenNormal,
  statusAnnexNoteMax,
  statusAnnexInputError,
  statusAnnexOf,
  statusAnnexRequired,
  statusAnnexSummary,
} from './index';
import { filledManagementAnnex, filledManagementAnnexWithContent } from '../management-notice-fixtures';

// 委託管理標的現況確認書（MIL-238，公告應記載事項第八點第一項的附件，共 12 項）。

describe('委託管理現況確認書的項目', () => {
  it('照公告附件的 12 項，項次連號，識別字不重複', () => {
    expect(MANAGEMENT_STATUS_ANNEX_ITEMS).toHaveLength(12);
    expect(MANAGEMENT_STATUS_ANNEX_ITEMS.map((i) => i.point)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(new Set(MANAGEMENT_STATUS_ANNEX_ITEMS.map((i) => i.id)).size).toBe(12);
  });

  it('預設內容：12 列都沒有狀態，標籤與版本在建立時快照', () => {
    const annex = defaultManagementStatusAnnex();
    expect(annex.version).toBe(MANAGEMENT_STATUS_ANNEX_VERSION);
    expect(annex.kind).toBe('management');
    expect(annex.rows).toHaveLength(12);
    expect(annex.rows.every((r) => r.status === null && r.note === '')).toBe(true);
    expect(annex.rows.map((r) => r.label)).toEqual(MANAGEMENT_STATUS_ANNEX_ITEMS.map((i) => i.label));
    // 與租賃的現況確認附件分開，不互相影響
    expect(annex.rows).toHaveLength(12);
    expect(defaultStatusAnnex().rows).toHaveLength(10);
  });

  it('狀態用字依項目：有無違建的正常是「無」，輻射屋未檢測是不適用', () => {
    expect(managementStatusLabel('illegal_structure', 'normal')).toBe('無');
    expect(managementStatusLabel('illegal_structure', 'defect')).toBe('有');
    expect(managementStatusLabel('water_supply', 'defect')).toBe('不正常');
    expect(managementStatusLabel('radiation', 'not_applicable')).toBe('未檢測');
    expect(managementStatusLabel('unnatural_death', 'not_applicable')).toBe('不知道');
    expect(managementStatusLabel('leak', null)).toBe('未填');
    expect(managementStatusLabel('unknown_item', 'normal')).toBe('正常');
  });
});

describe('唯讀摘要', () => {
  it('委託管理的現況確認書用項目自己的狀態用字，租賃的附件維持共用用字', () => {
    const annex = filledManagementAnnex();
    const rows = annex.rows.map((r) => (r.id === 'leak' ? { ...r, status: 'defect' as const, note: '浴室天花板' } : r));
    const lines = statusAnnexSummary({ ...annex, rows });
    expect(lines).toContain('未登記之改建、增建、加建或違建：無');
    expect(lines).toContain('滲漏水：有（浴室天花板）');
    expect(lines).toContain('供水及排水：正常');
    const lease = statusAnnexSummary({ ...defaultStatusAnnex(), rows: [{ id: 'leak', label: '屋頂與牆面有無漏水或滲水', status: 'defect', note: '' }] });
    expect(lease).toEqual(['屋頂與牆面有無漏水或滲水：有瑕疵']);
  });
});

describe('必附條件與印哪一份', () => {
  it('委託管理合約：範本 v3 起必附，v2 以下與沒帶範本版本的呼叫端不附', () => {
    expect(statusAnnexRequired(undefined, 'management', { templateVersion: 3 })).toBe(true);
    expect(statusAnnexRequired(undefined, 'management', { templateVersion: 4 })).toBe(true);
    expect(statusAnnexRequired(undefined, 'management', { templateVersion: 2 })).toBe(false);
    expect(statusAnnexRequired(undefined, 'management', {})).toBe(false);
    expect(statusAnnexRequired(undefined, 'management')).toBe(false);
  });

  it('包租合約仍不附，租賃類合約的判斷不看範本版本', () => {
    expect(statusAnnexRequired(undefined, 'master_lease', { templateVersion: 3 })).toBe(false);
    expect(statusAnnexRequired(undefined, 'lease')).toBe(false);
  });

  it('草稿印已存的內容，沒有內容時印委託管理的預設清單（12 項）', () => {
    const annex = statusAnnexOf('draft', 'management', { templateVersion: 3 });
    expect(annex?.rows).toHaveLength(12);
    const saved = filledManagementAnnex();
    expect(statusAnnexOf('draft', 'management', { templateVersion: 3, statusAnnex: saved })).toBe(saved);
  });

  it('送簽之後只印凍結的內容，沒有內容就不印', () => {
    const saved = filledManagementAnnex();
    expect(statusAnnexOf('awaiting_tenant', 'management', { templateVersion: 3, statusAnnex: saved })).toBe(saved);
    expect(statusAnnexOf('awaiting_tenant', 'management', { templateVersion: 3 })).toBeNull();
  });

  it('v2 以下不印，欄位留有內容也不印', () => {
    expect(statusAnnexOf('draft', 'management', { templateVersion: 2, statusAnnex: filledManagementAnnex() })).toBeNull();
  });
});

describe('完整性檢查', () => {
  it('沒有內容視為 12 項都沒填', () => {
    expect(managementStatusAnnexIssues(undefined)).toEqual(['現況確認書尚有 12 項未填狀態']);
  });

  it('填完且沒有瑕疵：沒有問題', () => {
    expect(managementStatusAnnexIssues(filledManagementAnnex())).toEqual([]);
  });

  it('選了有的項目要有備註，備註不超過字數上限', () => {
    const annex = filledManagementAnnex();
    const rows = annex.rows.map((r) => (r.id === 'leak' ? { ...r, status: 'defect' as const } : r));
    expect(managementStatusAnnexIssues({ ...annex, rows })).toEqual(['現況確認書「滲漏水」選了「有」，請填備註說明']);
    const withNote = rows.map((r) => (r.id === 'leak' ? { ...r, note: '浴室天花板，由委託人修繕後交屋' } : r));
    expect(managementStatusAnnexIssues({ ...annex, rows: withNote })).toEqual([]);
    const tooLong = rows.map((r) => (r.id === 'leak' ? { ...r, note: '長'.repeat(STATUS_ANNEX_NOTE_MAX + 1) } : r));
    expect(managementStatusAnnexIssues({ ...annex, rows: tooLong })).toEqual([`現況確認書「滲漏水」的備註不得超過 ${STATUS_ANNEX_NOTE_MAX} 字`]);
  });

  it('只記載性質的項目不得選有瑕疵', () => {
    const annex = filledManagementAnnex();
    const rows = annex.rows.map((r) => (r.id === 'layout' ? { ...r, status: 'defect' as const, note: '說明' } : r));
    expect(managementStatusAnnexIssues({ ...annex, rows })).toEqual(['現況確認書「建物型態與現況格局」不得選有瑕疵']);
  });

  it('缺少項目時列出缺幾項', () => {
    const annex = filledManagementAnnex();
    expect(managementStatusAnnexIssues({ ...annex, rows: annex.rows.slice(0, 10) })).toEqual(['現況確認書缺少 2 個項目']);
  });
});

// #1313：範本 v5 起，選「已記載」的項目必須寫出內容，備註的上限放寬到能寫完公告要求的內容。
describe('範本 v5：選「已記載」必須寫內容（#1313）', () => {
  const V5 = { templateVersion: 5 } as const;
  const V4 = { templateVersion: 4 } as const;
  const RECORDED = ['建物型態與現況格局', '車位種類、編號與權狀', '公寓大廈規約或住戶應遵行事項', '管理費與停車位管理費', '附屬設備項目'];

  it('v5：已記載而備註空白，逐項列出是哪一項', () => {
    expect(managementStatusAnnexIssues(filledManagementAnnex(), V5)).toEqual(
      RECORDED.map((label) => `現況確認書「${label}」選了「已記載」，請填寫內容`),
    );
  });

  it('v5：備註只有空白字元也算沒寫', () => {
    const annex = filledManagementAnnexWithContent();
    const rows = annex.rows.map((r) => (r.id === 'layout' ? { ...r, note: '   ' } : r));
    expect(managementStatusAnnexIssues({ ...annex, rows }, V5)).toEqual(['現況確認書「建物型態與現況格局」選了「已記載」，請填寫內容']);
  });

  it('v5：內容都寫了，沒有問題', () => {
    expect(managementStatusAnnexIssues(filledManagementAnnexWithContent(), V5)).toEqual([]);
  });

  it('v5：選「無車位」「無規約」「無附屬設備」這類不適用的狀態，不必寫內容', () => {
    const annex = filledManagementAnnexWithContent();
    const rows = annex.rows.map((r) => (r.id === 'parking' || r.id === 'equipment' ? { ...r, status: 'not_applicable' as const, note: '' } : r));
    expect(managementStatusAnnexIssues({ ...annex, rows }, V5)).toEqual([]);
  });

  it('v4 以下維持原樣：已記載的備註空白可以送簽', () => {
    expect(managementStatusAnnexIssues(filledManagementAnnex(), V4)).toEqual([]);
    expect(managementStatusAnnexIssues(filledManagementAnnex())).toEqual([]);
  });

  it('備註字數上限：v5 是 200 字，v4 以下與租賃的附件維持 30 字', () => {
    expect(statusAnnexNoteMax('management', V5)).toBe(200);
    expect(statusAnnexNoteMax('management', V4)).toBe(STATUS_ANNEX_NOTE_MAX);
    expect(statusAnnexNoteMax('sublease', V5)).toBe(STATUS_ANNEX_NOTE_MAX);
    const annex = filledManagementAnnexWithContent();
    const rows = (note: string) => annex.rows.map((r) => (r.id === 'leak' ? { ...r, status: 'defect' as const, note } : r));
    expect(managementStatusAnnexIssues({ ...annex, rows: rows('長'.repeat(200)) }, V5)).toEqual([]);
    expect(managementStatusAnnexIssues({ ...annex, rows: rows('長'.repeat(201)) }, V5)).toEqual(['現況確認書「滲漏水」的備註不得超過 200 字']);
  });

  it('存草稿的形狀檢查依上限判斷', () => {
    const annex = filledManagementAnnexWithContent();
    const long = { ...annex, rows: annex.rows.map((r) => (r.id === 'layout' ? { ...r, note: '長'.repeat(120) } : r)) };
    expect(statusAnnexInputError(long, 200)).toBeNull();
    expect(statusAnnexInputError(long)).toBe('現況確認附件「建物型態與現況格局」的備註不得超過 30 字');
  });

  it('預設清單的版本是項目清單版本（範本 v5 不另編版）', () => {
    expect(defaultManagementStatusAnnex().version).toBe(MANAGEMENT_STATUS_ANNEX_VERSION);
  });

  it('選正常狀態必須寫內容的是這五項，由項目的欄位決定，與狀態用字無關', () => {
    expect(MANAGEMENT_STATUS_ANNEX_ITEMS.filter((item) => item.contentRequiredWhenNormal).map((item) => item.id)).toEqual(['layout', 'parking', 'bylaws', 'fees', 'equipment']);
    for (const item of MANAGEMENT_STATUS_ANNEX_ITEMS) {
      expect(requiresContentWhenNormal(item.id)).toBe(!!item.contentRequiredWhenNormal);
    }
    expect(requiresContentWhenNormal('不存在')).toBe(false);
  });
});
