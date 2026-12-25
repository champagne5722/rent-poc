import { describe, expect, it } from 'vitest';
import { canonical, withDeviations } from '../official-forms/verbatim-kit';
import type { EquipmentAnnexRow } from '../types';
import { FILLED_TENANT_REPAIR_ANNEX } from './annex-fixtures';
import {
  TENANT_REPAIR_EXPLANATION,
  TENANT_REPAIR_ANNEX_DEVIATIONS,
  blankTenantRepairAnnex,
  renderTenantRepairAnnex,
  tenantRepairAnnexInputError,
  tenantRepairAnnexIssueList,
  tenantRepairAnnexIssues,
  tenantRepairRowsOf,
} from './repair-annex';
import {
  OFFICIAL_LEASE_REPAIR_COLUMNS,
  OFFICIAL_LEASE_REPAIR_DATE_LINE,
  OFFICIAL_LEASE_REPAIR_LETTER,
  OFFICIAL_LEASE_REPAIR_NOTES,
  OFFICIAL_LEASE_REPAIR_SCHEDULE_TITLE,
  OFFICIAL_LEASE_REPAIR_SIGNERS,
  OFFICIAL_LEASE_REPAIR_SIGNING_DATE,
  OFFICIAL_LEASE_REPAIR_TITLE,
  OFFICIAL_LEASE_REPAIR_ZONES,
} from './repair-annex-official.fixture';
import type { TenantRepairAnnex } from './repair-annex-types';

// 住宅租賃契約書附件三「承租人負責修繕項目及範圍確認書」（#1338）。接縫是 repair-annex.ts 的公開函式。
// 列在明細表的由承租人修，沒列的由出租人修（公告第十一點第三項、附註 2）。方向和包租、轉租的附件三相反。

const PARTIES = { lessorName: '', tenantName: '' };
const doc = (annex: TenantRepairAnnex | undefined, equipment: readonly EquipmentAnnexRow[] = [], method: 'online' | 'paper' = 'paper') =>
  renderTenantRepairAnnex(annex, equipment, { ...PARTIES, signingMethod: method });
const EQUIPMENT: EquipmentAnnexRow[] = [
  { movableId: 'M1', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '日立' },
  { movableId: 'M2', provider: 'host', name: '燈泡', quantity: 6, repair: 'tenant', note: '' },
];
const codes = (annex: TenantRepairAnnex, equipment: readonly EquipmentAnnexRow[] = []) => tenantRepairAnnexIssueList(annex, equipment).map((i) => i.code);

describe('附件三對得回住宅租賃公告的原文', () => {
  it('標題、開頭的敘述、簽章人、明細表與附註逐字相同；不同的地方都登記在差異清單', () => {
    const d = doc(blankTenantRepairAnnex());
    expect(d.title).toBe(OFFICIAL_LEASE_REPAIR_TITLE);
    expect(canonical(d.letter)).toBe(withDeviations(OFFICIAL_LEASE_REPAIR_LETTER, '附件三開頭（紙本簽署）', TENANT_REPAIR_ANNEX_DEVIATIONS));
    expect(d.signers).toEqual(OFFICIAL_LEASE_REPAIR_SIGNERS);
    expect(canonical(d.signingDate)).toBe(canonical(OFFICIAL_LEASE_REPAIR_SIGNING_DATE));
    expect(d.scheduleTitle).toBe(OFFICIAL_LEASE_REPAIR_SCHEDULE_TITLE);
    expect(canonical(d.filledOnLine)).toBe(canonical(OFFICIAL_LEASE_REPAIR_DATE_LINE));
    expect(d.columns).toEqual(OFFICIAL_LEASE_REPAIR_COLUMNS);
    expect(d.notes.map(canonical)).toEqual(OFFICIAL_LEASE_REPAIR_NOTES.map((n, i) => withDeviations(n, `附件三附註 ${i + 1}`, TENANT_REPAIR_ANNEX_DEVIATIONS)));
  });

  it('開頭的「第＿點第＿項」由系統填第十一條第三項，聯絡方式的「同本契約第＿點」填第二十三條', () => {
    const d = doc(blankTenantRepairAnnex());
    expect(d.letter).toContain('茲依本契約第十一條第三項約定');
    expect(d.notes[2]).toContain('同本契約第二十三條出租人基本資料');
  });

  it('線上簽署：簽訂日寫租賃雙方完成電子簽署之日，簽章日期以電子簽署完成日為準；紙本印空白', () => {
    const online = doc(blankTenantRepairAnnex(), [], 'online');
    expect(canonical(online.letter)).toBe(withDeviations(OFFICIAL_LEASE_REPAIR_LETTER, '附件三開頭（線上簽署）', TENANT_REPAIR_ANNEX_DEVIATIONS));
    expect(online.letter).toContain('並於租賃雙方完成電子簽署之日簽訂住宅租賃契約書在案');
    expect(online.signingDate).toBe('以電子簽署完成日為準');
    expect(doc(blankTenantRepairAnnex(), [], 'paper').signingDate).toBe('民國＿年＿月＿日');
  });

  it('開頭印雙方的姓名', () => {
    const d = renderTenantRepairAnnex(blankTenantRepairAnnex(), [], { lessorName: '王大明', tenantName: '李小姐', signingMethod: 'paper' });
    expect(d.letter.startsWith('承租人李小姐向出租人王大明承租住宅')).toBe(true);
  });

  it('差異清單的每一條都對得到官方原文（清單過期時失敗）', () => {
    const sources: Record<string, string> = {
      '附件三開頭（紙本簽署）': OFFICIAL_LEASE_REPAIR_LETTER,
      '附件三開頭（線上簽署）': OFFICIAL_LEASE_REPAIR_LETTER,
      '附件三附註 3': OFFICIAL_LEASE_REPAIR_NOTES[2],
      '附件三簽署欄（線上簽署）': OFFICIAL_LEASE_REPAIR_SIGNING_DATE,
    };
    for (const d of TENANT_REPAIR_ANNEX_DEVIATIONS) {
      if (sources[d.where]) expect(canonical(sources[d.where]), d.where).toContain(canonical(d.official));
    }
  });
});

describe('明細表的列：設備表裡承租人修的列自動列入，另外得直接加項目', () => {
  it('四個範圍照公告的順序；沒有任何一列的範圍印「無」', () => {
    const d = doc(blankTenantRepairAnnex());
    expect(d.rows).toEqual(OFFICIAL_LEASE_REPAIR_ZONES.map((zone) => [zone, '無', '', '']));
  });

  it('設備表修繕責任是承租人的列帶項目、數量與備註，放在選的範圍；出租人修的設備不列', () => {
    const annex = { ...blankTenantRepairAnnex(), equipmentZones: { M2: 'living' as const } };
    expect(tenantRepairRowsOf(annex, EQUIPMENT)).toEqual([{ source: 'equipment', movableId: 'M2', zone: 'living', item: '燈泡', quantity: '6', note: '' }]);
    expect(doc(annex, EQUIPMENT).rows).toContainEqual(['客餐廳及臥室', '燈泡', '6', '']);
    expect(doc(annex, EQUIPMENT).rows.some((r) => r[1] === '冷氣')).toBe(false);
  });

  it('還沒選範圍的承租人修繕設備先印在「其他」', () => {
    expect(doc(blankTenantRepairAnnex(), EQUIPMENT).rows.at(-1)).toEqual(['其他', '燈泡', '6', '']);
  });

  it('直接加的項目照範圍排；同一範圍多列時範圍名稱只印在第一列', () => {
    const annex: TenantRepairAnnex = {
      ...blankTenantRepairAnnex(),
      rows: [
        { zone: 'kitchen_bath', item: '水龍頭', quantity: '2', note: '濾心自行更換' },
        { zone: 'outdoor', item: '門鈴', quantity: '1', note: '' },
        { zone: 'kitchen_bath', item: '馬桶座墊', quantity: '1', note: '' },
      ],
    };
    expect(doc(annex).rows).toEqual([
      ['室外', '門鈴', '1', ''],
      ['客餐廳及臥室', '無', '', ''],
      ['廚房及衛浴設備', '水龍頭', '2', '濾心自行更換'],
      ['', '馬桶座墊', '1', ''],
      ['其他', '無', '', ''],
    ]);
  });

  it('給承租人看的說明：列出的項目壞了由承租人修，其他由出租人修', () => {
    expect(TENANT_REPAIR_EXPLANATION).toContain('列在明細表的項目壞了，由承租人負責修繕');
    expect(TENANT_REPAIR_EXPLANATION).toContain('沒有列出的項目，由出租人負責修繕');
  });
});

describe('附件三的缺漏（送簽前還差）', () => {
  it('沒有任何一列不算缺漏；只要選了修繕聯絡方式就沒有問題', () => {
    expect(tenantRepairAnnexIssues(FILLED_TENANT_REPAIR_ANNEX, [])).toEqual([]);
  });

  it('修繕聯絡方式必選；空白的附件三只差這一項', () => {
    expect(tenantRepairAnnexIssueList(blankTenantRepairAnnex(), [])).toEqual([{ code: 'repair_annex.contact', row: null, movableId: null, message: '附件三請選修繕聯絡方式' }]);
    expect(tenantRepairAnnexIssueList(undefined, []).map((i) => i.code)).toEqual(['repair_annex.contact']);
  });

  it('選租賃住宅代管業時，名稱、營業地址、聯絡電話、電子郵件信箱四格都要填；選其他時要填內容', () => {
    expect(codes({ ...FILLED_TENANT_REPAIR_ANNEX, contact: 'rental_manager' })).toEqual([
      'repair_annex.manager_name',
      'repair_annex.manager_address',
      'repair_annex.manager_phone',
      'repair_annex.manager_email',
    ]);
    expect(codes({ ...FILLED_TENANT_REPAIR_ANNEX, contact: 'rental_manager', manager: { name: '安心代管', address: '臺北市', phone: '02-1234', email: 'm@example.com' } })).toEqual([]);
    expect(codes({ ...FILLED_TENANT_REPAIR_ANNEX, contact: 'other' })).toEqual(['repair_annex.contact_other']);
  });

  it('有列的時候：填表日期必填、項目名稱必填；承租人修的設備要選範圍，每一條對得回是哪一列', () => {
    const annex: TenantRepairAnnex = { ...FILLED_TENANT_REPAIR_ANNEX, rows: [{ zone: 'other', item: '', quantity: '', note: '' }] };
    expect(tenantRepairAnnexIssueList(annex, EQUIPMENT)).toEqual([
      { code: 'repair_annex.filled_on', row: null, movableId: null, message: '附件三請填明細表的填表日期' },
      { code: 'repair_annex.equipment_zone', row: null, movableId: 'M2', message: '附件三請選設備附件第 2 列「燈泡」屬於哪一個租賃住宅範圍' },
      { code: 'repair_annex.row_item', row: 1, movableId: null, message: '附件三明細表第 1 列請填設備或設施項目' },
    ]);
  });
});

describe('存草稿的格式檢查', () => {
  it('沒有帶或格式正確回 null', () => {
    expect(tenantRepairAnnexInputError(undefined)).toBeNull();
    expect(tenantRepairAnnexInputError(FILLED_TENANT_REPAIR_ANNEX)).toBeNull();
  });

  it.each([
    [null, '附件三的格式不正確'],
    [{ ...FILLED_TENANT_REPAIR_ANNEX, filledOn: 3 }, '附件三的填表日期格式不正確'],
    [{ ...FILLED_TENANT_REPAIR_ANNEX, rows: [{ zone: 'roof', item: 'x', quantity: '', note: '' }] }, '附件三的租賃住宅範圍不正確'],
    [{ ...FILLED_TENANT_REPAIR_ANNEX, rows: [{ zone: 'other', item: 'x'.repeat(101), quantity: '', note: '' }] }, '附件三的設備或設施項目不得超過 100 字'],
    [{ ...FILLED_TENANT_REPAIR_ANNEX, rows: Array.from({ length: 51 }, () => ({ zone: 'other', item: 'x', quantity: '', note: '' })) }, '附件三的項目過多'],
    [{ ...FILLED_TENANT_REPAIR_ANNEX, equipmentZones: { M1: 'roof' } }, '附件三的租賃住宅範圍不正確'],
    [{ ...FILLED_TENANT_REPAIR_ANNEX, contact: 'phone' }, '附件三的修繕聯絡方式不正確'],
    [{ ...FILLED_TENANT_REPAIR_ANNEX, manager: { name: 1 } }, '附件三的租賃住宅代管業格式不正確'],
    [{ ...FILLED_TENANT_REPAIR_ANNEX, contactOther: 'x'.repeat(201) }, '附件三的其他聯絡方式不得超過 200 字'],
  ])('不合格時回說明：%#', (value, message) => {
    expect(tenantRepairAnnexInputError(value)).toBe(message);
  });
});
