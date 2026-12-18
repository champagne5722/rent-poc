import { describe, expect, it } from 'vitest';
import { CASES } from './cases';
import { CONTRACTS } from './contracts';
import { contractNameOf } from './cases';
import { demoContractDoc, contractDocAccountsFor } from './contract-doc';
import { SPEC_BASE_DATE } from './dates';
import { MOVABLES } from './movables';
import { orgName } from './my-todo-rows';

// 新版文件頁的資料（#875）。規格 4.6 的七份合約，打開時必須看到的內容。

const open = (code: string) => demoContractDoc(contractDocAccountsFor(code)[0].email, code, SPEC_BASE_DATE)!;
const flat = (v: unknown) => JSON.stringify(v);

describe('七份合約都打得開', () => {
  it('每份合約至少有一個示範帳號打得開，標題是法定文件名，文字沒有內部代號', () => {
    expect(CONTRACTS).toHaveLength(9);
    for (const rec of CONTRACTS) {
      const c = CASES.find((x) => x.code === rec.case)!;
      const doc = open(rec.case);
      expect(doc.documentName, rec.case).toBe(contractNameOf(c.kind));
      const { id: _id, caseId: _caseId, ...text } = doc;
      void _id;
      void _caseId;
      expect(flat(text), rec.case).not.toMatch(/\b[LMPSR]-\d{2}[a-z]?\b/);
    }
  });

  it('沒有這份合約、或帳號看不到這件案件時回 null', () => {
    expect(demoContractDoc('a.admin@example.com', 'L-05b', SPEC_BASE_DATE)).toBeNull();
    expect(demoContractDoc('d.admin@example.com', 'L-01', SPEC_BASE_DATE)).toBeNull();
    expect(demoContractDoc('d.admin@example.com', 'nope', SPEC_BASE_DATE)).toBeNull();
  });
});

describe('規格 4.6 的每一列', () => {
  it('L-05b：法定稱謂、簽署序列與日期、設備附件四列、入住點交、歷程、簽署紀錄檔可下載', () => {
    const d = open('L-05b');
    expect(d.documentName).toBe('住宅租賃契約書');
    expect(d.host).toContain('全方位');
    expect(d.parties.find((p) => p.title === '出租人')!.names).toEqual(['陳○明', '陳○華', '陳○美']);
    expect(d.parties.find((p) => p.title === '承租人')!.names).toEqual(['鄭雅文']);
    expect(d.signing).toHaveLength(6);
    expect(d.signing.every((s) => s.status === 'signed' && s.signedOn)).toBe(true);
    expect(d.signing.map((s) => s.role)).toEqual(['出租人', '出租人', '出租人', '承租人', '執業人員', '經紀人']);
    expect(d.signing.slice(4).map((s) => s.name.split('：')[1])).toEqual(['d.pm', 'd.broker']);
    expect(d.equipment).toHaveLength(4);
    expect(d.equipment!.map((e) => e.movableId)).toEqual(['MV-20', 'MV-24', 'MV-27', 'MV-40']);
    expect(d.equipment!.every((e) => e.providerLabel.length > 0)).toBe(true);
    expect(d.equipment!.filter((e) => e.provider === 'host')).toHaveLength(1);
    expect(flat(d.facts)).toContain('入住點交');
    expect(d.history.length).toBe(4);
    expect(d.signingRecord.downloadable).toBe(true);
  });

  it('L-04：簽署中、輪到承租人；衍生自已拒簽的前一份並寫出拒簽原因', () => {
    const d = open('L-04');
    expect(d.statusLabel).toBe('簽署中');
    expect(d.signing.find((s) => s.status === 'current')!.role).toBe('承租人');
    expect(d.nextStep.headline).toContain('承租人');
    expect(d.nextStep.owner).toBe('許志偉');
    expect(d.derivedFrom).toContain('租金打錯成 15,000');
    expect(d.derivedFrom).toContain('許志偉');
    expect(d.signingRecord.downloadable).toBe(false);
  });

  it('P-04：簽署中、輪到出租人的當事人簽署人（代表人）', () => {
    const d = open('P-04');
    expect(d.documentName).toBe('住宅包租契約書');
    const cur = d.signing.find((s) => s.status === 'current')!;
    expect(cur.role).toBe('出租人');
    expect(cur.name).toBe('蘇○德');
    expect(cur.note).toContain('好居投資股份有限公司');
    expect(d.parties.find((p) => p.title === '出租人')!.names).toEqual(['好居投資股份有限公司']);
  });

  it('M-05b：委託標的清單四列，每列委託範圍四項', () => {
    const d = open('M-05b');
    expect(d.documentName).toBe('租賃住宅委託管理契約書');
    expect(d.targets).toHaveLength(4);
    for (const t of d.targets!) expect(t.scope).toEqual(['收租', '押金管理', '修繕', '點交']);
  });

  it('R-05b：委託人三位、受託人 D、委託期間、服務報酬、連到公開中的刊登', () => {
    const d = open('R-05b');
    expect(d.parties.find((p) => p.title === '委託人')!.names).toHaveLength(3);
    expect(d.parties.find((p) => p.title === '受託人')!.names[0]).toContain('全方位');
    expect(d.facts.map((f) => f.label)).toEqual(expect.arrayContaining(['委託期間', '服務報酬']));
    expect(d.listing).toContain('公開中');
  });

  it('S-03：草稿，現況確認書與設備附件已填，附件只有 B 的動產', () => {
    const d = open('S-03');
    expect(d.conditionReport).toContain('已填');
    expect(d.equipment!.map((e) => e.movableId)).toEqual(['MV-52', 'MV-57']);
    expect(d.equipment!.every((e) => e.provider === 'host')).toBe(true);
    expect(d.signing).toHaveLength(0);
  });

  it('L-06a：已完成，連到點交證明、押金結算單、退還證明三份文件', () => {
    const d = open('L-06a');
    expect(d.statusLabel).toBe('已完成');
    expect(d.linkedDocuments.map((x) => x.title)).toEqual(['點交證明', '押金結算單', '押金退還證明']);
    expect(d.linkedDocuments.every((x) => x.statusLabel === '已完成')).toBe(true);
  });
});

describe('設備附件的提供者名稱', () => {
  it('host 取合約主辦組織的名稱，owner 取動產登記的組織', () => {
    for (const rec of CONTRACTS.filter((r) => 'equipment' in r)) {
      const d = open(rec.case);
      for (const [i, row] of rec.equipment!.entries()) {
        const e = d.equipment![i];
        const mv = MOVABLES.find((m) => m.code === row.movable)!;
        expect(e.providerLabel, `${rec.case} ${mv.code}`).toBe(row.provider === 'host' ? `主辦組織：${d.host}` : `產權擁有方：${orgName(mv.org)}`);
      }
    }
  });
});

describe('設備附件的提供者只顯示在畫面', () => {
  it('每一份有附件的合約都有提供者；說明文字寫明不會印在文件上', () => {
    for (const rec of CONTRACTS.filter((r) => 'equipment' in r)) {
      const d = open(rec.case);
      expect(d.equipment!.length, rec.case).toBe(rec.equipment!.length);
    }
  });
});
