import { describe, expect, it } from 'vitest';
import { applyAssignmentReadback } from './assignment-readback';

// 指派之後把伺服端補進合約的欄位讀回畫面（#1282）。只換指派會動到的欄位，不蓋掉使用者正在填的欄位。

describe('applyAssignmentReadback', () => {
  it('轉租：甲方（包租業）的姓名與 Email、公司與管理人員換成讀回的；承租人與通訊地址保留畫面上的', () => {
    const prev = { landlordName: '', landlordEmail: '', tenantName: '正在打', tenantEmail: 'a@b', terms: { scope: 'part', partyB: { mailingAddress: '台北市某路' }, partyA: {} } };
    const remote = { landlordName: '林負責', landlordEmail: 'real@co.tw', tenantName: '舊的', terms: { partyA: { entityName: '甲包租公司', taxId: '12345678', licenseNo: 'L-1' }, manager: { name: '陳管理', certificateNo: 'C-9' } } };
    const next = applyAssignmentReadback('sublease', prev, remote, ['party_a']) as typeof prev & { terms: Record<string, unknown> };
    expect(next).toMatchObject({ landlordName: '林負責', landlordEmail: 'real@co.tw', tenantName: '正在打', tenantEmail: 'a@b' });
    expect(next.terms).toMatchObject({ scope: 'part', partyB: { mailingAddress: '台北市某路' }, partyA: { entityName: '甲包租公司', taxId: '12345678', licenseNo: 'L-1' }, manager: { name: '陳管理', certificateNo: 'C-9' } });
  });

  it('包租：乙方（包租業）換成讀回的', () => {
    const next = applyAssignmentReadback('master_lease', { tenantName: '', tenantEmail: '', terms: {} }, { tenantName: '林負責', tenantEmail: 'r@co.tw', terms: { partyB: { entityName: '乙公司' }, manager: { name: '陳管理', certificateNo: 'C' } } }, ['party_b']);
    expect(next).toMatchObject({ tenantName: '林負責', tenantEmail: 'r@co.tw', terms: { partyB: { entityName: '乙公司' }, manager: { name: '陳管理' } } });
  });

  describe.each([['master_lease', 6], ['sublease', 5]] as const)('%s v%i：管理人員的聯絡資料跟著指派（#1317）', (type, templateVersion) => {
    const OLD = { name: '舊經理', certificateNo: 'A', mailingAddress: '舊地址', phone: '0900-000-000', email: 'old@example.com' };
    const readback = (screen: object | undefined, remote: object, version: number = templateVersion) =>
      (applyAssignmentReadback(type, { templateVersion: version, terms: { manager: screen } }, { templateVersion: version, terms: { manager: remote } }, []) as { terms: { manager: object } }).terms.manager;

    it('改派另一位：前一位的地址、電話與信箱不留在畫面上，換成讀回的；下一次存檔才不會寫回去', () => {
      expect(readback(OLD, { name: '新經理', certificateNo: 'B', email: 'new@example.com' })).toEqual({ name: '新經理', certificateNo: 'B', email: 'new@example.com' });
    });
    it('第一次指派：畫面上已經填的保留，空的換成讀回的', () => {
      expect(readback({ phone: '0911-000-111' }, { ...OLD, name: '新經理', certificateNo: 'B' })).toEqual({ ...OLD, name: '新經理', certificateNo: 'B', phone: '0911-000-111' });
    });
    it('同一位：畫面上還沒存的值保留', () => {
      expect(readback({ ...OLD, phone: '0922-000-222' }, OLD)).toEqual({ ...OLD, phone: '0922-000-222' });
    });
    it('更早的版本照舊：只換姓名與證書字號', () => {
      expect(readback(OLD, { name: '新經理', certificateNo: 'B' }, templateVersion - 1)).toEqual({ ...OLD, name: '新經理', certificateNo: 'B' });
    });
  });

  it('委託管理：受託人、租賃住宅管理人員換成讀回的，其他欄位保留', () => {
    const prev = { mandataryName: '', mandataryEmail: '', fee: 1000, manager: { name: '舊' }, mandatary: { entityName: '舊公司' } };
    const next = applyAssignmentReadback('management', prev, { mandataryName: '林負責', mandataryEmail: 'r@co.tw', fee: 5, manager: { name: '陳管理', certificateNo: 'C', email: 'm@co.tw' }, mandatary: { entityName: '新公司' } }, ['party_b']);
    expect(next).toMatchObject({ mandataryName: '林負責', mandataryEmail: 'r@co.tw', fee: 1000, manager: { name: '陳管理', email: 'm@co.tw' }, mandatary: { entityName: '新公司' } });
  });

  it('委託租賃：經紀人姓名與證書字號、受託人名稱與統一編號不必重新整理就更新', () => {
    const prev = { mandataryName: '舊', mandataryEmail: '', rent: 1, broker: { name: '舊經紀人', certificateNo: 'X' }, mandatary: { taxId: '0' } };
    const next = applyAssignmentReadback('letting_mandate', prev, { mandataryName: '公司名', mandataryEmail: 'r@co.tw', rent: 99, broker: { name: '新經紀人', certificateNo: 'Y' }, mandatary: { taxId: '87654321' } }, ['party_b']);
    expect(next).toMatchObject({ mandataryName: '公司名', mandataryEmail: 'r@co.tw', rent: 1, broker: { name: '新經紀人', certificateNo: 'Y' }, mandatary: { taxId: '87654321' } });
  });

  it('委託管理：受託人代表人、地址、電話保留畫面上的值', () => {
    const next = applyAssignmentReadback('management', { mandatary: { entityName: '舊', representative: '畫面代表人', registeredAddress: '畫面營業地', phone: '02' } }, { mandatary: { entityName: '新公司', representative: '舊存的', registeredAddress: '舊存的', phone: '0' } }, ['party_b']) as Record<string, Record<string, string>>;
    expect(next.mandatary).toEqual({ entityName: '新公司', representative: '畫面代表人', registeredAddress: '畫面營業地', phone: '02' });
  });

  // 委託管理與委託租賃的規則和包租、轉租相同（#1665）。差別：委託管理的 Email 由平台帶入，一律用讀回的；委託租賃沒有填的是空字串
  describe('委託管理：管理人員的聯絡資料跟著指派（#1665）', () => {
    const OLD = { name: '舊經理', certificateNo: 'A', mailingAddress: '舊地址', phone: '0900-000-000', email: 'old@example.com' };
    const readback = (screen: object | undefined, remote: object) => applyAssignmentReadback('management', { manager: screen }, { manager: remote }, []).manager;

    it('改派另一位：前一位的地址與電話不留在畫面上', () => {
      const remote = { name: '新經理', certificateNo: 'B', email: 'new@example.com' };
      expect(readback(OLD, remote)).toEqual(remote);
    });
    it('第一次指派：畫面上已經填的保留', () => {
      expect(readback({ phone: '0911-000-111' }, { name: '新經理', certificateNo: 'B', email: 'new@example.com' })).toEqual({ name: '新經理', certificateNo: 'B', email: 'new@example.com', phone: '0911-000-111' });
    });
    it('同一位：畫面上還沒存的地址與電話保留，Email 用讀回的', () => {
      expect(readback({ ...OLD, phone: '0922-000-222' }, { ...OLD, email: 'renamed@example.com' })).toEqual({ ...OLD, phone: '0922-000-222', email: 'renamed@example.com' });
    });
  });

  describe('委託租賃：經紀人的聯絡資料跟著指派（#1665）', () => {
    const OLD = { name: '舊經紀', certificateNo: 'A', phone: '0900-000-000', mailingAddress: '舊地址', registeredAddress: '舊戶籍地' };
    const BLANK = { phone: '', mailingAddress: '', registeredAddress: '' };
    const readback = (screen: object | undefined, remote: object) => applyAssignmentReadback('letting_mandate', { broker: screen }, { broker: remote }, []).broker;

    it('改派另一位：前一位的電話與地址不留在畫面上', () => {
      const remote = { name: '新經紀', certificateNo: 'B', ...BLANK };
      expect(readback(OLD, remote)).toEqual(remote);
    });
    it('第一次指派：畫面上已經填的保留', () => {
      expect(readback({ name: '', certificateNo: '', ...BLANK, phone: '0911-000-111' }, { name: '新經紀', certificateNo: 'B', ...BLANK })).toEqual({ name: '新經紀', certificateNo: 'B', ...BLANK, phone: '0911-000-111' });
    });
    it('同一位：畫面上還沒存的電話保留', () => {
      expect(readback({ ...OLD, phone: '0922-000-222' }, OLD)).toEqual({ ...OLD, phone: '0922-000-222' });
    });
  });

  it('租賃（沒有執業人員欄位）：原樣不動', () => {
    const prev = { landlordName: '王', landlordEmail: 'a@b' };
    expect(applyAssignmentReadback('lease', prev, { landlordName: '別人' }, [])).toEqual(prev);
  });
});
