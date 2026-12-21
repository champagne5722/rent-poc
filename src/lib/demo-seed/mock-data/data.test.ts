import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_EMAILS, CASE_CODES, INQUIRY_CODES, LISTING_CODES, MOVABLE_CODES, ORG_CODES, PARTY_CODES, PROPERTY_CODES,
  REPAIR_CODES, REQUEST_CODES, REVIEW_ITEM_CODES, TENANT_CODES, UNIT_CODES,
  type CaseCode, type OrgCode, type UnitCode,
} from './codes';
import { CASES, CONTRACT_NAMES, contractNameOf, type CaseRec, type CaseState, type LeaseCase, type LettingMandateCase, type ManagementCase } from './cases';
import { CONTRACTS, type ContractRec } from './contracts';
import { daysBetween, isSpecDate, SPEC_BASE_DATE } from './dates';
import { MOCK_DATA } from './index';
import { DEPOSIT_LEDGER, RECEIVABLES } from './ledger';
import { INQUIRIES, LISTINGS as LISTINGS_DATA, type ListingRec } from './listings';
import { MOVABLE_CATEGORIES, MOVABLE_KINDS, MOVABLES, type MovableRec } from './movables';
import { ACCOUNTS, ORGANIZATIONS as ORGANIZATIONS_DATA, type AccountRec, type OrgRec } from './organizations';
import { PARTIES as PARTIES_DATA, TENANTS, type PartyRec } from './parties';
import { PROPERTIES, REVIEW_ITEMS, type Fraction, type Holding, type PropertyRec } from './properties';
import { REPAIRS as REPAIRS_DATA, type RepairRec } from './repairs';
import { REQUESTS as REQUESTS_DATA, type RequestRec } from './requests';
import { propertyOfUnit } from './views';

// 示範資料的內部規則（規格第 0 節通則與第 1 到 3 節）。

const LISTINGS: readonly ListingRec[] = LISTINGS_DATA;
const ORGANIZATIONS: readonly OrgRec[] = ORGANIZATIONS_DATA;
const PARTIES: readonly PartyRec[] = PARTIES_DATA;
const REPAIRS: readonly RepairRec[] = REPAIRS_DATA;
const REQUESTS: readonly RequestRec[] = REQUESTS_DATA;
const cases: readonly CaseRec[] = CASES;
const properties: readonly PropertyRec[] = PROPERTIES;
const movables: readonly MovableRec[] = MOVABLES;
const accounts: readonly AccountRec[] = ACCOUNTS;
const contracts: readonly ContractRec[] = CONTRACTS;
const caseOf = (code: CaseCode) => cases.find((c) => c.code === code)!;
const unitOwner = (unit: UnitCode): OrgCode => properties.find((p) => p.code === propertyOfUnit(unit))!.org;
const allUnits = properties.flatMap((p) => p.units);

function sameSet<T>(actual: readonly T[], expected: readonly T[]) {
  expect([...actual].sort()).toEqual([...expected].sort());
  expect(new Set(actual).size).toBe(actual.length);
}

/** 台灣統一編號檢查碼：權重 1 2 1 2 1 2 4 1，乘積的各位數相加，和能被 10 整除（第 7 碼是 7 時，和加 1 也算）。 */
function taxIdChecksumHolds(id: string): boolean {
  const weights = [1, 2, 1, 2, 1, 2, 4, 1];
  const sum = [...id].reduce((acc, ch, i) => {
    const product = Number(ch) * weights[i]!;
    return acc + Math.floor(product / 10) + (product % 10);
  }, 0);
  return sum % 10 === 0 || (id[6] === '7' && (sum + 1) % 10 === 0);
}

function fractionSum(fractions: readonly Fraction[]): [number, number] {
  let n = 0;
  let d = 1;
  for (const [a, b] of fractions) {
    n = n * b + a * d;
    d *= b;
  }
  return [n, d];
}

function addsUpToOne(fractions: readonly Fraction[]): boolean {
  const [n, d] = fractionSum(fractions);
  return n === d;
}

const BACKBONE_STEP: Record<CaseState, readonly number[]> = {
  // 步驟 1（建立）是還沒有標的；這組資料的案件都有標的，所以草稿是步驟 2 或 3。已放棄一律是步驟 6。
  draft: [2, 3], signing: [4], active: [5], move_out: [6], settling: [6], closed: [6], terminated: [6], expired: [6], aborted: [6],
};

describe('代號清單與資料一一對應', () => {
  it.each([
    ['組織', ORG_CODES, ORGANIZATIONS.map((o) => o.code)],
    ['所有權人', PARTY_CODES, PARTIES.map((p) => p.code)],
    ['承租人', TENANT_CODES, TENANTS.map((t) => t.code)],
    ['帳號', ACCOUNT_EMAILS, ACCOUNTS.map((a) => a.email)],
    ['物件', PROPERTY_CODES, PROPERTIES.map((p) => p.code)],
    ['租賃單位', UNIT_CODES, PROPERTIES.flatMap((p) => p.units.map((u) => u.code))],
    ['動產', MOVABLE_CODES, MOVABLES.map((m) => m.code)],
    ['案件', CASE_CODES, CASES.map((c) => c.code)],
    ['申請', REQUEST_CODES, REQUESTS.map((r) => r.code)],
    ['刊登', LISTING_CODES, LISTINGS.map((l) => l.code)],
    ['詢問', INQUIRY_CODES, INQUIRIES.map((i) => i.code)],
    ['修繕', REPAIR_CODES, REPAIRS.map((r) => r.code)],
    ['審核項目', REVIEW_ITEM_CODES, REVIEW_ITEMS.map((r) => r.code)],
  ] as [string, readonly string[], readonly string[]][])('%s清單與資料相同、沒有重複', (_name, codes, data) => {
    sameSet(data, codes);
  });

  it('資料筆數符合規格', () => {
    expect(ORGANIZATIONS.filter((o) => o.side === 'owner')).toHaveLength(7);
    expect(ORGANIZATIONS.filter((o) => o.side === 'operator')).toHaveLength(5);
    expect(TENANTS).toHaveLength(17);
    expect(PROPERTIES.filter((p) => p.status === 'established')).toHaveLength(18);
    expect(PROPERTIES.filter((p) => p.status !== 'established')).toHaveLength(2);
    expect(allUnits).toHaveLength(25);
    expect(MOVABLES).toHaveLength(40);
    expect(CASES).toHaveLength(45);
    expect(CASES.filter((c) => c.kind === 'lease')).toHaveLength(14);
    expect(CASES.filter((c) => c.kind === 'management')).toHaveLength(9);
    expect(CASES.filter((c) => c.kind === 'master_lease')).toHaveLength(6);
    expect(CASES.filter((c) => c.kind === 'sublease')).toHaveLength(7);
    expect(CASES.filter((c) => c.kind === 'letting_mandate')).toHaveLength(9);
  });

  it('資料引用的代號在編譯時檢查：打錯代號是型別錯誤', () => {
    // @ts-expect-error RE-99 不是物件代號
    const badProperty: (typeof PROPERTY_CODES)[number] = 'RE-99';
    // @ts-expect-error L-99 不是案件代號
    const badCase: CaseCode = 'L-99';
    // @ts-expect-error RE-03/0009 不是租賃單位代號
    const badUnit: UnitCode = 'RE-03/0009';
    expect([badProperty, badCase, badUnit]).toHaveLength(3);
  });
});

describe('不放真實個資', () => {
  it('email 全是保留網域 example.com', () => {
    const emails = [...ACCOUNTS.map((a) => a.email), ...TENANTS.map((t) => t.email)];
    for (const email of emails) expect(email).toMatch(/^[a-z0-9.]+@example\.com$/);
    expect(new Set(emails).size).toBe(emails.length);
  });

  it('自然人只存遮罩姓名，法人存完整名稱', () => {
    for (const p of PARTIES) {
      if (p.kind === 'natural') expect(p.name).toContain('○');
      else expect(p.name).not.toContain('○');
    }
  });

  it('統一編號是 8 碼、檢查碼不成立、彼此不重複', () => {
    expect(taxIdChecksumHolds('22099131')).toBe(true); // 對照組：真實的統編檢查碼成立，驗證檢查函式本身
    const ids = [
      ...ORGANIZATIONS.flatMap((o) => [o.taxId, o.firm?.taxId]),
      ...PARTIES.map((p) => ('taxId' in p ? p.taxId : undefined)),
    ].filter((id): id is string => id !== undefined);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      expect(id).toMatch(/^\d{8}$/);
      expect(taxIdChecksumHolds(id), `${id} 的檢查碼成立，會撞到真實公司`).toBe(false);
    }
    // 同一個統編只允許出現在「組織」與「對應的所有權人」兩處（好居投資），其餘不重複
    const counts = new Map<string, number>();
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
    for (const [id, n] of counts) expect(n, `${id} 重複`).toBeLessThanOrEqual(id === '00000005' ? 2 : id === '00000011' ? 2 : 1);
  });

  it('手機一律 0900-000-0xx', () => {
    for (const phone of [...TENANTS.map((t) => t.phone), ...INQUIRIES.map((i) => i.phone)]) expect(phone).toMatch(/^0900-000-0\d\d$/);
  });

  it('門牌加註（示範）；建號從 99001 起、不重複；段碼是不存在的值', () => {
    const buildingNos: string[] = [];
    for (const p of properties) {
      expect(p.address).toContain('（示範）');
      expect(p.city === '臺北市' || p.city === '新北市').toBe(true);
      if (p.anchor) {
        expect(p.anchor.sectionCode).toBe('9999');
        expect(Number(p.anchor.buildingNo)).toBeGreaterThanOrEqual(99001);
        buildingNos.push(p.anchor.buildingNo);
      }
    }
    expect(new Set(buildingNos).size).toBe(buildingNos.length);
  });

  it('每一筆物件、動產、案件、刊登、修繕、申請、所有權人的備註欄寫「示範資料」', () => {
    for (const rows of [PROPERTIES, MOVABLES, CASES, LISTINGS, REPAIRS, REQUESTS, PARTIES] as unknown as readonly { note: string }[][]) {
      for (const row of rows) expect(row.note).toBe('示範資料');
    }
  });

  it('名稱不再一律帶「示範」，示範只留在門牌、備註與檔案內容', () => {
    for (const o of ORGANIZATIONS) expect(o.name.replace('示範', '')).toBe(o.name);
    for (const t of TENANTS) expect(t.name).not.toContain('示範');
  });
});

describe('組織與帳號', () => {
  it('帳號的組織成員資格指向存在的組織；營運端帳號不屬於任何組織', () => {
    for (const a of accounts) {
      for (const m of a.memberships) expect(ORG_CODES).toContain(m.org);
      if (a.operator) expect(a.memberships).toHaveLength(0);
    }
    expect(accounts.filter((a) => a.operator)).toHaveLength(4);
  });

  it('跨組織唯讀帳號是陳家與好居投資的唯讀成員', () => {
    const acc = accounts.find((a) => a.email === 'accountant@example.com')!;
    expect(acc.memberships).toEqual([{ org: 'OW-CHEN', role: 'readonly' }, { org: 'OW-HAOJU', role: 'readonly' }]);
  });

  it('代辦帳號沒有人能登入；a.pm3 的任職待核對', () => {
    expect(accounts.filter((a) => !a.canLogin).map((a) => a.email)).toEqual(['lee.proxy@example.com']);
    expect(accounts.find((a) => a.email === 'a.pm3@example.com')!.practitioner?.employment).toBe('pending');
  });

  it('管理方的業別符合規格 1.2', () => {
    const cap = (code: string) => ORGANIZATIONS.find((o) => o.code === code)!.capabilities;
    expect(cap('A')).toEqual(['rental_management']);
    expect(cap('B')).toEqual(['master_lease_business']);
    expect(cap('C')).toEqual(['brokerage']);
    expect(cap('D')).toEqual(['rental_management', 'brokerage']);
    expect(cap('E')).toEqual(['rental_management']);
    for (const o of ORGANIZATIONS.filter((x) => x.side === 'owner')) expect(o.capabilities).toHaveLength(0);
  });

  it('經紀人與營業員只在有不動產經紀業的組織', () => {
    for (const a of accounts) {
      const kind = a.practitioner?.kind;
      if (kind === 'broker' || kind === 'sales_agent') {
        const org = a.memberships[0]!.org;
        expect(ORGANIZATIONS.find((o) => o.code === org)!.capabilities).toContain('brokerage');
      }
      if (kind === 'rental_manager') {
        const org = a.memberships[0]!.org;
        expect(ORGANIZATIONS.find((o) => o.code === org)!.capabilities).toEqual(expect.arrayContaining([]));
      }
    }
  });

  it('E 是個人型態的合夥商號，兩位合夥人公同共有', () => {
    const e = ORGANIZATIONS.find((o) => o.code === 'E')!;
    expect(e.form).toBe('individual');
    expect(e.firm?.basis).toBe('partnership');
    expect(e.ownerParties).toEqual(['PT-ZENG', 'PT-LUO-TING']);
  });

  it('組織名下的所有權人都存在', () => {
    for (const o of ORGANIZATIONS) for (const p of o.ownerParties) expect(PARTY_CODES).toContain(p);
  });
});

describe('持有關係', () => {
  it('不動產：應有部分合計正確', () => {
    for (const p of properties) {
      if (!p.holding) continue;
      expect(addsUpToOne(p.holding.holders.map((h) => h.share)), `${p.code} 的應有部分合計不是 1`).toBe(true);
    }
  });

  it('單獨所有只有一位所有權人；分別共有至少兩位；信託的所有權人是受託人、另記關係人', () => {
    for (const p of properties) {
      const h: Holding | null = p.holding;
      if (!h) continue;
      if (h.form === 'sole') expect(h.holders).toHaveLength(1);
      if (h.form === 'tenants_in_common') expect(h.holders.length).toBeGreaterThanOrEqual(2);
      if (h.form === 'trust') {
        expect(h.holders).toHaveLength(1);
        expect(h.trust?.related).toBeDefined();
        expect(h.holders[0]!.party).not.toBe(h.trust!.related);
      }
    }
  });

  it('RE-04 是公同共有、依據繼承、潛在應有部分各 1/4，未成年人有法定代理人且證明待核對', () => {
    const h = properties.find((p) => p.code === 'RE-04')!.holding!;
    expect(h.form).toBe('joint_ownership');
    expect(h.basis).toBe('inheritance');
    expect(h.potentialShares).toBe(true);
    expect(h.holders.map((x) => x.share.join('/'))).toEqual(['1/4', '1/4', '1/4', '1/4']);
    expect(h.guardianship).toEqual({ minor: 'PT-CHEN-AN', guardian: 'PT-CHEN-MING', proof: 'pending_review' });
    const minor = PARTIES.find((p) => p.code === 'PT-CHEN-AN')!;
    expect('minor' in minor && minor.minor).toBe(true);
    expect('guardian' in minor && minor.guardian).toBe('PT-CHEN-MING');
  });

  it('所有權人都屬於物件所屬組織（信託受託人與外部關係人除外）', () => {
    for (const p of properties) {
      if (!p.holding) continue;
      const owners = ORGANIZATIONS.find((o) => o.code === p.org)!.ownerParties;
      for (const holder of p.holding.holders) {
        if (p.holding.form === 'trust') continue;
        expect(owners, `${p.code} 的 ${holder.party} 不在 ${p.org} 名下`).toContain(holder.party);
      }
    }
  });

  it('動產：預設持有的應有部分合計正確；MV-61 沒有有效持有關係', () => {
    for (const m of movables) {
      if (m.holding.form === 'tenants_in_common') expect(addsUpToOne(m.holding.holders.map((h) => h.share))).toBe(true);
    }
    expect(movables.find((m) => m.code === 'MV-61')!.holding.form).toBe('unknown');
    expect(movables.filter((m) => m.holding.form === 'unknown').map((m) => m.code)).toEqual(['MV-61']);
  });
});

describe('租賃單位與動產', () => {
  it('租賃單位代號的前綴是所屬物件；預設租金為正', () => {
    for (const p of properties) for (const u of p.units) {
      expect(propertyOfUnit(u.code)).toBe(p.code);
      expect(u.defaultRent).toBeGreaterThan(0);
    }
  });

  it('動產：位置指向存在的租賃單位；沒有位置的有位置說明或本來就無位置', () => {
    for (const m of movables) {
      if (m.unit) expect(UNIT_CODES).toContain(m.unit);
    }
    for (const code of ['MV-08', 'MV-09']) expect(movables.find((m) => m.code === code)!.unit).toBeNull();
    expect(movables.find((m) => m.code === 'MV-09')!.locationNote).toBe('銀行保管箱');
  });

  it('動產的類別與種類存在、互相對應，種類的範圍是平台或自己的組織', () => {
    for (const m of movables) {
      const kind = MOVABLE_KINDS.find((k) => k.name === m.kind)!;
      expect(kind, `${m.code} 的種類 ${m.kind} 不在目錄`).toBeDefined();
      expect(kind.category).toBe(m.category);
      expect(['platform', m.org]).toContain(kind.scope);
      const cat = MOVABLE_CATEGORIES.find((c) => c.name === m.category)!;
      expect(['platform', m.org]).toContain(cat.scope);
    }
  });

  it('數量欄只對實體類別有意義：服務類沒有數量，實體類至少 1', () => {
    for (const m of movables) {
      const physical = MOVABLE_CATEGORIES.find((c) => c.name === m.category)!.physical;
      if (physical) expect(m.quantity).toBeGreaterThanOrEqual(1);
      else expect(m.quantity).toBeNull();
    }
  });

  it('預設類別六個、預設種類十個；停用的類別底下沒有動產，停用的種類仍有使用中的動產', () => {
    expect(MOVABLE_CATEGORIES.filter((c) => c.scope === 'platform')).toHaveLength(6);
    expect(MOVABLE_KINDS.filter((k) => k.scope === 'platform')).toHaveLength(10);
    for (const c of MOVABLE_CATEGORIES.filter((x) => !x.enabled)) expect(movables.filter((m) => m.category === c.name)).toHaveLength(0);
    for (const k of MOVABLE_KINDS.filter((x) => !x.enabled)) expect(movables.some((m) => m.kind === k.name && m.status === 'in_use')).toBe(true);
  });

  it('不再使用的動產有日期與原因；拆分的數量加起來等於原本數量', () => {
    for (const m of movables) {
      if (m.status === 'retired') {
        expect(m.retired).toBeDefined();
        expect(isSpecDate(m.retired!.on)).toBe(true);
      } else expect(m.retired).toBeUndefined();
    }
    const mv01 = movables.find((m) => m.code === 'MV-01')!;
    const mv02 = movables.find((m) => m.code === 'MV-02')!;
    expect(mv02.splitFrom).toBe('MV-01');
    expect(mv01.originalQuantity).toBe(3);
    expect(mv01.quantity! + mv02.quantity!).toBe(mv01.originalQuantity);
    expect(mv02.retired).toEqual({ on: '2026-08-31', reason: 'replaced' });
    expect(movables.find((m) => m.code === 'MV-03')!.holding).toEqual(mv01.holding);
    expect(mv02.replacedBy).toBe('MV-03');
    expect(movables.find((m) => m.code === 'MV-26')!.duplicateOf).toBe('MV-27');
  });

  it('動產的來源（replacedBy、splitFrom、duplicateOf）指向存在的動產且同一組織', () => {
    for (const m of movables) {
      for (const ref of [m.replacedBy, m.splitFrom, m.duplicateOf]) {
        if (!ref) continue;
        expect(movables.find((x) => x.code === ref)?.org).toBe(m.org);
      }
    }
  });

  it('動產的位置在自己組織的物件，或是主辦組織提供在受託物件上的動產（MV-40、MV-41、B 的床與門鎖）', () => {
    for (const m of movables) {
      if (!m.unit) continue;
      const own = unitOwner(m.unit) === m.org;
      const operatorProvided = ORGANIZATIONS.find((o) => o.code === m.org)!.side === 'operator';
      expect(own || operatorProvided, `${m.code} 放在別人的物件上，但它的組織不是管理方`).toBe(true);
    }
  });
});

describe('案件', () => {
  it('骨幹步驟能由狀態推出（規格 3.1）', () => {
    for (const c of cases) expect(BACKBONE_STEP[c.state], `${c.code}`).toContain(c.step);
  });

  it('每種業務可用的狀態：租賃、包租、轉租才有退租中、結算中、已結案；委託管理與委託租賃才有已終止、已到期；包租沒有已終止與已到期', () => {
    for (const c of cases) {
      if (['move_out', 'settling', 'closed'].includes(c.state)) expect(['lease', 'master_lease', 'sublease']).toContain(c.kind);
      if (['terminated', 'expired'].includes(c.state)) expect(['management', 'letting_mandate']).toContain(c.kind);
    }
  });

  it('P-06 包租期滿結案：屋主按結束此案件，沒有退租點交與點交證明；沒有押金結算單、退還證明與押金台帳；約定押金只當合約條件', () => {
    const p06 = caseOf('P-06');
    expect(p06).toMatchObject({ kind: 'master_lease', state: 'closed', step: 6, endedReason: 'term_expired' });
    expect(p06.kind === 'master_lease' && p06.moveOut).toBeUndefined();
    const k = contracts.find((x) => x.case === 'P-06')!;
    expect(k.linkedDocuments).toBeUndefined();
    for (const c of cases.filter((x) => x.kind === 'master_lease')) {
      expect(DEPOSIT_LEDGER.some((e) => e.case === c.code), c.code).toBe(false);
      expect(RECEIVABLES.some((e) => e.case === c.code), c.code).toBe(false);
      if (c.kind === 'master_lease' && c.agreedDeposit !== undefined) expect(c.agreedDeposit).toBeLessThanOrEqual(2 * c.masterRent);
    }
    expect(['P-05', 'P-06'].every((code) => { const c = caseOf(code as CaseCode); return c.kind === 'master_lease' && c.agreedDeposit !== undefined; })).toBe(true);
  });

  it('P-06 已結案時底下的轉租都已結案（結束此案件的資料函式把結算中也算進行中，#1022 定案）；轉租的租期沒有超出包租', () => {
    const subs = cases.filter((c) => c.kind === 'sublease' && c.links.some((l) => l.prerequisite === 'P-06'));
    expect(subs.filter((c) => c.state === 'active')).toHaveLength(0);
    expect(subs.map((c) => c.state)).toEqual(['closed', 'closed']);
    for (const c of subs) expect(c.termEnd! <= caseOf('P-06').termEnd!).toBe(true);
  });

  it('委託管理、包租、委託租賃案件都從申請來，租賃與轉租不是', () => {
    for (const c of cases) {
      if (c.kind === 'management' || c.kind === 'master_lease' || c.kind === 'letting_mandate') expect(c.fromRequest, c.code).toBeDefined();
      else expect(c.fromRequest, c.code).toBeUndefined();
    }
  });

  it('標的有多位所有權人的案件有共有人同意：進行中以後的都已完成，確認當事人中的待處理', () => {
    for (const c of cases) {
      if (c.kind === 'sublease') continue;
      const holders = new Set(c.units.flatMap((u) => properties.find((p) => p.code === propertyOfUnit(u))!.holding?.holders.map((h) => h.party) ?? []));
      if (holders.size < 2) {
        expect(c.consents?.length ?? 0, c.code).toBe(0);
        continue;
      }
      if (c.step >= 3) expect(c.consents!.map((x) => x.party).sort(), c.code).toEqual([...holders].sort());
      else for (const x of c.consents!) expect(holders.has(x.party), c.code).toBe(true);
      if (c.step >= 3) expect(c.consents!.every((x) => x.status === 'signed'), c.code).toBe(true);
    }
    for (const code of ['L-03', 'L-05c', 'L-06d', 'M-05c', 'R-05c', 'R-06b'] as const) expect(caseOf(code).consents!.every((x) => x.status === 'signed')).toBe(true);
  });

  it('合約的共有人同意書項目：有多位所有權人且已簽的合約都有已完成的項目', () => {
    for (const code of ['L-05b', 'L-04', 'M-05b', 'R-05b'] as const) {
      const item = contracts.find((k) => k.case === code)!.checklist.find((i) => i.requirementKey.endsWith('.co_owner_consent'))!;
      expect(item, code).toMatchObject({ step: 'parties', required: true, status: 'done', documentType: 'co_owner_consent' });
    }
  });

  it('仲介成交的租賃案件有已完成的不動產說明書：經紀人、出租人、承租人三方，依序簽章', () => {
    for (const code of ['L-05b', 'L-05c', 'L-05d'] as const) {
      const c = caseOf(code) as LeaseCase;
      const roles = c.propertyDisclosure!.map((x) => x.role);
      expect(roles[0]).toBe('經紀人');
      expect(roles[roles.length - 1]).toBe('承租人');
      expect(new Set(roles)).toEqual(new Set(['經紀人', '出租人', '承租人']));
      const dates = c.propertyDisclosure!.map((x) => x.signedOn);
      expect([...dates].sort()).toEqual(dates);
      expect(c.propertyDisclosure![0]!.signer).toEqual({ kind: 'practitioner', account: c.brokerage!.broker });
      expect(c.propertyDisclosure!.at(-1)!.signer).toEqual({ kind: 'tenant', tenant: c.lessee });
      expect(dates.at(-1)! <= c.termStart!).toBe(true);
    }
    for (const c of cases) if (c.kind === 'lease' && !c.brokerage) expect(c.propertyDisclosure).toBeUndefined();
  });

  it('S-03 有交付日，可簽日不晚於基準日', () => {
    const d = caseOf('S-03').delivery!;
    expect(d.deliveredOn! <= SPEC_BASE_DATE && d.signableOn! <= SPEC_BASE_DATE).toBe(true);
  });

  it('合約名稱用法定文件名（#586 定案）', () => {
    expect(CONTRACT_NAMES).toEqual({
      lease: '住宅租賃契約書',
      master_lease: '住宅包租契約書',
      sublease: '住宅轉租契約書',
      management: '租賃住宅委託管理契約書',
      letting_mandate: '房屋委託租賃契約書',
    });
    const json = JSON.stringify(MOCK_DATA);
    for (const banned of ['代租合約', '代管合約', '委託管理租賃住宅契約書', '住宅代管契約書', '不動產出租委託契約書']) {
      expect(json).not.toContain(banned);
    }
    for (const c of cases) expect(contractNameOf(c.kind)).toBe(CONTRACT_NAMES[c.kind]);
  });

  it('單位、承辦人、申請、詢問都指向存在的資料；承辦人屬於主辦組織', () => {
    for (const c of cases) {
      for (const u of c.units) expect(UNIT_CODES).toContain(u);
      const a = accounts.find((x) => x.email === c.assignee)!;
      expect(a.memberships.some((m) => m.org === c.host && m.role !== 'readonly'), `${c.code} 的承辦人 ${c.assignee} 不屬於 ${c.host}`).toBe(true);
      if (c.fromRequest) expect(REQUEST_CODES).toContain(c.fromRequest);
      if (c.kind === 'lease' && c.fromInquiry) expect(INQUIRY_CODES).toContain(c.fromInquiry);
    }
  });

  it('主辦組織的業別符合業務（規格 1.2）', () => {
    for (const c of cases) {
      const org = ORGANIZATIONS.find((o) => o.code === c.host)!;
      if (c.kind === 'management') expect(org.capabilities).toContain('rental_management');
      if (c.kind === 'master_lease' || c.kind === 'sublease') expect(org.capabilities).toContain('master_lease_business');
      if (c.kind === 'letting_mandate') expect(org.capabilities).toContain('brokerage');
      if (c.kind === 'lease' && c.operatingMode === 'managed') expect(org.capabilities).toContain('rental_management');
      if (c.kind === 'lease' && c.operatingMode === 'self_managed') expect(unitOwner(c.units[0]!)).toBe(c.host);
    }
  });

  it('前提關係：種類對得上、前提案件存在、前提與被擋住的案件涵蓋同一個租賃單位', () => {
    const expectedPrereqKind = { managed_under: 'management', sublet_under: 'master_lease', brokered_under: 'letting_mandate' } as const;
    const expectedSelfKind = { managed_under: 'lease', sublet_under: 'sublease', brokered_under: 'lease' } as const;
    for (const c of cases) {
      for (const link of c.links) {
        const pre = caseOf(link.prerequisite);
        expect(pre.kind).toBe(expectedPrereqKind[link.kind]);
        expect(c.kind).toBe(expectedSelfKind[link.kind]);
        expect(c.units.every((u) => pre.units.includes(u)), `${c.code} 的標的不在 ${pre.code} 內`).toBe(true);
      }
    }
  });

  it('租賃與轉租案件都有前提案件，除非屋主自管；自管的租賃沒有 managed_under', () => {
    for (const c of cases) {
      if (c.kind === 'sublease') expect(c.links.some((l) => l.kind === 'sublet_under')).toBe(true);
      if (c.kind === 'lease') expect(c.links.some((l) => l.kind === 'managed_under')).toBe(c.operatingMode === 'managed');
      if (c.kind !== 'lease' && c.kind !== 'sublease') expect(c.links).toHaveLength(0);
    }
  });

  it('同一租賃單位同一種業務同時最多一件有效（草稿、簽署中、進行中）', () => {
    const effective = new Set<CaseState>(['draft', 'signing', 'active']);
    const seen = new Map<string, CaseCode>();
    for (const c of cases) {
      if (!effective.has(c.state)) continue;
      for (const u of c.units) {
        const key = `${c.kind}|${u}`;
        expect(seen.has(key), `${u} 的 ${c.kind} 有兩件有效案件：${seen.get(key)}、${c.code}`).toBe(false);
        seen.set(key, c.code);
      }
    }
  });

  it('押金不超過兩個月租金', () => {
    for (const c of cases) {
      if ((c.kind === 'lease' || c.kind === 'sublease') && c.rent !== null && c.deposit !== null) {
        expect(c.deposit, c.code).toBeLessThanOrEqual(2 * c.rent);
        expect(c.deposit).toBeGreaterThan(0);
      }
    }
  });

  it('委託管理報酬取月租金 8% 到 10%', () => {
    for (const c of cases) {
      if (c.kind === 'management') {
        expect(c.feePercent).toBeGreaterThanOrEqual(8);
        expect(c.feePercent).toBeLessThanOrEqual(10);
      }
    }
  });

  it('委託租賃：委託人負擔半個月租金（雙方合計不超過一個半月）；委託租金等於租賃單位預設租金', () => {
    for (const c of cases) {
      if (c.kind !== 'letting_mandate') continue;
      expect(c.serviceFee * 2).toBe(c.rent);
      const unit = allUnits.find((u) => u.code === c.units[0])!;
      expect(c.rent).toBe(unit.defaultRent);
    }
  });

  it('包租租金低於所轄租賃單位的預設租金合計', () => {
    for (const c of cases) {
      if (c.kind !== 'master_lease') continue;
      const sum = c.units.reduce((acc, u) => acc + allUnits.find((x) => x.code === u)!.defaultRent, 0);
      expect(c.masterRent).toBeLessThan(sum);
    }
  });

  it('包租一件一個物件（D-02）；委託管理得涵蓋同一物件的多個單位（M-05b）', () => {
    for (const c of cases) {
      if (c.kind === 'master_lease') expect(new Set(c.units.map(propertyOfUnit)).size).toBe(1);
      if (c.kind === 'management') expect(new Set(c.units.map(propertyOfUnit)).size).toBe(1);
    }
    expect(caseOf('M-05b').units).toHaveLength(4);
    expect(caseOf('P-05').units).toHaveLength(5);
  });

  it('租期：起日不晚於迄日；案件建立不晚於起日也不晚於今天', () => {
    for (const c of cases) {
      if (c.termStart && c.termEnd) expect(c.termStart <= c.termEnd, c.code).toBe(true);
      expect(daysBetween(c.createdOn, SPEC_BASE_DATE), `${c.code} 建立日在未來`).toBeGreaterThanOrEqual(0);
      if (c.termStart && (c.state === 'active' || c.state === 'closed' || c.state === 'expired' || c.state === 'terminated')) expect(c.createdOn <= c.termStart, c.code).toBe(true);
    }
  });

  it('下游租約的起日落在前提案件的租期內；迄日超出前提的案件固定是下列三件（規格的值，見回報）', () => {
    const overrun: string[] = [];
    for (const c of cases) {
      if (!c.termStart || !c.termEnd) continue;
      for (const link of c.links.filter((l) => l.kind !== 'brokered_under')) {
        const pre = caseOf(link.prerequisite);
        if (!pre.termStart || !pre.termEnd) continue;
        expect(c.termStart >= pre.termStart, `${c.code} 起日早於 ${pre.code}`).toBe(true);
        if (pre.state !== 'terminated' && c.termEnd > pre.termEnd) overrun.push(c.code);
      }
    }
    // 租約比委託管理期間長：租約在委託管理到期後由屋主接手。規格沒有說要不要避免，資料照規格的值保留。
    expect(overrun).toEqual(['L-03', 'L-04', 'L-05c']);
  });

  it('續約的包租 P-05 起日接在 P-06 結束日之後（ADR-0104 決議 4）', () => {
    expect(daysBetween(caseOf('P-06').termEnd!, caseOf('P-05').termStart!)).toBe(1);
  });

  it('提前終止的 M-06b：實際結束日早於原訂結束日', () => {
    const m = caseOf('M-06b');
    expect(m.originalTermEnd! > m.termEnd!).toBe(true);
  });

  it('審閱期：可簽日 = 交付日 + 4 天；交付日不晚於今天（#461 確認第 12 點）', () => {
    for (const c of cases) {
      if (!c.delivery) continue;
      expect(daysBetween(c.delivery.deliveredOn!, c.delivery.signableOn!)).toBe(4);
      expect(c.delivery.deliveredOn! <= SPEC_BASE_DATE).toBe(true);
    }
    expect(caseOf('L-03').delivery).toBeUndefined();
  });

  it('代租：C、D 的刊登與居間經紀人屬於該經紀業者', () => {
    for (const c of cases) {
      if (c.kind === 'lease' && c.brokerage) {
        const a = accounts.find((x) => x.email === c.brokerage!.broker)!;
        expect(a.practitioner?.kind).toBe('broker');
        expect(a.memberships.some((m) => m.org === c.brokerage!.org)).toBe(true);
        const mandate = c.links.find((l) => l.kind === 'brokered_under');
        expect(mandate, `${c.code} 有居間但沒有委託租賃的前提`).toBeDefined();
        expect(caseOf(mandate!.prerequisite).host).toBe(c.brokerage.org);
      }
      if (c.kind === 'letting_mandate' && c.designatedBroker) {
        const a = accounts.find((x) => x.email === c.designatedBroker)!;
        expect(a.practitioner?.kind).toBe('broker');
        expect(a.memberships.some((m) => m.org === c.host)).toBe(true);
      }
    }
  });

  it('L-03 不居間（ADR-0106 決議 8：建立時那家經紀業者沒有涵蓋 0003 房的委託租賃）', () => {
    expect((caseOf('L-03') as LeaseCase).brokerage).toBeUndefined();
  });

  it('同意：L-02 公同共有要全體同意；M-02 與 R-02 等同一位共有人', () => {
    const l02 = caseOf('L-02');
    const parties = l02.consents!.map((x) => x.party).sort();
    expect(parties).toEqual([...properties.find((p) => p.code === 'RE-04')!.holding!.holders.map((h) => h.party)].sort());
    expect(l02.consents!.filter((x) => x.status === 'signed').map((x) => x.party).sort()).toEqual(['PT-CHEN-HUA', 'PT-CHEN-MING']);
    expect(l02.consents!.find((x) => x.party === 'PT-CHEN-MEI')!.method).toBe('paper');
    expect(l02.consents!.find((x) => x.party === 'PT-CHEN-AN')!.method).toBe('guardian');
    for (const code of ['M-02', 'R-02'] as const) expect(caseOf(code).consents!.map((x) => x.party)).toEqual(['PT-HUANG-LING']);
    expect(caseOf('M-02').consents![0]!.resent).toBe(1);
  });

  it('等待的對象存在', () => {
    for (const c of cases) {
      const a = c.awaiting;
      if (!a) continue;
      if (a.kind === 'org') expect(ORG_CODES).toContain(a.org);
      if (a.kind === 'party' && a.party !== 'ops') expect([...PARTY_CODES, ...TENANT_CODES] as string[]).toContain(a.party);
    }
  });

  it('租賃案件的承租人存在；已放棄與前三步的案件可以沒有承租人', () => {
    for (const c of cases) {
      if (c.kind === 'lease' && c.lessee) expect(TENANT_CODES).toContain(c.lessee);
      if (c.kind === 'lease' && c.step >= 4 && c.state !== 'aborted') expect(c.lessee).not.toBeNull();
      if (c.kind === 'sublease' && c.step >= 3) expect(c.sublessee).not.toBeNull();
    }
  });

  it('每個承租人都出現在規格 1.4 指定的案件', () => {
    for (const t of TENANTS) {
      const used = cases.filter((c) => (c.kind === 'lease' && c.lessee === t.code) || (c.kind === 'sublease' && c.sublessee === t.code)).map((c) => c.code);
      expect(used.length, t.code).toBeGreaterThan(0);
      for (const code of used) expect(t.usedIn.replace(/、/g, ',').split(',').map((s) => s.trim())).toContain(code);
    }
  });

  it('五種業務乘上各狀態的涵蓋表完整', () => {
    const steps = (kind: CaseRec['kind']) => new Set(cases.filter((c) => c.kind === kind).map((c) => c.step));
    for (const kind of Object.keys(CONTRACT_NAMES) as CaseRec['kind'][]) {
      expect([...steps(kind)].sort(), `${kind} 缺步驟`).toEqual([2, 3, 4, 5, 6]);
    }
    const has = (kind: CaseRec['kind'], state: CaseState) => cases.some((c) => c.kind === kind && c.state === state);
    const required: Record<CaseRec['kind'], readonly CaseState[]> = {
      lease: ['draft', 'signing', 'active', 'move_out', 'settling', 'closed', 'aborted'],
      // 轉租的結算中不在規格資料裡：S-06b 要先結案，P-06 才能結束此案件（#1022 定案）。結算中由租賃 L-06d 示範
      sublease: ['draft', 'signing', 'active', 'closed'],
      management: ['draft', 'signing', 'active', 'terminated', 'expired'],
      master_lease: ['draft', 'signing', 'active', 'closed'],
      letting_mandate: ['draft', 'signing', 'active', 'expired'],
    };
    for (const [kind, states] of Object.entries(required) as [CaseRec['kind'], readonly CaseState[]][]) {
      for (const s of states) expect(has(kind, s), `${kind} 缺狀態 ${s}`).toBe(true);
    }
    // 規格沒有要求、資料也沒有的組合：新資料結構要不要這些組合由 A 線決定。
    const gaps: [CaseRec['kind'], CaseState][] = [];
    const allStates: CaseState[] = ['draft', 'signing', 'active', 'aborted', 'move_out', 'settling', 'closed', 'terminated', 'expired'];
    const valid: Record<CaseRec['kind'], readonly CaseState[]> = {
      lease: ['draft', 'signing', 'active', 'aborted', 'move_out', 'settling', 'closed'],
      sublease: ['draft', 'signing', 'active', 'aborted', 'move_out', 'settling', 'closed'],
      management: ['draft', 'signing', 'active', 'aborted', 'terminated', 'expired'],
      master_lease: ['draft', 'signing', 'active', 'aborted', 'move_out', 'settling', 'closed'],
      letting_mandate: ['draft', 'signing', 'active', 'aborted', 'terminated', 'expired'],
    };
    for (const kind of Object.keys(valid) as CaseRec['kind'][]) for (const s of allStates) if (valid[kind].includes(s) && !has(kind, s)) gaps.push([kind, s]);
    expect(gaps).toEqual([
      ['sublease', 'aborted'], ['sublease', 'move_out'], ['sublease', 'settling'],
      ['management', 'aborted'],
      ['master_lease', 'aborted'], ['master_lease', 'move_out'], ['master_lease', 'settling'],
      ['letting_mandate', 'aborted'], ['letting_mandate', 'terminated'],
    ]);
  });
});

describe('申請', () => {
  it('申請的對象、標的存在；接收方有對應的業別', () => {
    for (const r of REQUESTS) {
      const to = ORGANIZATIONS.find((o) => o.code === r.to)!;
      expect(to.capabilities).toContain(r.kind === 'management' ? 'rental_management' : r.kind === 'master_lease' ? 'master_lease_business' : 'brokerage');
      for (const p of r.properties) expect(PROPERTY_CODES).toContain(p);
    }
  });

  it('已接受或已完成的申請都成立案件；待處理與被拒絕的沒有案件', () => {
    for (const r of REQUESTS) {
      const made = cases.filter((c) => c.fromRequest === r.code);
      if (r.status === 'accepted' || r.status === 'completed') expect(made.length, r.code).toBeGreaterThan(0);
      else expect(made, r.code).toHaveLength(0);
      for (const c of made) expect(c.host).toBe(r.to);
    }
    expect(cases.filter((c) => c.fromRequest === 'RQ-05').map((c) => c.code).sort()).toEqual(['P-01', 'P-03', 'P-04']);
    expect(cases.filter((c) => c.fromRequest === 'RQ-04').map((c) => c.code)).toEqual(['M-02']);
    expect(cases.filter((c) => c.fromRequest === 'RQ-03').map((c) => c.code)).toEqual(['M-01']);
  });

  it('申請共 26 筆：委託管理、包租、委託租賃的案件各有已接受的申請；日期先後合理', () => {
    expect(REQUESTS).toHaveLength(26);
    expect(REQUESTS.filter((r) => r.kind === 'letting_mandate')).toHaveLength(9);
    for (const r of REQUESTS) {
      if (r.decidedOn) expect(r.submittedOn <= r.decidedOn, r.code).toBe(true);
      for (const c of cases.filter((x) => x.fromRequest === r.code)) expect(r.decidedOn! <= c.createdOn, `${r.code} → ${c.code}`).toBe(true);
    }
  });

  it('成立的案件涵蓋申請的標的', () => {
    for (const r of REQUESTS) {
      const made = cases.filter((c) => c.fromRequest === r.code);
      const props = new Set(made.flatMap((c) => c.units.map(propertyOfUnit)));
      if (made.length) expect([...props].sort()).toEqual([...r.properties].sort());
    }
  });

  it('代辦申請有代辦對象；被拒絕的申請有理由；RQ-07 沒有標的、沒有屋主組織', () => {
    for (const r of REQUESTS) {
      if (r.status === 'rejected') expect(r.rejectionReason).toBeTruthy();
      if (r.submittedBy !== r.ownerOrg) expect(r.proxyFor, r.code).toBeDefined();
    }
    const rq7 = REQUESTS.find((r) => r.code === 'RQ-07')!;
    expect(rq7.properties).toHaveLength(0);
    expect(rq7.ownerOrg).toBeNull();
  });
});

describe('刊登與詢問', () => {
  it('公開中 5 筆、已下架 3 筆；公開的有條件欄、座標在雙北、3 到 5 張照片', () => {
    expect(LISTINGS.filter((l) => l.status === 'public')).toHaveLength(5);
    expect(LISTINGS.filter((l) => l.status === 'delisted')).toHaveLength(3);
    for (const l of LISTINGS) {
      expect(l.photoCount).toBeGreaterThanOrEqual(3);
      expect(l.photoCount).toBeLessThanOrEqual(5);
      if (l.status === 'public') {
        expect(l.terms).not.toBeNull();
        expect(l.approxLocation!.lat).toBeGreaterThan(24.6);
        expect(l.approxLocation!.lat).toBeLessThan(25.3);
        expect(l.approxLocation!.lng).toBeGreaterThan(121.3);
        expect(l.approxLocation!.lng).toBeLessThan(121.8);
        expect(l.delistedOn).toBeUndefined();
      } else {
        expect(l.delistedOn && l.delistReason).toBeTruthy();
      }
    }
  });

  it('公開刊登的租金與租賃單位預設租金一致；押金不超過兩個月租金', () => {
    for (const l of LISTINGS) {
      if (!l.terms) continue;
      expect(l.terms.rent).toBe(allUnits.find((u) => u.code === l.unit)!.defaultRent);
      expect(l.terms.deposit).toBeLessThanOrEqual(2 * l.terms.rent);
    }
  });

  it('刊登資格：屋主刊自己的、包租業刊自己轉租的、經紀業者刊有生效的委託租賃案件涵蓋的單位', () => {
    for (const l of LISTINGS) {
      const lister = ORGANIZATIONS.find((o) => o.code === l.lister)!;
      const owner = unitOwner(l.unit);
      const mandate = cases.find((c) => c.kind === 'letting_mandate' && c.host === l.lister && c.units.includes(l.unit) && c.listing === l.code);
      const master = cases.find((c) => c.kind === 'master_lease' && c.host === l.lister && c.state === 'active' && c.units.includes(l.unit));
      expect(owner === l.lister || mandate !== undefined || master !== undefined, `${l.code} 的刊登者沒有刊登資格`).toBe(true);
      // 經紀業者刊登必須指定自家的經紀人；其他刊登者沒有指定
      if (lister.capabilities.includes('brokerage')) {
        expect(l.designatedBroker, l.code).toBeDefined();
        expect(l.brokerConfirmedOn).toBeDefined();
        expect(accounts.find((a) => a.email === l.designatedBroker)!.memberships.some((m) => m.org === l.lister)).toBe(true);
      } else expect(l.designatedBroker).toBeUndefined();
    }
  });

  it('自動下架：委託租賃到期時下架；租賃案件送簽時下架；公開中的刊登沒有結束的委託租賃', () => {
    const ls08 = LISTINGS.find((l) => l.code === 'LS-08')!;
    expect(ls08.delistReason).toBe('mandate_expired');
    expect(ls08.delistedOn).toBe(caseOf('R-06').termEnd);
    for (const l of LISTINGS.filter((x) => x.delistReason === 'lease_signing')) {
      const lease = cases.find((c) => c.kind === 'lease' && c.units.includes(l.unit) && c.brokerage && c.termStart && c.termStart > l.delistedOn!);
      expect(lease, `${l.code} 下架後沒有成交的租賃案件`).toBeDefined();
    }
    for (const c of cases.filter((x): x is LettingMandateCase => x.kind === 'letting_mandate' && x.listing !== undefined)) {
      const l = LISTINGS.find((x) => x.code === c.listing)!;
      expect(l.unit).toBe(c.units[0]);
      expect(l.lister).toBe(c.host);
      if (c.state === 'expired') expect(l.status).toBe('delisted');
    }
  });

  it('詢問：指向存在的刊登；詢問者的手機格式；已擬約的詢問恰好被一件租賃案件引用，且標的相符', () => {
    for (const i of INQUIRIES) {
      expect(LISTING_CODES).toContain(i.listing);
      const drafted = cases.filter((c) => c.kind === 'lease' && c.fromInquiry === i.code);
      if (i.status === 'drafted') expect(drafted).toHaveLength(1);
      for (const c of drafted) expect(c.units).toContain(LISTINGS.find((l) => l.code === i.listing)!.unit);
    }
    expect((caseOf('L-01') as LeaseCase).fromInquiry).toBe('IQ-03');
  });

  it('詢問數量與規格 3.4 一致，已下架刊登的詢問都已關閉', () => {
    const count = (l: string) => INQUIRIES.filter((i) => i.listing === l).length;
    expect([count('LS-01'), count('LS-02'), count('LS-03'), count('LS-04'), count('LS-05'), count('LS-06'), count('LS-07'), count('LS-08')]).toEqual([3, 2, 1, 1, 0, 3, 1, 0]);
    expect(INQUIRIES.filter((i) => i.listing === 'LS-01').map((i) => i.status).sort()).toEqual(['contacted', 'drafted', 'new']);
    for (const i of INQUIRIES) if (LISTINGS.find((l) => l.code === i.listing)!.status === 'delisted') expect(i.status).toBe('closed');
  });

  it('恰好一筆詢問已約好看屋：狀態是已聯絡，看屋日在基準日之後（#869）', () => {
    const booked = INQUIRIES.filter((i) => 'viewing' in i);
    expect(booked.map((i) => [i.code, i.status, i.viewing.on > SPEC_BASE_DATE])).toEqual([['IQ-02', 'contacted', true]]);
  });

  it('刊登標題像真的刊登：不帶「示範」與規格代號，彼此不重複，60 字以內（#1231）', () => {
    for (const l of LISTINGS) {
      expect(l.title, l.code).not.toMatch(/示範|[A-Z]{2}-\d|\d{4}/);
      expect(l.title.length, l.code).toBeLessThanOrEqual(60);
      const property = properties.find((p) => p.units.some((u) => u.code === l.unit))!;
      expect(l.title, l.code).toContain(`${property.district}${property.address.split('（')[0]}`);
    }
    expect(new Set(LISTINGS.map((l) => l.title)).size).toBe(LISTINGS.length);
  });

  it('詢問者的 email 不含內部代號，彼此不重複；成交的承租人用承租人的 email（#1231）', () => {
    for (const i of INQUIRIES) {
      expect(i.email, i.code).toMatch(/^[a-z][a-z.0-9]*@example\.com$/);
      expect(i.email, i.code).not.toMatch(/iq|\d{2}/);
      const tenant = TENANTS.find((t) => t.name === i.name);
      if (tenant) expect(i.email, i.code).toBe(tenant.email);
    }
    expect(new Set(INQUIRIES.map((i) => i.email)).size).toBe(INQUIRIES.length);
  });

  it('D 的兩則詢問來自同一支手機（示範「重複」）', () => {
    const phones = INQUIRIES.filter((i) => i.listing === 'LS-02').map((i) => i.phone);
    expect(new Set(phones).size).toBe(1);
  });
});

describe('修繕與帳務', () => {
  it('修繕：案件與動產存在；動產在案件的租賃單位上；已完成的有完成日與費用', () => {
    for (const r of REPAIRS) {
      const c = caseOf(r.case);
      if (r.movable) {
        const m = movables.find((x) => x.code === r.movable)!;
        expect(c.units).toContain(m.unit);
      }
      if (r.status === 'completed') {
        expect(r.completedOn).toBeDefined();
        expect(r.cost).toBeGreaterThan(0);
      }
      expect(r.visibleTo).toContain(r.handler);
    }
  });

  it('代管案件的報修由代管業者處理；只有業者記了轉知屋主的（RP-04）由屋主處理，業者仍看得到', () => {
    const managed = REPAIRS.filter((r) => { const c = caseOf(r.case); return c.kind === 'lease' && c.operatingMode === 'managed'; });
    expect(managed.filter((r) => r.forwardedToOwner).map((r) => r.code)).toEqual(['RP-04']);
    for (const r of managed) {
      const c = caseOf(r.case);
      const mandate = caseOf(c.links.find((l) => l.kind === 'managed_under')!.prerequisite) as ManagementCase;
      expect(mandate.scope, `${mandate.code} 的委託範圍`).toContain('repair');
      expect(r.handler, r.code).toBe(r.forwardedToOwner ? unitOwner(c.units[0]!) : c.host);
      expect(r.visibleTo, r.code).toContain(c.host);
    }
  });

  it('M-05c 的委託範圍四項都有：修繕是委託管理契約的固定項目（規格 3.2，#1206）', () => {
    expect((caseOf('M-05c') as ManagementCase).scope).toEqual(['rent_collection', 'deposit_management', 'repair', 'handover']);
    expect(caseOf('M-05c').summary).not.toContain('不含修繕');
  });

  it('RP-01 的屋主摘要經由動產 MV-70；RP-05 開了超過 14 天', () => {
    expect(REPAIRS.find((r) => r.code === 'RP-01')!.ownerSummaryVia).toBe('MV-70');
    expect(daysBetween(REPAIRS.find((r) => r.code === 'RP-05')!.reportedOn, SPEC_BASE_DATE)).toBeGreaterThan(14);
  });

  it('應收期別：只對進行中的租賃與轉租案件，金額等於案件租金，到今天為止', () => {
    const billed = new Set(RECEIVABLES.map((r) => r.case));
    for (const c of cases) {
      const should = (c.kind === 'lease' || c.kind === 'sublease') && (c.state === 'active' || c.state === 'move_out');
      expect(billed.has(c.code), c.code).toBe(should);
    }
    for (const r of RECEIVABLES) {
      const c = caseOf(r.case);
      expect(r.amount).toBe((c as LeaseCase).rent);
      expect(r.dueOn <= SPEC_BASE_DATE).toBe(true);
      expect(r.periodStart >= c.termStart!).toBe(true);
    }
  });

  it('L-05e：12 月期別付款日 12-05、寬限 5 天、未入帳而逾期；11 月租金代收未交付', () => {
    const dec = RECEIVABLES.find((r) => r.case === 'L-05e' && r.periodStart === '2026-12-01')!;
    expect(dec).toMatchObject({ dueOn: '2026-12-05', graceDays: 5, status: 'unpaid' });
    const nov = RECEIVABLES.find((r) => r.case === 'L-05e' && r.periodStart === '2026-11-01')!;
    expect(nov.deliveryDueOn).toBe('2026-11-15');
    expect(nov.deliveredOn).toBeUndefined();
    expect(RECEIVABLES.filter((r) => r.status === 'unpaid')).toHaveLength(1);
    expect(RECEIVABLES.filter((r) => r.deliveryDueOn && !r.deliveredOn)).toHaveLength(1);
  });

  it('押金台帳：每件有押金的案件有收入分錄；L-06a 42,000 扣抵 3,500 返還 38,500；L-06d 的結算單是草稿', () => {
    for (const c of cases) {
      if ((c.kind === 'lease' || c.kind === 'sublease') && c.deposit !== null && c.termStart && c.termStart <= SPEC_BASE_DATE && !['draft', 'signing', 'aborted'].includes(c.state)) {
        expect(DEPOSIT_LEDGER.some((e) => e.case === c.code && e.kind === 'received' && e.amount === c.deposit), c.code).toBe(true);
      }
    }
    const l06a = DEPOSIT_LEDGER.filter((e) => e.case === 'L-06a');
    const received = l06a.find((e) => e.kind === 'received')!.amount;
    const deducted = l06a.filter((e) => e.kind === 'deduction').reduce((a, e) => a + e.amount, 0);
    const refunded = l06a.filter((e) => e.kind === 'refund').reduce((a, e) => a + e.amount, 0);
    expect([received, deducted, refunded]).toEqual([42000, 3500, 38500]);
    expect(received - deducted).toBe(refunded);
    expect(DEPOSIT_LEDGER.filter((e) => e.case === 'L-06d' && e.kind === 'deduction')).toMatchObject([{ amount: 1200, status: 'draft' }]);
    // 每一件已有退還分錄的案件：收入 − 扣抵 = 退還
    for (const code of new Set(DEPOSIT_LEDGER.filter((e) => e.kind === 'refund' && e.status === 'final').map((e) => e.case))) {
      const rows = DEPOSIT_LEDGER.filter((e) => e.case === code);
      const sum = (k: string) => rows.filter((e) => e.kind === k).reduce((a, e) => a + e.amount, 0);
      expect(sum('received') - sum('deduction'), code).toBe(sum('refund'));
    }
  });
});

describe('合約詳情', () => {
  it('標題是案件種類對應的法定文件名', () => {
    for (const k of contracts) expect(k.documentName).toBe(contractNameOf(caseOf(k.case).kind));
  });

  it('設備附件：動產存在於案件的租賃單位或位置說明；提供者與動產所屬組織相符', () => {
    for (const k of contracts) {
      for (const row of k.equipment ?? []) {
        const m = movables.find((x) => x.code === row.movable)!;
        const c = caseOf(k.case);
        const inUnit = m.unit !== null && c.units.includes(m.unit);
        const inNote = m.unit === null && m.locationNote !== undefined && c.units.some((u) => m.locationNote!.startsWith(propertyOfUnit(u)));
        expect(inUnit || inNote, `${k.case} 的設備 ${m.code} 不在案件的租賃單位`).toBe(true);
        if (row.provider === 'host') expect(m.org).toBe(c.host);
        else expect(m.org).toBe(unitOwner(c.units[0]!));
      }
    }
  });

  it('L-05b：設備附件四列，兩種提供者；執業人員與經紀人都有簽章紀錄；入住點交已確認；簽署紀錄檔可下載', () => {
    const k = contracts.find((x) => x.case === 'L-05b')!;
    expect(k.equipment).toHaveLength(4);
    expect(new Set(k.equipment!.map((e) => e.provider))).toEqual(new Set(['owner', 'host']));
    const prac = k.signing.filter((s) => s.signer.kind === 'practitioner').map((s) => (s.signer.kind === 'practitioner' ? s.signer.account : ''));
    expect(prac.sort()).toEqual(['d.broker@example.com', 'd.pm@example.com']);
    expect(k.signing.every((s) => s.status === 'signed' && s.signedOn)).toBe(true);
    expect(k.history.some((h) => h.event === 'completed')).toBe(true);
    expect(k.history.some((h) => h.event === 'move_in_confirmed')).toBe(true);
    expect(k.signingRecordDownloadable).toBe(true);
    expect((caseOf('L-05b') as LeaseCase).moveIn?.status).toBe('confirmed');
    const owners = k.signing.filter((s) => s.role === '出租人').map((s) => (s.signer.kind === 'party' ? s.signer.party : ''));
    expect(owners.sort()).toEqual(['PT-CHEN-HUA', 'PT-CHEN-MEI', 'PT-CHEN-MING']);
    expect(k.signing.find((s) => s.role === '承租人')!.signer).toEqual({ kind: 'tenant', tenant: 'T03' });
  });

  it('簽署序列：完成的案件人人已簽；簽署中的案件恰好一位目前簽署人', () => {
    for (const k of contracts) {
      const c = caseOf(k.case);
      if (c.state === 'active' || c.state === 'closed' || c.state === 'expired') expect(k.signing.every((s) => s.status === 'signed')).toBe(true);
      if (c.state === 'signing') expect(k.signing.filter((s) => s.status === 'current')).toHaveLength(1);
      const orders = k.signing.map((s) => s.order);
      expect([...orders].sort((a, b) => a - b)).toEqual(orders);
    }
  });

  it('L-04：簽署中，目前簽署人是承租人；衍生自已拒簽的前一份合約並帶拒簽原因', () => {
    const k = contracts.find((x) => x.case === 'L-04')!;
    expect(k.signing.find((s) => s.status === 'current')!.signer).toEqual({ kind: 'tenant', tenant: 'T04' });
    expect(k.derivedFrom).toMatchObject({ rejectedBy: 'T04', reason: '租金打錯成 15,000' });
    expect(k.history.map((h) => h.event)).toEqual(expect.arrayContaining(['rejected', 'copied_as_new_draft']));
    expect(caseOf('L-04').awaiting).toEqual({ kind: 'party', party: 'T04', action: 'sign' });
  });

  it('P-04：輪到出租人的當事人簽署人（代表人）；同意轉租確認書是文件項目', () => {
    const k = contracts.find((x) => x.case === 'P-04')!;
    expect(k.signing.find((s) => s.status === 'current')!.signer).toEqual({ kind: 'party', party: 'PT-SU', onBehalfOf: 'PT-HAOJU' });
    expect(k.checklist.map((i) => i.requirementKey)).toEqual(['master_lease.contract', 'master_lease.sublease_consent']);
    expect(k.checklist.find((i) => i.documentType === 'sublease_consent')!.required).toBe(true);
  });

  it('M-05b：委託標的清單四列，每列委託範圍四項，且等於案件涵蓋的租賃單位', () => {
    const k = contracts.find((x) => x.case === 'M-05b')!;
    expect(k.targets).toHaveLength(4);
    for (const t of k.targets!) expect(t.scope).toHaveLength(4);
    expect(k.targets!.map((t) => t.unit).sort()).toEqual([...caseOf('M-05b').units].sort());
  });

  it('R-05b：委託人三位、受託人 D、期間與服務報酬齊全，連到公開中的刊登', () => {
    const c = caseOf('R-05b');
    expect(c.kind === 'letting_mandate' && c.owners).toHaveLength(3);
    expect(c.host).toBe('D');
    expect(c.termStart && c.termEnd).toBeTruthy();
    const k = contracts.find((x) => x.case === 'R-05b')!;
    expect(k.linkedListing).toBe('LS-02');
    expect(LISTINGS.find((l) => l.code === 'LS-02')!.status).toBe('public');
  });

  it('S-03：現況確認書已填；設備附件只有 B 的動產，沒有屋主的冷氣 MV-60', () => {
    const k = contracts.find((x) => x.case === 'S-03')!;
    expect(k.conditionReportFilled).toBe(true);
    expect(k.equipment!.map((e) => e.movable)).toEqual(['MV-52', 'MV-57']);
    for (const e of k.equipment!) {
      expect(e.provider).toBe('host');
      expect(movables.find((m) => m.code === e.movable)!.org).toBe('B');
    }
    expect(k.equipment!.map((e) => e.movable)).not.toContain('MV-60');
    expect(caseOf('S-03').state).toBe('draft');
  });

  it('L-06a：已完成；連到點交證明、押金結算單、退還證明三份文件', () => {
    const k = contracts.find((x) => x.case === 'L-06a')!;
    expect(k.linkedDocuments!.map((d) => d.type).sort()).toEqual(['deposit_refund_certificate', 'deposit_settlement', 'handover_certificate']);
    expect(caseOf('L-06a').state).toBe('closed');
    const lease = caseOf('L-06a') as LeaseCase;
    expect(lease.moveIn?.method).toBe('confirm_link');
    expect(lease.moveOut?.method).toBe('on_site');
  });

  it('L-05a 的設備附件列 MV-01、MV-03、MV-04、MV-05、MV-06（規格 3.2）：這些動產都在 RE-01 且使用中', () => {
    for (const code of ['MV-01', 'MV-03', 'MV-04', 'MV-05', 'MV-06']) {
      const m = movables.find((x) => x.code === code)!;
      expect(m.unit).toBe('RE-01/0000');
      expect(m.status).toBe('in_use');
    }
  });
});

describe('全部日期', () => {
  it('資料裡每個看起來像日期的字串都是有效日期；說明文字不夾日期', () => {
    const bad: string[] = [];
    const walk = (value: unknown, path: string) => {
      if (typeof value === 'string') {
        if (/^\d{4}-\d{2}-\d{2}$/.test(value) && !isSpecDate(value)) bad.push(`${path}=${value}`);
        if (/\d{4}-\d{2}-\d{2}/.test(value) && !/^\d{4}-\d{2}-\d{2}$/.test(value)) bad.push(`${path} 的文字夾了日期：${value}`);
      } else if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${path}[${i}]`));
      else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`);
    };
    walk(MOCK_DATA, 'data');
    expect(bad).toEqual([]);
  });

  it('審核項目：指向存在的物件與帳號', () => {
    for (const r of REVIEW_ITEMS) {
      if ('property' in r) expect(PROPERTY_CODES).toContain(r.property);
      if ('account' in r) expect(ACCOUNT_EMAILS).toContain(r.account);
    }
    expect(REVIEW_ITEMS.map((r) => r.kind).sort()).toEqual(['employment', 'guardian_proof', 'paper_consent', 'registration_returned', 'registration_review']);
  });
});
