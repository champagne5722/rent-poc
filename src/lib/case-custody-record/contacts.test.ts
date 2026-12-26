import { describe, expect, it } from 'vitest';
import type { OrgTx } from '../pg/with-tx';
import { knownContacts, withoutContacts } from './contacts';
import { findHandedOverFile, getHandedOverCase, listHandedOverCases } from './index';

// 拿掉聯絡資料時，編號原樣留著，長文字不會變慢（#1593）。
// 資料庫多數編號限定 26 碼的 ULID，所以清單與檔案的編號用固定的回傳內容測；沒有限制的編號欄位在 record-suite.ts 用真的資料庫測。

/** 每一個裡面都有一段像電話的數字，舊的規則會改壞。 */
const UUIDS = [
  'e076d772-0969-4146-87e5-01e976bea49a',
  '32278bd8-4c2d-43f2-8f03-2492269bc2cd',
  'f424efd5-8702-4121-8a67-eb0367215488',
  'e75ebcd2-da4e-4a08-9268-3889a06362cb',
  '59ce4a03-7991-4782-b5aa-4d64b7a46127',
  '06314a03-2086-4627-aa26-298b453429aa',
];
/** 不是 UUID 的編號：看起來就是電話或 Email。 */
const OTHERS = ['0912345678', 'P-0912-345-678', '0223456789', '+886912345678', 'ref@example.com', 'case 02 2345 6789'];

describe('編號原樣回傳', () => {
  it.each([...UUIDS, ...OTHERS])('%s：清單與紀錄裡的每一種編號都不變，用清單回的編號開得到紀錄與檔案', async (value) => {
    const at = '2026-12-01T00:00:00.000Z';
    // 同一個值加上不同結尾，才看得出是哪一個編號被改
    const id = Object.fromEntries(
      ['case', 'asset', 'unit', 'event', 'contract', 'contractEvent', 'property', 'document', 'task', 'period', 'receipt', 'journal', 'settlement', 'inspection', 'supplement', 'repair', 'note', 'photo'].map((k) => [k, `${value}/${k}`]),
    ) as Record<string, string>;
    const row = { case_id: id.case, created_at: at };
    const tables = {
      cases: [{ ...row, id: id.case, title: '松仁路 0912345678', case_kind: 'lease', state: 'active' }],
      case_targets: [{ asset_type: 'property', asset_id: id.asset, rental_unit_id: id.unit }],
      case_events: [{ id: id.event, type: 'terminated', payload: { reason: '改打 0912345678' }, occurred_at: at }],
      contracts: [{ ...row, id: id.contract, fields: {} }],
      contract_events: [{ ...row, id: id.contractEvent, contract_id: id.contract, type: 'sent', note: '寄送給承租人 tenant@example.com' }],
      contract_mandate_items: [{ contract_id: id.contract, property_id: id.property, rental_unit_id: id.unit }],
      documents: [{ ...row, id: id.document }],
      sign_tasks: [{ ...row, id: id.task, subject_id: id.contract }],
      receivable_periods: [{ id: id.period, amount: 1 }],
      receipt_confirmations: [{ id: id.receipt, amount: 1, recorded_at: at }],
      ledger_journals: [{ id: id.journal, posted_at: at }],
      ledger_entries: [{ journal_id: id.journal, account: `liability.deposit.${id.case}`, debit: 0, credit: 5 }],
      case_settlements: [{ ...row, id: id.settlement }],
      inspection_records: [{ ...row, id: id.inspection, equipment_rows: [{ movableId: id.asset, note: '找 0912345678' }] }],
      inspection_supplements: [{ ...row, id: id.supplement, record_id: id.inspection }],
      repair_records: [{ ...row, id: id.repair }],
      repair_internal_notes: [{ ...row, id: id.note, record_id: id.repair }],
      repair_photos: [{ id: id.photo, record_id: id.repair, object_key: `org/${id.photo}.jpg`, sha256: 'a'.repeat(64), file_name: '照片.jpg', content_type: 'image/jpeg' }],
    };
    const tx = {
      kind: 'org',
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes('handed_over_cases')) return { rows: [{ case_id: id.case, title: '松仁路 0912345678', case_kind: 'lease', state: 'active', started_at: new Date(at), ended_at: new Date(at), contacts: [] }] };
        return { rows: [{ record: params?.[0] === id.case ? { startedAt: at, endedAt: at, contacts: [], tables } : null }] };
      },
    } as unknown as OrgTx;

    const [listed] = await listHandedOverCases(tx);
    expect(listed).toMatchObject({ caseId: id.case, title: '松仁路' });
    const record = (await getHandedOverCase(tx, listed.caseId))!;
    expect(record).not.toBeNull();
    const body = JSON.stringify(record);
    for (const [name, written] of Object.entries(id)) expect(body, name).toContain(JSON.stringify(written));
    expect(record.journals[0].entries[0].account).toBe(`liability.deposit.${id.case}`);
    expect(record.deposit.balance).toBe(5);
    // 旁邊的文字照樣拿掉
    expect([record.title, record.events[0].note, record.contracts[0].events[0].note, record.inspections[0].equipmentRows]).toEqual(['松仁路', '改打', '寄送給承租人', [{ movableId: id.asset, note: '找' }]]);
    expect(await findHandedOverFile(tx, listed.caseId, record.files[0].kind, record.files[0].id)).toMatchObject({ id: id.photo, recordId: id.repair, objectKey: `org/${id.photo}.jpg` });
  });

  it.each(UUIDS)('文字裡夾著 %s：編號留著，旁邊的電話與 Email 照樣拿掉', (uuid) => {
    const written = {
      note: `單號${uuid}請寄王小明@例子.tw，${uuid}/a@b.com、a@b.com-${uuid}，09 ${uuid} 或 0912345678-${uuid}`,
      upper: `單號 ${uuid.toUpperCase()} 電話 0912-345-678`,
      ulid: '合約01KDC0912345678ABCDEFGHJKM請寄王小明@例子.tw',
      email: `${uuid}@example.com`,
    };
    expect(withoutContacts(written)).toEqual({
      note: `單號${uuid}，${uuid}、-${uuid}，09 ${uuid} 或 -${uuid}`,
      upper: `單號 ${uuid.toUpperCase()} 電話`,
      ulid: '合約01KDC0912345678ABCDEFGHJKM',
      email: '',
    });
  });
});

describe('不在案件資料裡的聯絡資料：照號碼的樣子拿掉', () => {
  it.each([
    ['區碼前面有斜線', '5樓之1/02-2345-6789', '5樓之1/'],
    ['區碼前面有句點', '1.02-2345-6789', '1.'],
    ['分機後面接第二支', '02-2345-6789#123/02-8765-4321', '/'],
    ['黏在英文後面，整段 20 個字以上', 'wangxiaoming0912345678', 'wangxiaoming'],
    ['26 個字，但不是編號', 'abcdefghjkmnpqrs0912345678', 'abcdefghjkmnpqrs'],
    ['底線、不換行空白、不換行連字號', '打 0912_345_678、0912\u00a0345\u00a0678 或 02\u20112345\u20116789', '打 、 或'],
    ['單價後面接句點與中文', '單價@1200元.含稅', '單價@1200元.含稅'],
    ['數字開頭的網域', '寄給 王小明@163.com 了', '寄給 了'],
    ['日期與金額', '114-01-05 1250000 元，2026_01_05，2026-08 1500 2000', '114-01-05 1250000 元，2026_01_05，2026-08 1500 2000'],
    ['完整日期後面接時段', '點交 2026-01-05 (1400-1600)，2026/01/05 0900~1200，2026.01.05（1400－1600）', '點交 2026-01-05 (1400-1600)，2026/01/05 0900~1200，2026.01.05（1400－1600）'],
    ['完整日期後面接的不是時刻，照樣當成電話', '2026-01-02-2345-6789，2026/1/02 (2345-6789)', '2026-01-，2026/1/)'],
    ['前面不是完整日期時，像時段的號碼照樣拿掉', '1/02-2345-1600，5樓之1/05-1400-1600', '1/，5樓之1/'],
    ['雜湊', `雜湊 ${'ab0912345678cdef'.repeat(4)}`, `雜湊 ${'ab0912345678cdef'.repeat(4)}`],
  ])('%s', (_name, written, read) => {
    expect(withoutContacts(written)).toBe(read);
  });
});

describe('案件已知的聯絡資料', () => {
  const clean = (known: unknown[], text: string) => withoutContacts(text, knownContacts(known));

  it('少於 8 碼的電話、少於 8 個英數字的 Email、像日期的 8 碼數字，不拿來比對', () => {
    expect(clean(['123-4567', '12345', 'a@b.co', '2026-1226'], '1234567 元，12345 號，ab co，2026-12-26')).toBe('1234567 元，12345 號，ab co，2026-12-26');
    expect(clean(['02-2026-1226'], '2026-12-26 打 02、2026、1226')).toBe('2026-12-26 打');
    expect(clean(['23456789'], 'a23456789b')).toBe('ab');
  });

  it('一格裡寫了兩支電話、分機或說明文字：每一支都認得，說明裡的時間不當成電話', () => {
    const known = ['0912-345-678 / 02-2345-6789 轉 12，週一到週五 09:00-18:00，或 wang.repair@example.com'];
    expect(clean(known, 'x0912、345、678x，x02、2345、6789x，wang repair example com，09:00-18:00')).toBe('xx，xx，，09:00-18:00');
  });

  it('一格裡兩支電話只隔空白，其中有沒寫區碼的市話：每一支都認得', () => {
    expect(clean(['0912345678 2345-6789'], 'x0912、345、678x，x2345、6789x')).toBe('xx，xx');
    expect(clean(['2345-6789 8765-4321'], 'x2345、6789x，x8765、4321x')).toBe('xx，xx');
    expect(clean(['２３４５\u2212６７８９'], 'x2345、6789x')).toBe('xx');
    expect(clean(['2345-6789 09:00-18:00'], 'x2345、6789x 09:00-18:00')).toBe('xx 09:00-18:00');
    expect(clean(['2345-6789 9-18 時'], 'x2345、6789x')).toBe('xx');
  });

  it('聯絡備註裡的日期與時間不當成電話', () => {
    const known = ['114-01-05 09:00 起', '2026-01-05 09:00 起', '2026/1/5 0900 起', '20260105 0900 起', '114.01.05-114.12.31 請打 0912-345-678'];
    const text = '114-01-05 09:30 點交，2026-01-05 09:45，2026/1/5 0900，20260105 0900，114.01.05-114.12.31';
    expect(clean(known, text)).toBe(text);
    expect(clean(known, '0912、345、678')).toBe('');
  });

  it('沒有值、不是文字的值略過；時間欄位與編號欄位不動', () => {
    const known = knownContacts([null, undefined, true, '', 'clause', '0912345678']);
    const value = { assetId: '0912345678', createdAt: '2026-09-12T03:45:06.780Z', on: '2026-09-12', note: '0912、345、678' };
    expect(withoutContacts(value, known)).toEqual({ ...value, note: '' });
  });
});

describe('長文字', () => {
  // 隨長度平方增加的規則在這個長度要好幾秒，逐字走過的只要幾毫秒
  it.each([
    ['沒有空白，結尾是 @', `${'a'.repeat(50_000)}@`],
    ['中文沒有空白，結尾是 @', `${'請'.repeat(50_000)}@`],
    ['很多 @', 'a@'.repeat(25_000)],
    ['很多句點', `a@${'b.'.repeat(25_000)}`],
    ['句點與數字', `a@${'1.'.repeat(25_000)}`],
    ['像電話的開頭', '09-'.repeat(17_000)],
    ['一碼一格', '9 '.repeat(25_000)],
    ['很多加號', '+1 '.repeat(17_000)],
    ['電話後面很多空白', `0912345678${' '.repeat(50_000)}x`],
    ['不到 20 碼的英數字', 'a1b2c3d4e5f6-'.repeat(4_000)],
  ])('%s：五萬字在半秒內處理完', (_name, text) => {
    const start = performance.now();
    withoutContacts(text);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it.each([
    ['一段包著一段', `${'0912'.repeat(5_000)}${'345678'.repeat(5_000)}`],
    ['差一碼的電話', '0912345670-'.repeat(4_500)],
    ['差一個字的 Email', 'tenant@example.co '.repeat(2_800)],
    ['很多電話', '0912345678 '.repeat(4_500)],
    ['沒有空白的中文', '請'.repeat(50_000)],
  ])('拿已知的 40 筆比對，%s：五萬字在半秒內處理完', (_name, text) => {
    const known = knownContacts(Array.from({ length: 20 }, (_, i) => [`09123456${String(78 + i).padStart(2, '0')}`, `tenant${i || ''}@example.com`]).flat());
    const start = performance.now();
    withoutContacts(text, known);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
