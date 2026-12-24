import { describe, expect, it } from 'vitest';
import type { ContractStatus } from '../types';
import { memberReadsContractDoc, toMemberContractDoc } from './member-view';
import type { ContractDocView } from './view';

// 縮減檢視的白名單 mapper（#952，ADR-0117）。純函式，沒有資料庫。
// 重點：完整的文件頁多出新欄位時，成員不會自動多出來（鍵集合固定）；名稱、電話、email、附件、歷程與合約條件都不出現。

const SECRET = ['陳大明', '林小華', '0912-345-678', 'secret@example.com', '業者甲', '冷氣', '月租金', 'NT$ 25,000', '拒簽原因：不想租', '前一份合約'];

function fullView(over: Partial<ContractDocView> = {}): ContractDocView {
  return {
    id: 'C1',
    caseId: 'K1',
    caseTitle: '大安區溫馨兩房',
    caseKind: 'master_lease',
    caseName: '包租案件',
    documentName: '住宅包租契約書',
    statusLabel: '簽署中',
    host: '業者甲',
    nextStep: { headline: '等包租業者簽署', owner: '林小華', tone: 'progress' },
    parties: [
      { relation: 'lessor', title: '出租人', names: ['陳大明'], note: '電話 0912-345-678' },
      { relation: 'lessee', title: '包租業者', names: ['業者甲'], note: null },
    ],
    signing: [
      { order: 1, role: '出租人', name: '陳大明', note: 'secret@example.com', status: 'signed', statusLabel: '已簽署', signedOn: '2026-12-01' },
      { order: 2, role: '包租業者', name: '林小華', note: null, status: 'current', statusLabel: '輪到簽署', signedOn: null },
    ],
    facts: [{ label: '月租金', value: 'NT$ 25,000' }],
    equipment: [{ movableId: 'ABC123', kind: '冷氣', name: '冷氣 1 台', provider: 'owner', providerLabel: '產權擁有方' }],
    attachments: [{ kind: 'condition', label: '附件一' }],
    targets: [{ unit: '0001', scope: ['收租'] }],
    conditionReport: '條件報告',
    listing: '刊登中',
    listingId: 'L1',
    listingPublished: true,
    derivedFrom: '前一份合約',
    linkedDocuments: [{ title: '轉租同意確認書', statusLabel: '已完成' }],
    history: [{ on: '2026-12-01', label: '拒簽原因：不想租' }],
    signingRecord: { downloadable: false, label: '簽署完成後才有簽署紀錄檔' },
    actions: ['preview_pdf', 'audit_trail'],
    currentSigner: null,
    contractDate: null,
    ...over,
  };
}

const map = (view: ContractDocView, status: ContractStatus = 'awaiting_practitioner') => toMemberContractDoc(view, { contractStatus: status });

describe('toMemberContractDoc', () => {
  it('鍵集合固定：只有縮減檢視的欄位', () => {
    const doc = map(fullView());
    expect(Object.keys(doc).sort()).toEqual(['caseId', 'caseTitle', 'contractDate', 'documentName', 'id', 'nextStep', 'parties', 'signedPdfHref', 'signing', 'statusLabel']);
    expect(Object.keys(doc.signing[0]).sort()).toEqual(['order', 'role', 'signedOn', 'status', 'statusLabel']);
    expect(Object.keys(doc.parties[0])).toEqual(['title']);
    expect(Object.keys(doc.nextStep).sort()).toEqual(['headline', 'tone']);
  });

  it('序列化結果不含名稱、電話、email、附件、歷程與合約條件', () => {
    const json = JSON.stringify(map(fullView()));
    for (const secret of SECRET) expect(json, secret).not.toContain(secret);
  });

  it('完整檢視多出新欄位時，成員不會自動多出來', () => {
    const doc = map({ ...fullView(), futureField: '機密' } as ContractDocView);
    expect(JSON.stringify(doc)).not.toContain('機密');
  });

  it('當事人與簽署人只給稱謂，簽署進度保留順序、狀態與已簽日期', () => {
    const doc = map(fullView());
    expect(doc.parties).toEqual([{ title: '出租人' }, { title: '包租業者' }]);
    expect(doc.signing).toEqual([
      { order: 1, role: '出租人', status: 'signed', statusLabel: '已簽署', signedOn: '2026-12-01' },
      { order: 2, role: '包租業者', status: 'current', statusLabel: '輪到簽署', signedOn: null },
    ]);
  });

  it('下一步由稱謂組成：輪到誰、拒簽、撤回、完成', () => {
    expect(map(fullView()).nextStep).toEqual({ headline: '輪到包租業者簽署', tone: 'progress' });
    const declined = fullView({
      statusLabel: '已拒簽',
      signing: [{ order: 1, role: '出租人', name: '陳大明', note: null, status: 'declined', statusLabel: '已拒簽', signedOn: null }],
    });
    const declinedDoc = map(declined, 'declined');
    expect(declinedDoc.nextStep).toEqual({ headline: '出租人已拒簽', tone: 'error' });
    expect(JSON.stringify(declinedDoc)).not.toContain('不想租');
    expect(map(fullView({ statusLabel: '已撤回' }), 'voided').nextStep).toEqual({ headline: '已撤回', tone: 'warning' });
    expect(map(fullView({ statusLabel: '已完成' }), 'completed').nextStep).toEqual({ headline: '已完成，所有簽署人都已簽署', tone: 'success' });
  });

  it('簽約日（#1315）：屋主看得到實際的簽約日，和完整檢視相同', () => {
    expect(map(fullView({ contractDate: '2026-12-23' }), 'completed').contractDate).toBe('2026-12-23');
    expect(map(fullView()).contractDate).toBeNull();
  });

  it('已簽 PDF 的連結只在呼叫端給的時候才有', () => {
    expect(map(fullView()).signedPdfHref).toBeNull();
    expect(toMemberContractDoc(fullView(), { contractStatus: 'completed', signedPdfHref: '/api/cases/K1/master-lease-contract' }).signedPdfHref).toBe('/api/cases/K1/master-lease-contract');
  });
});

describe('memberReadsContractDoc：誰得到縮減檢視', () => {
  const read = (caseKind: string, businessType: string | null, relations: string[]) => memberReadsContractDoc({ caseKind, businessType }, relations as never);

  it('包租與代管租賃的屋主（lessor）、委託管理與委託租賃的委託人（mandator）', () => {
    expect(read('master_lease', null, ['lessor'])).toBe(true);
    expect(read('lease', 'managed', ['lessor'])).toBe(true);
    expect(read('management', null, ['mandator'])).toBe(true);
    expect(read('letting_mandate', null, ['mandator'])).toBe(true);
  });

  it('轉租的屋主、自管租賃、經紀業者與其他關係都不給', () => {
    expect(read('sublease', null, ['owner'])).toBe(false);
    expect(read('sublease', null, ['lessor'])).toBe(false);
    expect(read('lease', 'self_managed', ['lessor'])).toBe(false);
    expect(read('master_lease', null, ['broker', 'lessee', 'co_lessee', 'practitioner', 'mandatary'])).toBe(false);
    expect(read('management', null, ['mandatary', 'broker', 'practitioner'])).toBe(false);
    expect(read('letting_mandate', null, ['lessor'])).toBe(false);
    expect(read('master_lease', null, [])).toBe(false);
  });
});
