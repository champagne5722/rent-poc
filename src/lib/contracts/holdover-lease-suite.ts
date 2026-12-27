import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { termOverlapRefusal, type CaseTermOverlap } from '../case-term-overlap';
import { newUlid } from '../pg/ulid';
import { taipeiDateOf } from '../review-period';
import { NOUN, overlapMessage, SENT, useSendKit, type Draft, type LeaseKind, type OverlappingSendDatabase, type SentKind, type Term, type UnitName, type Units } from './overlapping-send-suite';
import { addDays } from './renewal-draft';

// 原租約已到期、房子還沒點交歸還時，同一個單位的新租約送簽被擋下（#1705，migration 0540 到 0542）的測試本體。
// PGlite 版是 holdover-lease.test.ts，真實 PostgreSQL 版是 holdover-lease.pg.test.ts。
// 每一種情況都比對三處的答案：送簽前檢查、送簽的暫時佔用（org.outbox 的觸發器）、案件離開草稿時的守衛。
// 日期一律從今天（台北）推算，測試不會因為日期到了而改變意思。

const day = (offset: number) => addDays(taipeiDateOf(new Date()), offset);
const term = (from: number, to: number): Term => ({ start: day(from), end: day(to) });

/** 擋下的說明。只寫哪一個單位與原因，不寫對方姓名、組織或案件編號。 */
export const holdoverMessage = (who: string, noun: string) => `這個物件的${who}，原${noun}已到期或終止，房子還沒點交歸還，不能再簽給別人。原${noun}完成退租點交，或登錄催告後推進到結算中，才能送簽。同一位承租人續約而換了 Email 時，請先在原${noun}的案件更正 Email`;

const TENANT_A = { tenantName: '甲承租人', tenantEmail: 'tenant-a@example.com' };
const TENANT_B = { tenantName: '乙承租人', tenantEmail: 'tenant-b@example.com' };
const TENANT_C = { tenantName: '丙承租人', tenantEmail: 'tenant-c@example.com' };

/** 先到期的單位、後來要送簽的單位、說明裡還沒歸還的是誰。 */
const PAIRS: [UnitName, UnitName, string][] = [
  ['whole', 'whole', '整戶'],
  ['roomA', 'roomA', '分租單位「301」'],
  ['whole', 'roomA', '整戶'],
  ['roomA', 'whole', '分租單位「301」'],
];

type Db = { readonly db: OverlappingSendDatabase; readonly kit: ReturnType<typeof useSendKit>['kit'] };

function createSteps(s: Db) {
  const inOrg = (draft: Draft, sql: string, params: unknown[] = []) => s.kit.run(draft.orgId, async (tx) => (await tx.query(sql, params)).rows);

  /** 案件換狀態，和正式流程一樣同時寫案件事件（終止日的鏡像讀事件）。 */
  async function move(draft: Draft, type: string, from: string, to: string, payload: object = {}): Promise<void> {
    await s.kit.run(draft.orgId, async (tx) => {
      await tx.query('UPDATE org.cases SET state = $2 WHERE id = $1', [draft.caseId, to]);
      await tx.query(`INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now())`, [newUlid(), draft.orgId, draft.caseId, type, from, to, JSON.stringify(payload)]);
    });
  }
  const complete = (draft: Draft) => move(draft, 'contract_completed', 'signing', 'active');
  const startMoveOut = (draft: Draft, terminationDate?: string) => move(draft, 'move_out_started', 'active', 'move_out', terminationDate ? { endReason: 'early_termination', terminationDate } : { endReason: 'expiry' });
  const advanceAfterNotice = (draft: Draft) => move(draft, 'advanced_after_notice', 'move_out', 'settling');

  /** 送簽並簽完。 */
  async function signed(draft: Draft): Promise<Draft> {
    await s.kit.send(draft).result;
    await complete(draft);
    return draft;
  }

  /** 走 app_rw 更正承租人的 Email：先加新的成員，再關舊的，最後記更正事件（順序和 replaceTenantMemberEmail 相同）。 */
  async function correctEmail(draft: Draft, to: string): Promise<void> {
    await s.kit.run(draft.orgId, async (tx) => {
      const { rows } = await tx.query<{ id: string; party_id: string }>(`SELECT id, party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessee' AND upper_inf(valid_period)`, [draft.caseId]);
      const party = newUlid();
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '更正')`, [party, to]);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), draft.orgId, draft.caseId, party]);
      await tx.query(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), greatest(now(), lower(valid_period) + interval '1 microsecond'), '[)') WHERE id = $1`, [rows[0].id]);
      await tx.query(`INSERT INTO org.case_events (id, org_id, case_id, type, payload, occurred_at) VALUES ($1, $2, $3, 'member_replaced', $4::jsonb, now())`, [newUlid(), draft.orgId, draft.caseId, JSON.stringify({ relation: 'lessee', fromPartyId: rows[0].party_id, toPartyId: party })]);
    });
  }

  /** 只問守衛：不經過送簽的第一個交易，直接讓案件帶著期間離開草稿，之後回滾。回傳擋下的說明，沒擋是 null。 */
  async function guardMessage(draft: Draft, t: Term): Promise<string | null> {
    const undo = new Error('回滾');
    try {
      await s.kit.run(draft.orgId, async (tx) => {
        await tx.query('UPDATE org.cases SET term_start = $2, term_end = $3 WHERE id = $1', [draft.caseId, t.start, t.end]);
        await tx.query(`UPDATE org.cases SET state = 'signing' WHERE id = $1`, [draft.caseId]);
        throw undo;
      });
    } catch (error) {
      if (error === undo) return null;
      const { code, detail } = error as { code?: string; detail?: string };
      if (code !== '23P01' || !detail) throw error;
      return termOverlapRefusal(JSON.parse(detail) as CaseTermOverlap).message;
    }
    return null;
  }

  /** 讓時間經過：把幾件案件的期間一起往前移，關掉守衛寫入。 */
  async function shiftBack(drafts: Draft[], days: number): Promise<void> {
    await s.db.owner('ALTER TABLE registry.case_terms DISABLE TRIGGER case_terms_no_overlap');
    await s.db.owner('UPDATE registry.case_terms SET term_start = term_start - $2::int, term_end = term_end - $2::int WHERE case_id = ANY($1)', [drafts.map((d) => d.caseId), days]);
    await s.db.owner('ALTER TABLE registry.case_terms ENABLE TRIGGER case_terms_no_overlap');
  }

  /** 再加一位有效的承租人，沒有更正紀錄。 */
  async function addLessee(draft: Draft): Promise<void> {
    await s.kit.run(draft.orgId, async (tx) => {
      const party = newUlid();
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '另一位')`, [party, `other-${party.toLowerCase()}@example.com`]);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), draft.orgId, draft.caseId, party]);
    });
  }

  /** 三處都擋下，說明相同，沒有寄出邀請。 */
  async function expectAllRefuse(draft: Draft, t: Term, message: string): Promise<void> {
    expect(await s.kit.checkMessage(draft, t), '送簽前檢查').toBe(message);
    expect(await guardMessage(draft, t), '資料庫守衛').toBe(message);
    const sending = s.kit.send(draft);
    expect(await s.kit.refusedMessage(sending), '送簽時的暫時佔用').toBe(message);
    await s.kit.expectNotStarted(draft, sending);
  }
  /** 三處都放行，而且真的送得出去。 */
  async function expectAllAllow(draft: Draft, t: Term): Promise<void> {
    expect(await s.kit.checkMessage(draft, t), '送簽前檢查').toBeNull();
    expect(await guardMessage(draft, t), '資料庫守衛').toBeNull();
    await s.kit.send(draft).result;
    expect(await s.kit.stateOf(draft)).toEqual(SENT);
  }

  return { inOrg, complete, startMoveOut, advanceAfterNotice, signed, correctEmail, shiftBack, addLessee, expectAllRefuse, expectAllAllow };
}

export function describeHoldoverLease(label: string, open: () => Promise<OverlappingSendDatabase>): void {
  describe(label, () => {
    const s = useSendKit(open);
    let steps: ReturnType<typeof createSteps>;
    beforeAll(() => {
      steps = createSteps(s);
    });
    beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
    afterAll(() => void vi.restoreAllMocks());

    const NEW_TERM = term(10, 375);
    const property = () => s.kit.newProperty([s.org, s.otherOrg]);
    const draft = (kind: SentKind, unit: string, t: Term, tenant: Record<string, string> = TENANT_B, org = s.org) => s.kit.newDraft(org, kind, unit, t, tenant);
    /** 昨天到期、還沒退租的生效中案件，承租人是甲。 */
    const expired = async (kind: SentKind, unit: string, org = s.org) => steps.signed(await draft(kind, unit, term(-366, -1), TENANT_A, org));

    describe.each<LeaseKind>(['lease', 'sublease'])('%s：原租約已到期、還沒點交歸還', (kind) => {
      it.each(PAIRS)('%s 還沒歸還，%s 送簽：三處都擋下，說明寫%s還沒歸還', async (heldUnit, newUnit, who) => {
        const units = await property();
        await expired(kind, units[heldUnit]);
        await steps.expectAllRefuse(await draft(kind, units[newUnit], NEW_TERM), NEW_TERM, holdoverMessage(who, NOUN[kind]));
      });

      it('退租中也擋；別的組織持有同一個單位時也擋', async () => {
        const units = await property();
        await steps.startMoveOut(await expired(kind, units.whole));
        await steps.expectAllRefuse(await draft(kind, units.whole, NEW_TERM, TENANT_B, s.otherOrg), NEW_TERM, holdoverMessage('整戶', NOUN[kind]));
      });

      it('提前終止的終止日已過、還沒點交：擋下，不論新租約多久以後才開始', async () => {
        const units = await property();
        const old = await steps.signed(await draft(kind, units.whole, term(-300, 65), TENANT_A));
        await steps.startMoveOut(old, day(-1));
        const later = term(800, 1100);
        await steps.expectAllRefuse(await draft(kind, units.whole, later), later, holdoverMessage('整戶', NOUN[kind]));
      });

      it('分租單位彼此不擋', async () => {
        const units = await property();
        await expired(kind, units.roomA);
        await steps.expectAllAllow(await draft(kind, units.roomB, NEW_TERM), NEW_TERM);
      });

      it('出路一：完成退租點交之後能送簽', async () => {
        const units = await property();
        const old = await expired(kind, units.whole);
        await steps.startMoveOut(old);
        const next = await draft(kind, units.whole, NEW_TERM);
        await steps.expectAllRefuse(next, NEW_TERM, holdoverMessage('整戶', NOUN[kind]));
        // 點交完成日的鏡像由 org.inspection_records 的觸發器寫入（0514 的測試涵蓋），這裡直接寫結果。案件還沒推進也算歸還
        await s.db.owner('UPDATE registry.case_terms SET handed_back_on = $2 WHERE case_id = $1', [old.caseId, day(0)]);
        await steps.expectAllAllow(next, NEW_TERM);
      });

      it('出路二：登錄催告後推進到結算中，能送簽', async () => {
        const units = await property();
        const old = await expired(kind, units.whole);
        await steps.startMoveOut(old);
        await steps.advanceAfterNotice(old);
        await steps.expectAllAllow(await draft(kind, units.whole, NEW_TERM), NEW_TERM);
      });
    });

    describe('終點還沒過：照原本的規則', () => {
      it.each<[string, number]>([
        ['還有 30 天到期', 30],
        ['今天是最後一天', 0],
      ])('%s：接在迄日之後的下一份能先簽，重疊的照舊擋下並寫期間', async (_label, end) => {
        const units = await property();
        await steps.signed(await draft('lease', units.whole, term(-300, end), TENANT_A));
        const overlapping = term(end, end + 300);
        expect(await s.kit.checkMessage(await draft('lease', units.whole, overlapping), overlapping)).toBe(overlapMessage('整戶', '租約', day(end), day(end)));
        const next = term(end + 1, end + 366);
        await steps.expectAllAllow(await draft('lease', units.whole, next), next);
      });

      it('終止日早於起租日，承租人從來沒有住進去：不算沒歸還', async () => {
        const units = await property();
        await steps.startMoveOut(await steps.signed(await draft('lease', units.whole, term(-5, 300), TENANT_A)), day(-6));
        await steps.expectAllAllow(await draft('lease', units.whole, NEW_TERM), NEW_TERM);
      });
    });

    describe.each<LeaseKind>(['lease', 'sublease'])('%s：同一位承租人的續約', (kind) => {
      it('舊約已到期，續約不被自己的舊約擋下；Email 大小寫與空白不同也一樣', async () => {
        const units = await property();
        await expired(kind, units.roomA);
        await steps.expectAllAllow(await draft(kind, units.roomA, NEW_TERM, TENANT_A), NEW_TERM);
        const other = await property();
        await expired(kind, other.whole);
        await steps.expectAllAllow(await draft(kind, other.whole, NEW_TERM, { ...TENANT_A, tenantEmail: ' Tenant-A@Example.com ' }), NEW_TERM);
      });

      it('別的組織填原承租人的 Email，更正前後的都一樣擋下，說明和填別人時相同：試不出原承租人是誰', async () => {
        const email = `before-${newUlid().toLowerCase()}@example.com`;
        const corrected = `after-${newUlid().toLowerCase()}@example.com`;
        const units = await property();
        const old = await steps.signed(await draft(kind, units.whole, term(-366, -1), { tenantName: '丁', tenantEmail: email }));
        await steps.correctEmail(old, corrected);
        for (const tenantEmail of [email, corrected, TENANT_B.tenantEmail]) {
          await steps.expectAllRefuse(await draft(kind, units.whole, NEW_TERM, { tenantName: '丁', tenantEmail }, s.otherOrg), NEW_TERM, holdoverMessage('整戶', NOUN[kind]));
        }
      });

      it.each([
        ['同一位', TENANT_A],
        ['別人', TENANT_B],
      ])('別的組織先簽好之後的案件，承租人是%s：原租約照樣佔著，答案不變', async (_label, tenant) => {
        const units = await property();
        const old = await steps.signed(await draft(kind, units.whole, term(-300, 30), TENANT_A));
        const next = await steps.signed(await draft(kind, units.whole, term(81, 100), tenant, s.otherOrg));
        await steps.shiftBack([old, next], 60);
        const gap = term(5, 20);
        await steps.expectAllRefuse(await draft(kind, units.whole, gap, TENANT_C, s.otherOrg), gap, holdoverMessage('整戶', NOUN[kind]));
        const after = term(41, 400);
        await steps.expectAllRefuse(await draft(kind, units.whole, after, TENANT_C, s.otherOrg), after, holdoverMessage('整戶', NOUN[kind]));
      });

      it('到期後補簽的續約，中間有空檔：空檔擋下別人，續約開始之後由續約決定', async () => {
        const units = await property();
        await steps.signed(await draft(kind, units.whole, term(-366, -10), TENANT_A));
        await steps.signed(await draft(kind, units.whole, term(20, 385), TENANT_A));
        const gap = term(1, 19);
        await steps.expectAllRefuse(await draft(kind, units.whole, gap), gap, holdoverMessage('整戶', NOUN[kind]));
        const during = term(20, 60);
        await steps.expectAllRefuse(await draft(kind, units.whole, during), during, overlapMessage('整戶', NOUN[kind], day(20), day(60)));
        const after = term(386, 700);
        await steps.expectAllAllow(await draft(kind, units.whole, after), after);
      });

      it('有兩位連不起來的有效承租人（舊資料）：認不出是哪一位，沒有同一人的例外', async () => {
        const units = await property();
        const old = await expired(kind, units.whole);
        await steps.addLessee(old);
        expect(await s.db.owner('SELECT party_id FROM registry.case_lessee_parties WHERE case_id = $1', [old.caseId])).toEqual([]);
        await steps.expectAllRefuse(await draft(kind, units.whole, NEW_TERM, TENANT_A), NEW_TERM, holdoverMessage('整戶', NOUN[kind]));
      });

      it('續約生效後，舊約停在生效中也不擋下一位先簽', async () => {
        const units = await property();
        await expired(kind, units.whole);
        await steps.signed(await draft(kind, units.whole, term(0, 60), TENANT_A));
        const next = term(61, 400);
        await steps.expectAllAllow(await draft(kind, units.whole, next), next);
      });

      it('續約也到期而沒歸還：擋下別人；續約完成點交之後，停在生效中的舊約不再擋', async () => {
        const units = await property();
        await steps.signed(await draft(kind, units.whole, term(-366, -31), TENANT_A));
        const renewal = await steps.signed(await draft(kind, units.whole, term(-30, -1), TENANT_A));
        const next = await draft(kind, units.whole, NEW_TERM);
        await steps.expectAllRefuse(next, NEW_TERM, holdoverMessage('整戶', NOUN[kind]));
        await s.db.owner('UPDATE registry.case_terms SET handed_back_on = $2 WHERE case_id = $1', [renewal.caseId, day(0)]);
        await steps.expectAllAllow(next, NEW_TERM);
      });

      it('續約只是簽署中，還沒生效：原租約仍然擋別人', async () => {
        const units = await property();
        await expired(kind, units.whole);
        await s.kit.send(await draft(kind, units.whole, term(0, 60), TENANT_A)).result;
        const next = term(61, 400);
        await steps.expectAllRefuse(await draft(kind, units.whole, next), next, holdoverMessage('整戶', NOUN[kind]));
      });

      it('更正過 Email 仍是同一位：填更正前或更正後的 Email 都不擋；別人照擋', async () => {
        const email = `before-${newUlid().toLowerCase()}@example.com`;
        const corrected = `after-${newUlid().toLowerCase()}@example.com`;
        const units = await property();
        const old = await steps.signed(await draft(kind, units.whole, term(-366, -1), { tenantName: '丁', tenantEmail: email }));
        await steps.correctEmail(old, corrected);
        for (const tenantEmail of [email, corrected]) expect(await s.kit.checkMessage(await draft(kind, units.whole, NEW_TERM, { tenantName: '丁', tenantEmail }), NEW_TERM)).toBeNull();
        await steps.expectAllRefuse(await draft(kind, units.whole, NEW_TERM, TENANT_C), NEW_TERM, holdoverMessage('整戶', NOUN[kind]));
      });
    });

    describe('已簽完的案件與其他規則', () => {
      it('提前簽好的下一份：原租約之後到期沒歸還，下一份簽完、退租、取消退租、結算、結案都不擋', async () => {
        const units = await property();
        const old = await steps.signed(await draft('lease', units.whole, term(-300, 30), TENANT_A));
        const next = await draft('lease', units.whole, term(31, 400));
        await s.kit.send(next).result;
        await steps.shiftBack([old, next], 60);
        const third = term(500, 800);
        expect(await s.kit.checkMessage(await draft('lease', units.whole, third, TENANT_C), third)).toBe(holdoverMessage('整戶', '租約'));
        const setState = (state: string) => s.db.owner('UPDATE registry.case_terms SET state = $2 WHERE case_id = $1', [next.caseId, state]);
        await setState('active');
        await s.db.owner('UPDATE registry.case_terms SET state = $2, terminated_on = $3 WHERE case_id = $1', [next.caseId, 'move_out', day(100)]);
        await s.db.owner('UPDATE registry.case_terms SET state = $2, terminated_on = NULL WHERE case_id = $1', [next.caseId, 'active']);
        for (const state of ['move_out', 'settling', 'closed']) await setState(state);
        expect(await s.db.owner('SELECT state FROM registry.case_terms WHERE case_id = $1', [next.caseId])).toEqual([{ state: 'closed' }]);
      });

      it.each<SentKind>(['management', 'letting_mandate'])('%s 的規則不變：到期後照舊能送簽', async (kind) => {
        const units = await property();
        await expired(kind, units.whole);
        await steps.expectAllAllow(await draft(kind, units.whole, NEW_TERM, TENANT_B, s.otherOrg), NEW_TERM);
      });

      it('租賃與包租、包租對包租的規則不變：到期後照舊能送簽', async () => {
        const [a, b, c] = [await property(), await property(), await property()];
        await expired('lease', a.whole);
        await steps.expectAllAllow(await draft('master_lease', a.whole, NEW_TERM), NEW_TERM);
        await expired('master_lease', b.whole);
        await steps.expectAllAllow(await draft('lease', b.whole, NEW_TERM), NEW_TERM);
        await expired('master_lease', c.whole);
        await steps.expectAllAllow(await draft('master_lease', c.whole, NEW_TERM, TENANT_B, s.otherOrg), NEW_TERM);
      });

      it('擋下的內容不含對方的姓名、組織與案件編號；不列進既有重疊的清單', async () => {
        const units: Units = await property();
        const old = await expired('lease', units.whole, s.otherOrg);
        const next = await draft('lease', units.whole, NEW_TERM);
        const [{ o }] = (await steps.inOrg(next, 'SELECT registry.case_term_overlap($1, $2::date, $3::date) AS o', [next.caseId, NEW_TERM.start, NEW_TERM.end])) as { o: object }[];
        expect(o).toEqual({ case_kind: 'lease', rule: 'same_unit', occupied_by: 'whole_unit', unit_label: null, start: NEW_TERM.start, end: null, holdover: true });
        await s.kit.send(await draft('lease', units.whole, NEW_TERM, TENANT_A, s.otherOrg)).result;
        expect(await s.db.owner('SELECT * FROM registry.existing_term_overlaps() WHERE case_a = $1 OR case_b = $1', [old.caseId])).toEqual([]);
      });
    });
  });
}
