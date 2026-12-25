import { describe, expect, it } from 'vitest';
import { DEFAULT_TEMPLATE, LEASE_TEMPLATE_V7, SUBLEASE_TEMPLATE, SUBLEASE_TEMPLATE_V4, SUBLEASE_TEMPLATE_V5, DEFAULT_TEMPLATE_V2, DEFAULT_TEMPLATE_V3, DEFAULT_TEMPLATE_V4, DEFAULT_TEMPLATE_V5, MASTER_LEASE_TEMPLATE, MASTER_LEASE_TEMPLATE_V3, MASTER_LEASE_TEMPLATE_V4, MASTER_LEASE_TEMPLATE_V6, OPTIONAL_CLAUSES } from './clause-library';
import {
  boundTemplateOf,
  NEW_DRAFT_VERSION_CAP,
  TEMPLATES,
  currentTemplate,
  isLegalReviewed,
  latestTemplate,
  optionalClausesFor,
  templatesFor,
} from './template-registry';

// 範本登錄（MIL-73）：範本依合約類型查詢，法務審閱旗標在範本登錄，不在合約上。

describe('範本依合約類型查詢', () => {
  it('租賃合約的範本是住宅租賃契約書 v6，登錄保留 v2 到 v5 給已建立的合約（MIL-204、MIL-226、MIL-242、#586）', () => {
    const template = currentTemplate('lease');
    expect(template).toMatchObject({ id: 'residential-lease', name: '住宅租賃契約書', version: 6, legalReviewed: false });
    expect(template).toBe(DEFAULT_TEMPLATE);
    expect(templatesFor('lease')).toEqual([DEFAULT_TEMPLATE_V2, DEFAULT_TEMPLATE_V3, DEFAULT_TEMPLATE_V4, DEFAULT_TEMPLATE_V5, DEFAULT_TEMPLATE, LEASE_TEMPLATE_V7]);
  });

  it('改名前的租賃範本 v5 維持舊名「住宅租賃契約」（#586，已建立的合約不改寫）', () => {
    expect(DEFAULT_TEMPLATE_V5).toMatchObject({ id: 'residential-lease', name: '住宅租賃契約', version: 5 });
    expect(DEFAULT_TEMPLATE_V4.name).toBe('住宅租賃契約');
  });

  it('租賃合約的選用條款庫是原本那四條', () => {
    expect(optionalClausesFor('lease').map((c) => c.id)).toEqual(['pet', 'sublet', 'early-exit', 'utilities']);
    expect(optionalClausesFor('lease')).toBe(OPTIONAL_CLAUSES);
  });

  it('委託管理合約的範本是租賃住宅委託管理契約書 v6，依公告逐點撰寫，沒有選用條款，登錄保留 v1 到 v5（MIL-238、#586、#1313、#1321）', () => {
    expect(currentTemplate('management')).toMatchObject({
      id: 'management-agreement',
      name: '租賃住宅委託管理契約書',
      version: 6,
      legalReviewed: false,
    });
    expect(currentTemplate('management')?.note).toContain('應記載及不得記載事項');
    expect(templatesFor('management').map((t) => t.version)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(boundTemplateOf('management', { templateId: 'management-agreement', templateVersion: 5 })?.name).toBe('租賃住宅委託管理契約書');
    expect(boundTemplateOf('management', { templateId: 'management-agreement', templateVersion: 4 })?.name).toBe('租賃住宅委託管理契約書');
    expect(boundTemplateOf('management', { templateId: 'management-agreement', templateVersion: 3 })?.name).toBe('委託管理租賃住宅契約書');
    expect(optionalClausesFor('management')).toEqual([]);
  });

  it('委託管理 v1、v2 維持原本的說明，已建立的合約查得到它們', () => {
    expect(boundTemplateOf('management', { templateId: 'management-agreement', templateVersion: 2 })?.note).toContain('簡化示意條文');
    expect(boundTemplateOf('management', { templateId: 'management-agreement', templateVersion: 1 })?.name).toBe('委託管理契約');
  });
});

describe('新草稿綁的版本上限（#1335）', () => {
  it('DEFAULT_TEMPLATE 必須等於住宅租賃的新草稿範本：打開上限時要一起改 DEFAULT_TEMPLATE（clause-library 不能引用本檔，用這個測試鎖住兩處一致）', () => {
    expect(DEFAULT_TEMPLATE).toBe(currentTemplate('lease'));
    // 上限拿掉後，新草稿綁 v7，但沒帶範本的 bindTemplate 仍綁 DEFAULT_TEMPLATE，兩者不一致：這時這個測試必須失敗
    expect(currentTemplate('lease', TEMPLATES, {})).not.toBe(DEFAULT_TEMPLATE);
  });

  it('住宅租賃登錄到 v7，新草稿仍綁 v6；上限在 NEW_DRAFT_VERSION_CAP，沒帶範本的綁定函式用 DEFAULT_TEMPLATE', () => {
    expect(NEW_DRAFT_VERSION_CAP).toEqual({ lease: 6, master_lease: 5, sublease: 3 });
    expect(latestTemplate('lease')).toBe(LEASE_TEMPLATE_V7);
    expect(currentTemplate('lease')).toBe(DEFAULT_TEMPLATE);
    expect(currentTemplate('lease', TEMPLATES, {})).toBe(LEASE_TEMPLATE_V7);
    expect(boundTemplateOf('lease', { templateId: 'residential-lease', templateVersion: 7 })).toBe(LEASE_TEMPLATE_V7);
    expect(isLegalReviewed('lease', { templateId: 'residential-lease', templateVersion: 7 })).toBe(false);
  });

  it('其他合約類型也用同一張表', () => {
    expect(currentTemplate('sublease')?.version).toBe(3);
    expect(currentTemplate('sublease', TEMPLATES, { sublease: 2 })?.version).toBe(2);
  });

  it('住宅包租登錄到 v6（#1316），新草稿仍綁 v5；明確綁 v6 的合約查得到，而且是未審閱', () => {
    expect(latestTemplate('master_lease')).toBe(MASTER_LEASE_TEMPLATE_V6);
    expect(MASTER_LEASE_TEMPLATE_V6.version).toBe(6);
    expect(currentTemplate('master_lease')).toBe(MASTER_LEASE_TEMPLATE);
    expect(currentTemplate('master_lease', TEMPLATES, {})).toBe(MASTER_LEASE_TEMPLATE_V6);
    expect(boundTemplateOf('master_lease', { templateId: 'master-lease-agreement', templateVersion: 6 })).toBe(MASTER_LEASE_TEMPLATE_V6);
    expect(isLegalReviewed('master_lease', { templateId: 'master-lease-agreement', templateVersion: 6 })).toBe(false);
  });

  it('住宅轉租登錄到 v5（#1319），新草稿仍綁 v3；明確綁 v4、v5 的合約查得到各自的版本', () => {
    expect(latestTemplate('sublease')).toBe(SUBLEASE_TEMPLATE_V5);
    expect(currentTemplate('sublease')).toBe(SUBLEASE_TEMPLATE);
    expect(currentTemplate('sublease', TEMPLATES, {})).toBe(SUBLEASE_TEMPLATE_V5);
    expect(boundTemplateOf('sublease', { templateId: 'sublease-agreement', templateVersion: 5 })).toBe(SUBLEASE_TEMPLATE_V5);
    expect(isLegalReviewed('sublease', { templateId: 'sublease-agreement', templateVersion: 5 })).toBe(false);
    expect(boundTemplateOf('sublease', { templateId: 'sublease-agreement', templateVersion: 4 })).toBe(SUBLEASE_TEMPLATE_V4);
    expect(boundTemplateOf('sublease', { templateId: 'sublease-agreement', templateVersion: 3 })).toBe(SUBLEASE_TEMPLATE);
    expect(isLegalReviewed('sublease', { templateId: 'sublease-agreement', templateVersion: 4 })).toBe(false);
  });
});

describe('合約綁定的範本版本', () => {
  it('依合約綁的 templateId 與 templateVersion 找到登錄的範本', () => {
    expect(boundTemplateOf('lease', { templateId: 'residential-lease', templateVersion: 6 })).toBe(DEFAULT_TEMPLATE);
    expect(boundTemplateOf('lease', { templateId: 'residential-lease', templateVersion: 5 })).toBe(DEFAULT_TEMPLATE_V5);
    expect(boundTemplateOf('lease', { templateId: 'residential-lease', templateVersion: 4 })).toBe(DEFAULT_TEMPLATE_V4);
    expect(boundTemplateOf('lease', { templateId: 'residential-lease', templateVersion: 3 })).toBe(DEFAULT_TEMPLATE_V3);
    expect(boundTemplateOf('lease', { templateId: 'residential-lease', templateVersion: 2 })).toBe(DEFAULT_TEMPLATE_V2);
  });

  it('包租合約的範本是 v5，轉租是 v3，v2 保留舊名（#586、#1315）', () => {
    expect(currentTemplate('master_lease')).toMatchObject({ name: '住宅包租契約書', version: 5 });
    expect(currentTemplate('sublease')).toMatchObject({ name: '住宅轉租契約書', version: 3 });
    expect(templatesFor('master_lease').map((t) => [t.version, t.name])).toEqual([[1, '住宅包租契約'], [2, '住宅包租契約'], [3, '住宅包租契約書'], [4, '住宅包租契約書'], [5, '住宅包租契約書'], [6, '住宅包租契約書']]);
    expect(templatesFor('sublease').map((t) => [t.version, t.name])).toEqual([[1, '住宅轉租契約'], [2, '住宅轉租契約'], [3, '住宅轉租契約書'], [4, '住宅轉租契約書'], [5, '住宅轉租契約書']]);
  });

  it('包租合約新草稿綁的版本是 v5，已綁 v3、v4 的合約仍用原本的版本（#855、#1315）', () => {
    expect(currentTemplate('master_lease')).toBe(MASTER_LEASE_TEMPLATE);
    expect(MASTER_LEASE_TEMPLATE.version).toBe(5);
    expect(boundTemplateOf('master_lease', { templateId: 'master-lease-agreement', templateVersion: 3 })).toBe(MASTER_LEASE_TEMPLATE_V3);
    expect(boundTemplateOf('master_lease', { templateId: 'master-lease-agreement', templateVersion: 4 })).toBe(MASTER_LEASE_TEMPLATE_V4);
  });

  it('登錄查不到的版本回 null：早期沒綁版本的草稿、已不在登錄的舊版', () => {
    expect(boundTemplateOf('lease', {})).toBeNull();
    expect(boundTemplateOf('lease', { templateId: 'residential-lease', templateVersion: 1 })).toBeNull();
    expect(boundTemplateOf('lease', { templateId: 'other', templateVersion: 2 })).toBeNull();
  });

  it('不同合約類型不互相借用範本', () => {
    expect(boundTemplateOf('management', { templateId: 'residential-lease', templateVersion: 2 })).toBeNull();
  });
});

describe('法務審閱旗標', () => {
  it('現有租賃範本是未審閱', () => {
    expect(DEFAULT_TEMPLATE.legalReviewed).toBe(false);
    expect(isLegalReviewed('lease', { templateId: 'residential-lease', templateVersion: 6 })).toBe(false);
    expect(isLegalReviewed('lease', { templateId: 'residential-lease', templateVersion: 5 })).toBe(false);
    expect(isLegalReviewed('lease', { templateId: 'residential-lease', templateVersion: 4 })).toBe(false);
    expect(isLegalReviewed('lease', { templateId: 'residential-lease', templateVersion: 3 })).toBe(false);
  });

  it('查不到範本一律視為未審閱', () => {
    expect(isLegalReviewed('lease', {})).toBe(false);
    expect(isLegalReviewed('management', {})).toBe(false);
  });
});

describe('審閱過的範本', () => {
  const reviewed = {
    lease: [{ ...DEFAULT_TEMPLATE, legalReviewed: true }],
    management: [],
    master_lease: [],
    sublease: [], letting_mandate: []
  };

  it('旗標為 true 的範本，綁定它的合約算已審閱', () => {
    expect(isLegalReviewed('lease', { templateId: 'residential-lease', templateVersion: DEFAULT_TEMPLATE.version }, reviewed)).toBe(true);
  });

  it('審閱的是登錄的那個版本，不外溢到別的版本', () => {
    expect(isLegalReviewed('lease', { templateId: 'residential-lease', templateVersion: 1 }, reviewed)).toBe(false);
  });
});
