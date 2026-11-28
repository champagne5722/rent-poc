import { describe, expect, it } from 'vitest';
import {
  MANAGEMENT_STATUS_ANNEX_ITEMS,
  MANAGEMENT_STATUS_ANNEX_VERSION,
  STATUS_ANNEX_NOTE_MAX,
  defaultManagementStatusAnnex,
  defaultStatusAnnex,
  managementStatusAnnexIssues,
  managementStatusLabel,
  statusAnnexOf,
  statusAnnexRequired,
  statusAnnexSummary,
} from './index';
import { filledManagementAnnex } from '../management-notice-fixtures';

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
