import { describe, expect, it } from 'vitest';
import { contractPdfRenderer } from './contract-pdf';
import { signatureBlockLayout } from './pdf-layout';
import { subleaseConsentOfMasterLease } from './sublease-consent';
import { pageText, readPdfItems, squash } from './pdf-text-kit';
import type { MasterLeaseContractFields, SubleaseContractFields } from './types';

// 包租與轉租契約書：業者那一方的當事人名稱是公司的登記名稱，代表簽署的人另外印在簽署欄（#1287）。

const COMPANY = '安居包租股份有限公司';

const BASE = {
  landlordEmail: 'owner@example.com',
  tenantEmail: 'tenant@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市信義區松仁路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  rent: 38000,
  deposit: 76000,
  startDate: '2027-01-01',
  endDate: '2029-12-31',
  payDay: 5,
  extra: '',
  equipmentAnnex: [],
  clauses: [],
};

const MASTER: MasterLeaseContractFields = {
  ...BASE,
  landlordName: '林屋主',
  tenantName: COMPANY,
  tenantEmail: 'wang@anju.example.com',
  terms: { partyB: { entityName: COMPANY, taxId: '12345678', licenseNo: '包租字第 001 號', signatoryName: '王建國' } },
  routing: { caseKind: 'master_lease', brokerMediated: false },
  templateId: 'master-lease-agreement',
  templateVersion: 3,
};

const SUBLEASE: SubleaseContractFields = {
  ...BASE,
  landlordName: COMPANY,
  landlordEmail: 'wang@anju.example.com',
  tenantName: '王租客',
  terms: { partyA: { entityName: COMPANY, taxId: '12345678', signatoryName: '王建國' } },
  routing: { caseKind: 'sublease', brokerMediated: false },
  templateId: 'sublease-agreement',
  templateVersion: 2,
};

async function pagesOf(type: 'master_lease' | 'sublease', fields: MasterLeaseContractFields | SubleaseContractFields) {
  const { pdf, pages } = await contractPdfRenderer(type)!.renderWithPages(fields as never, {});
  const items = await readPdfItems(pdf);
  return { items, texts: items.map(pageText), pages };
}

describe('包租契約書：乙方是包租業者（公司）', () => {
  it('前言與簽署欄的包租業都是公司的登記名稱，簽署人的名字只出現在簽署欄', async () => {
    const { texts, pages } = await pagesOf('master_lease', MASTER);
    expect(texts[0]).toContain(squash(`包租業：${COMPANY}（以下簡稱包租業）`));
    expect(texts.slice(0, pages.signaturePage).join('')).not.toContain('王建國');
    const sign = texts[pages.signaturePage];
    expect(sign).toContain(squash(`包租業：${COMPANY}`));
    expect(sign).toContain(squash('簽署人：王建國'));
    expect(sign).toContain(squash('Email：wang@anju.example.com'));
  });

  it('舊資料：欄位是簽署人的名字、沒有簽署人姓名，與改版前一樣原樣印欄位的值', async () => {
    const legacy: MasterLeaseContractFields = { ...MASTER, tenantName: '王建國', terms: { partyB: { entityName: COMPANY } } };
    const { texts, pages } = await pagesOf('master_lease', legacy);
    expect(texts[0]).toContain(squash('包租業：王建國（以下簡稱包租業）'));
    expect(texts[pages.signaturePage]).toContain(squash('包租業：王建國'));
    expect(texts[pages.signaturePage]).not.toContain('簽署人：');
  });

  it('屋主那一方不受影響：出租人只印屋主的名稱，沒有簽署人那一行', async () => {
    const { texts, pages } = await pagesOf('master_lease', MASTER);
    expect(texts[pages.signaturePage]).toContain(squash('出租人：林屋主'));
    expect(texts[pages.signaturePage].match(/簽署人：/g)).toHaveLength(1);
  });

  it('簽署欄多了簽署人也是兩行，簽章的落點與共用版面相同', async () => {
    const { items, pages } = await pagesOf('master_lease', MASTER);
    const stamps = items[pages.signaturePage].filter((i) => i.str === '簽章：').map((i) => i.y);
    const spots = signatureBlockLayout([{ role: 'party_a' }, { role: 'party_b' }, { role: 'practitioner' }]);
    expect(stamps).toEqual(spots.map((s) => Math.round(s.stampBaseline * 100) / 100));
  });
});

describe('轉租契約書：甲方是包租業者（公司）', () => {
  it('前言與簽署欄的包租業都是公司的登記名稱，簽署人的名字只出現在簽署欄', async () => {
    const { texts, pages } = await pagesOf('sublease', SUBLEASE);
    expect(texts[0]).toContain(squash(`包租業：${COMPANY}（以下簡稱包租業）`));
    expect(texts.slice(0, pages.signaturePage).join('')).not.toContain('王建國');
    const sign = texts[pages.signaturePage];
    expect(sign).toContain(squash(`包租業：${COMPANY}`));
    expect(sign).toContain(squash('簽署人：王建國'));
    expect(sign).toContain(squash('承租人：王租客'));
  });

  it('立契約書人的公司名稱與前言是同一個名稱，並印統一編號', async () => {
    const { texts } = await pagesOf('sublease', SUBLEASE);
    const all = texts.join('');
    expect(all).toContain(squash(`公司名稱：${COMPANY}`));
    expect(all).toContain('統一編號：12345678');
  });
});

describe('已送簽、已完成的舊合約重新產出 PDF：本文與附件印同一個名稱（ADR-0006，審查的必改 5）', () => {
  // #1287 之前存的包租合約：乙方欄位是簽署人的名字，沒有簽署人姓名；平台帶入的公司名稱在 terms.partyB.entityName（#855）
  const V4 = { templateVersion: 4, contractDate: '2026-12-01' };
  const LEGACY_V4: MasterLeaseContractFields = { ...MASTER, ...V4, tenantName: '王建國', terms: { partyB: { entityName: COMPANY } } };
  /** 附件三（修繕確認書）印在契約書 PDF 裡；附件二（轉租同意書）是另一份文件，內容由契約帶出。 */
  const annexNames = async (fields: MasterLeaseContractFields) => {
    const { texts } = await pagesOf('master_lease', fields);
    const repair = texts.filter((t) => t.includes(squash('將住宅出租予包租業')));
    expect(repair).toHaveLength(1);
    return { preamble: texts[0], repair: repair[0], consent: subleaseConsentOfMasterLease(fields, 'online')?.operatorName };
  };

  it('前言印王建國，附件二與附件三也印王建國，不改印公司名稱', async () => {
    const { preamble, repair, consent } = await annexNames(LEGACY_V4);
    expect(preamble).toContain(squash('包租業：王建國（以下簡稱包租業）'));
    expect(repair).toContain(squash('將住宅出租予包租業王建國'));
    expect(consent).toBe('王建國');
  });

  it('有簽署人姓名的合約：附件二與附件三印公司的登記名稱，與前言相同', async () => {
    const { preamble, repair, consent } = await annexNames({ ...MASTER, ...V4 });
    expect(preamble).toContain(squash(`包租業：${COMPANY}（以下簡稱包租業）`));
    expect(repair).toContain(squash(`將住宅出租予包租業${COMPANY}`));
    expect(consent).toBe(COMPANY);
  });
});
