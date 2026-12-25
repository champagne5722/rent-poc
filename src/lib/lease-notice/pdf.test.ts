import { describe, expect, it } from 'vitest';
import { LEASE_TEMPLATE_V7, DEFAULT_TEMPLATE, OPTIONAL_CLAUSES, bindTemplate } from '../clause-library';
import { contractPdfRenderer } from '../contract-pdf';
import { pageText, readPdfItems, squash } from '../pdf-text-kit';
import type { LeaseContractFields } from '../types';
import { FILLED_LEASE_NOTICE_TERMS } from './fixtures';

// 住宅租賃契約 v7 的 PDF（#1335）：線上與紙本印出的條文相同，只有第二十二條的作成方式不同。v6 以下不看簽署方式。

const FIELDS: LeaseContractFields = {
  landlordName: '王大明',
  landlordEmail: 'owner@example.com',
  tenantName: '李小姐',
  tenantEmail: 'lee@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市（示範）信義區測試路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  equipmentAnnex: [],
  rent: 32000,
  deposit: 64000,
  startDate: '2027-02-01',
  endDate: '2028-01-31',
  payDay: 10,
  extra: '',
  leaseTerms: FILLED_LEASE_NOTICE_TERMS,
  ...bindTemplate([], { template: LEASE_TEMPLATE_V7 }),
};

async function textOf(fields: LeaseContractFields, signingMethod: 'online' | 'paper'): Promise<string> {
  const pdf = await contractPdfRenderer('lease')!.render(fields, {}, { signingMethod, reviewDeliveredOn: '2027-01-20' });
  return squash((await readPdfItems(pdf)).map(pageText).join('\n'));
}

describe('住宅租賃契約 v7 的 PDF', () => {
  it('印二十三條，條次就是公告的點次；線上與紙本只差效力條的作成方式', async () => {
    const online = await textOf(FIELDS, 'online');
    const paper = await textOf(FIELDS, 'paper');
    for (const text of [online, paper]) {
      expect(text).toContain(squash('第一條　契約審閱期'));
      expect(text).toContain(squash('第二十三條　當事人及其基本資料'));
      expect(text).toContain(squash('□得■不得任意終止租約'));
    }
    expect(paper).toContain(squash('本契約自簽約日起生效，租賃雙方各執一份契約正本。'));
    expect(online).toContain(squash('自租賃雙方完成電子簽署之日（簽約日）起生效'));
    // 第二十三條：紙本多一格統一編號（身分證明文件編號）留空給當事人自己填，線上不印（deviations.ts）
    const strip = (t: string) =>
      t.replaceAll(squash('統一編號（身分證明文件編號）：＿＿＿、'), '').replace(squash('本契約自簽約日起生效，租賃雙方各執一份契約正本。'), '').replace(squash('本契約以電子文件方式作成，自租賃雙方完成電子簽署之日（簽約日）起生效，租賃雙方各自留存一份電子檔，效力與契約正本相同。'), '');
    // 附件一與附件三（#1338）的簽章日期依簽署方式不同，在 pdf-lease-annexes.test.ts 驗；這裡只比到附件之前的契約書
    const body = (t: string) => t.slice(0, t.indexOf(squash('附件一　租賃標的現況確認書填表日期')));
    expect(strip(body(online))).toBe(strip(body(paper)));
  });

  it('快照帶著已停用的選用條款（提前解約違約金、禁止轉租、水電費分擔）時，PDF 文字不含它們', async () => {
    const withRetired = { ...FIELDS, ...bindTemplate(['early-exit', 'sublet', 'utilities', 'pet'], { template: LEASE_TEMPLATE_V7, library: OPTIONAL_CLAUSES }) };
    const text = await textOf(withRetired, 'online');
    for (const id of ['early-exit', 'sublet', 'utilities']) {
      const clause = OPTIONAL_CLAUSES.find((c) => c.id === id)!;
      expect(text).not.toContain(squash(clause.title));
      expect(text).not.toContain(squash(clause.body));
    }
    expect(text).toContain(squash(OPTIONAL_CLAUSES.find((c) => c.id === 'pet')!.title));
  });

  it('v6 的合約照舊：線上與紙本相同，條文還是原本的十條', async () => {
    const v6 = { ...FIELDS, ...bindTemplate([], { template: DEFAULT_TEMPLATE }) };
    const online = await textOf(v6, 'online');
    expect(await textOf(v6, 'paper')).toBe(online);
    expect(online).toContain(squash('第十條　契約份數與效力'));
    expect(online).not.toContain(squash('任意終止租約'));
  });
});
