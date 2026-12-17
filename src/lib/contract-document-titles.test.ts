import { describe, expect, it } from 'vitest';
import {
  CONTRACT_DOCUMENT_NAMES,
  DOCUMENT_NAME_CURRENT_SINCE_VERSION,
  PREVIOUS_DOCUMENT_NAMES,
  STATUTORY_TITLES_SINCE_VERSION,
  documentNameAtVersion,
  documentNameOf,
  partyLabels,
  signerRoleTitle,
  usesStatutoryTitles,
  type ContractType,
} from './labels';
import { buildContractClauses, documentUsesStatutoryTitles } from './contract-clauses';
import { contractPdfRenderer } from './contract-pdf';
import { contractTypeDefinition, initialFieldsFor } from './contract-types';
import { snapshotClauses } from './clause-library';
import { buildManagementClauses } from './management-clauses';
import type { MandateItem } from './mandate-schedule';
import { defaultStatusAnnex } from './status-annex';
import { currentTemplate, templatesFor } from './template-registry';
import type {
  ContractFields,
  LeaseContractFields,
  ManagementContractFields,
  MasterLeaseContractFields,
  Property,
  SubleaseContractFields,
} from './types';

// 合約文件與簽署欄用法定稱謂與法定文件名（MIL-204、ADR-0030 決議 1、7）。
// 新版範本的 PDF 不印「甲方」「乙方」。舊版範本的合約維持原文，已建立與已完成的合約不因平台改版而改變（ADR-0005）。

// 委託租賃契約書只有一版範本，條文與版面由 src/lib/letting-mandate 的測試比對
type RenamedType = Exclude<ContractType, 'letting_mandate'>;
const TYPES: readonly RenamedType[] = ['lease', 'management', 'master_lease', 'sublease'];

const PROPERTY: Property = {
  id: '01HZ0000000000000000000007',
  rental_unit_id: '01HZ0000000000000000000008',
  unit: null,
  archived_at: null,
  anchor: null,
  verification_status: 'verified',
  stage: 'property',
  source: null,
  name: '信義小宅',
  address: '台北市信義區松仁路 1 號',
  type: '套房',
  size: 12.5,
  default_rent: 18000,
  note: '',
  equipment: [],
  created_at: '2026-01-01 00:00:00',
  updated_at: null,
};

const ITEMS: MandateItem[] = [
  { propertyId: '7', propertyName: '信義小宅', propertyAddress: '台北市信義區松仁路 1 號', scopes: ['rent_collection', 'repair'] },
];

/** 兩方當事人填好的欄位，綁平台目前的範本版本。選用條款勾「寵物飼養」，條文快照一併檢查。 */
function fieldsOf(type: ContractType): ContractFields {
  const base = initialFieldsFor(type, {
    property: PROPERTY,
    equipmentAnnex: [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '' }],
  });
  if (type === 'management') {
    return {
      ...(base as ManagementContractFields),
      mandatorName: '陳屋主',
      mandatorEmail: 'owner@example.com',
      mandataryName: '王建國',
      mandataryEmail: 'wang@example.com',
      termStart: '2027-01-01',
      termEnd: '2027-12-31',
      feeMode: 'monthly_fixed',
      feeValue: 3000,
    };
  }
  const lease = {
    ...(base as LeaseContractFields | MasterLeaseContractFields | SubleaseContractFields),
    landlordName: '位置一號',
    landlordEmail: 'a@example.com',
    tenantName: '位置二號',
    tenantEmail: 'b@example.com',
    startDate: '2027-01-01',
    endDate: '2027-12-31',
  };
  return type === 'lease' ? { ...lease, clauses: snapshotClauses(['pet', 'sublet', 'utilities']) } : lease;
}

/** 範本版本比改印法定稱謂的版本低一版：法定稱謂改版之前的合約。 */
function legacyFieldsOf(type: ContractType): ContractFields {
  return { ...fieldsOf(type), templateVersion: STATUTORY_TITLES_SINCE_VERSION[type] - 1 };
}

async function pdfPages(type: ContractType, fields: ContractFields): Promise<string[]> {
  const renderer = contractPdfRenderer(type)!;
  const attachments =
    type === 'management'
      ? { mandateItems: ITEMS }
      : type === 'lease' || type === 'sublease'
        ? { statusAnnex: defaultStatusAnnex() }
        : {};
  const bytes = await renderer.render(fields, {}, attachments);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push((content.items as { str: string }[]).map((item) => item.str).join(''));
  }
  return pages;
}

describe('法定文件名與稱謂集中在 labels', () => {
  it('五種合約的法定文件名（#586：照內政部範本的名稱）', () => {
    expect(CONTRACT_DOCUMENT_NAMES).toEqual({
      lease: '住宅租賃契約書',
      management: '租賃住宅委託管理契約書',
      master_lease: '住宅包租契約書',
      sublease: '住宅轉租契約書',
      letting_mandate: '房屋委託租賃契約書',
    });
  });

  it('改名前的法定文件名保留在 PREVIOUS_DOCUMENT_NAMES，依範本版本取用', () => {
    expect(PREVIOUS_DOCUMENT_NAMES).toEqual({
      lease: '住宅租賃契約',
      management: '委託管理租賃住宅契約書',
      master_lease: '住宅包租契約',
      sublease: '住宅轉租契約',
      letting_mandate: '房屋委託租賃契約書',
    });
    for (const type of TYPES) {
      const since = DOCUMENT_NAME_CURRENT_SINCE_VERSION[type];
      expect(documentNameAtVersion(type, since)).toBe(CONTRACT_DOCUMENT_NAMES[type]);
      expect(documentNameAtVersion(type, since - 1)).toBe(PREVIOUS_DOCUMENT_NAMES[type]);
    }
  });

  it('現行範本版本取用新名稱，登錄的範本名稱隨版本', () => {
    for (const type of TYPES) {
      const templates = templatesFor(type);
      for (const t of templates.filter((x) => x.version >= STATUTORY_TITLES_SINCE_VERSION[type])) {
        expect(t.name, `${type} v${t.version}`).toBe(documentNameAtVersion(type, t.version));
      }
    }
  });

  it.each(TYPES)('%s：類型定義的 documentName、範本名稱都讀同一份', (type) => {
    expect(contractTypeDefinition(type).documentName).toBe(documentNameOf(type));
    expect(currentTemplate(type)!.name).toBe(documentNameOf(type));
  });

  it.each([
    ['lease', '出租人', '承租人'],
    ['management', '委託人', '受託人'],
    ['master_lease', '出租人', '包租業'],
    ['sublease', '包租業', '承租人'],
  ] as const)('%s：簽署角色的稱謂是 %s 與 %s，執業人員仍是執業人員', (type, partyA, partyB) => {
    expect(signerRoleTitle('party_a', type)).toBe(partyA);
    expect(signerRoleTitle('party_b', type)).toBe(partyB);
    expect(signerRoleTitle('practitioner', type)).toBe('執業人員');
    expect(partyLabels(type)).toMatchObject({ partyA, partyB });
  });

  it.each(TYPES)('%s：平台目前的範本版本印法定稱謂，改印法定稱謂的前一版不改', (type) => {
    const current = currentTemplate(type)!;
    // 租賃範本 v4（MIL-226）起另外印權利範圍，法定稱謂仍是 v3 起
    expect(STATUTORY_TITLES_SINCE_VERSION[type]).toBeLessThanOrEqual(current.version);
    expect(usesStatutoryTitles(type, current.version)).toBe(true);
    expect(usesStatutoryTitles(type, STATUTORY_TITLES_SINCE_VERSION[type] - 1)).toBe(false);
  });

  it('沒綁版本的早期合約視為 v1，維持原文', () => {
    for (const type of TYPES) expect(documentUsesStatutoryTitles(type, {})).toBe(false);
  });
});

describe('新版範本的 PDF：標題與稱謂是法定名稱，不印甲方、乙方', () => {
  const expected: Record<RenamedType, { heading: string; partyA: string; partyB: string }> = {
    lease: { heading: '住宅租賃契約書出租人：', partyA: '出租人：位置一號', partyB: '承租人：位置二號' },
    management: { heading: '租賃住宅委託管理契約書委託人：', partyA: '委託人：陳屋主', partyB: '受託人：王建國' },
    master_lease: { heading: '住宅包租契約書出租人：', partyA: '出租人：位置一號', partyB: '包租業：位置二號' },
    sublease: { heading: '住宅轉租契約書包租業：', partyA: '包租業：位置一號', partyB: '承租人：位置二號' },
  };

  it.each(TYPES)('%s', async (type) => {
    const pages = await pdfPages(type, fieldsOf(type));
    const all = pages.join('\n');
    expect(pages[0].replace(/\s/g, '').startsWith(expected[type].heading)).toBe(true);
    const signature = pages.find((page) => page.includes('立契約書人'))!;
    expect(signature).toContain(expected[type].partyA);
    expect(signature).toContain(expected[type].partyB);
    // 租賃合約自管時只有兩方，沒有執業人員席位（見下方分流案例）
    if (type !== 'lease') expect(signature).toContain('執業人員：');
    expect(all).not.toContain('甲方');
    expect(all).not.toContain('乙方');
  }, 30000);

  it('租賃合約有執業人員席位時：簽署欄印出租人、承租人與執業人員（法定稱謂）', async () => {
    const fields: LeaseContractFields = {
      ...(fieldsOf('lease') as LeaseContractFields),
      routing: { caseKind: 'sublease', brokerMediated: false },
    };
    const pages = await pdfPages('lease', fields);
    const signature = pages.find((page) => page.includes('立契約書人'))!;
    expect(signature).toContain('出租人：位置一號');
    expect(signature).toContain('承租人：位置二號');
    expect(signature).toContain('執業人員：＿＿＿＿＿＿（租賃住宅管理人員）');
    expect(pages.join('\n')).not.toMatch(/甲方|乙方/);
  }, 30000);

  it('租賃合約：附件頁（設備、現況確認）與選用條款的快照也不印甲方、乙方', async () => {
    const fields = fieldsOf('lease') as LeaseContractFields;
    const pages = await pdfPages('lease', fields);
    expect(pages.join('\n')).toContain('所列設備由出租人於交屋時點交予承租人使用');
    expect(fields.clauses?.map((c) => c.version)).toEqual([2, 2, 2]);
    for (const clause of buildContractClauses(fields)) {
      expect(`${clause.title}${clause.body}`).not.toMatch(/甲方|乙方/);
    }
  }, 30000);

  it('委託管理合約：條文與附件頁用委託人、受託人', async () => {
    const fields = fieldsOf('management') as ManagementContractFields;
    for (const clause of buildManagementClauses(fields)) {
      expect(`${clause.title}${clause.body}`).not.toMatch(/甲方|乙方/);
    }
    // 範本 v3（MIL-238）起第一條是契約審閱期間，委託標的在第二條
    expect(buildManagementClauses(fields, ITEMS)[0].body).toContain('經委託人攜回審閱');
    const all = (await pdfPages('management', fields)).join('\n');
    expect(all).toContain('列明委託人委託受託人管理之租賃單位');
  }, 30000);

  it('委託管理 v2：第一條維持「委託人委託受託人管理」，法定稱謂不變', async () => {
    const v2 = { ...fieldsOf('management'), templateVersion: 2 } as ManagementContractFields;
    expect(buildManagementClauses(v2)[0].body).toContain('委託人委託受託人管理');
    const all = (await pdfPages('management', v2)).join('\n');
    expect(all).toContain('列明委託人委託受託人管理之租賃單位');
    expect(all).not.toContain('現況確認');
  }, 30000);
});

describe('改名前的範本版本：標題維持當時的法定文件名（#586，已完成的合約不改寫）', () => {
  const titles: Record<RenamedType, string> = {
    lease: '住宅租賃契約出租人：',
    management: '委託管理租賃住宅契約書委託人：',
    master_lease: '住宅包租契約出租人：',
    sublease: '住宅轉租契約包租業：',
  };

  it.each(TYPES)('%s：改名前一版的標題是舊名，改名的版本起是新名', async (type) => {
    const since = DOCUMENT_NAME_CURRENT_SINCE_VERSION[type];
    expect(since).toBeGreaterThan(STATUTORY_TITLES_SINCE_VERSION[type]);
    const before = await pdfPages(type, { ...fieldsOf(type), templateVersion: since - 1 } as ContractFields);
    expect(before[0].replace(/\s/g, '').startsWith(titles[type])).toBe(true);
    const after = await pdfPages(type, { ...fieldsOf(type), templateVersion: since } as ContractFields);
    expect(after[0].replace(/\s/g, '').startsWith(titles[type].replace(PREVIOUS_DOCUMENT_NAMES[type], CONTRACT_DOCUMENT_NAMES[type]))).toBe(true);
  }, 30000);

  it.each(TYPES)('%s：新建合約綁最新範本，版本是改名的版本以上', (type) => {
    expect(currentTemplate(type)!.version).toBeGreaterThanOrEqual(DOCUMENT_NAME_CURRENT_SINCE_VERSION[type]);
  });
});

describe('舊版範本的合約維持原文（已完成的合約不重新產生內容）', () => {
  it('租賃 v2：標題與簽署欄維持「房屋租賃契約書」「甲方（出租人）」', async () => {
    const pages = await pdfPages('lease', legacyFieldsOf('lease'));
    const all = pages.join('\n');
    expect(pages[0].startsWith('房屋租賃契約書')).toBe(true);
    expect(all).toContain('甲方（出租人）');
    expect(all).toContain('乙方（承租人）');
    expect(all).toContain('甲方將其所有之房屋');
    expect(all).toContain('所列設備由甲方於交屋時點交予乙方使用');
  }, 30000);

  it('租賃 v2 的選用條款快照維持 v1 條文', () => {
    const fields = { ...legacyFieldsOf('lease'), clauses: [{ id: 'pet', title: '寵物飼養', body: '乙方經甲方書面同意後，得飼養寵物。', version: 1 }] } as LeaseContractFields;
    expect(buildContractClauses(fields).some((c) => c.body.includes('乙方經甲方書面同意後'))).toBe(true);
  });

  it('委託管理 v1：標題與條文維持「委託管理契約書」「甲方（委託人）」', async () => {
    const pages = await pdfPages('management', legacyFieldsOf('management'));
    const all = pages.join('\n');
    expect(pages[0].startsWith('委託管理契約書')).toBe(true);
    expect(all).toContain('甲方（委託人）');
    expect(all).toContain('乙方（受託人）');
    expect(all).toContain('列明甲方委託乙方管理之租賃單位');
  }, 30000);

  it.each([
    ['master_lease', '住宅包租契約書'],
    ['sublease', '住宅轉租契約書'],
  ] as const)('%s v1：標題維持「%s」', async (type, title) => {
    const pages = await pdfPages(type, legacyFieldsOf(type));
    expect(pages[0].startsWith(title)).toBe(true);
  }, 30000);

  it('轉租 v1：現況確認附件維持「由甲方填寫，經乙方同意」，v2 改為包租業與承租人', async () => {
    const legacy = (await pdfPages('sublease', legacyFieldsOf('sublease'))).join('\n');
    expect(legacy).toContain('由甲方填寫，經乙方同意');
    const current = (await pdfPages('sublease', fieldsOf('sublease'))).join('\n');
    expect(current).toContain('由包租業填寫，經承租人同意');
  }, 30000);
});
