import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { listUnitCaseHistory } from '../../case-history';
import { createCaseFromProperty, dispatch, listCaseMembers } from '../../case-store';
import { expireMandateCase } from '../../case-store/mandate-expiry';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg, type ActiveMandate, type GrantedProperty } from '../../case-store/entry-test-kit';
import { withTx } from '../../pg/database';
import { setupRouteDb, TEST_PARTY_ID, type RouteDb } from '../../pg/route-test-kit';
import { newUlid } from '../../pg/ulid';
import type { OrgTx } from '../../pg/with-tx';
import { runScanTimers } from '../scan-timers';
import { timerRegistry } from './index';
import { mandateExpiryTimer } from './mandate-expiry';
import { createTimerRegistry } from './registry';

// 委託到期的計時器與案件模組的到期入口（MIL-212 資料段二，票面第 21 條）。
// 委託是真正生效的（申請已完成、案件生效中、清單有這個單位）。到期日用 2020-01-01：不論測試在哪一天跑，都已經過期。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const WANG = newUlid();
const COLLEAGUE = newUlid();
const TODAY = '2026-12-31';

beforeEach(async () => {
  await kit.reset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang-timer@example.com', '王先生'), ($2, 'colleague@example.com', '業者同事')`, [WANG, COLLEAGUE]);
  });
});

/** 業者的另一位同事，不是案件成員。用受託人本人的話，換手之後還讀得到自己那一列席位，看不出業者讀不讀得到案件（#1594 盲審）。 */
const inPractice = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: COLLEAGUE }, fn);

/** 接手的屋主組織，切到那件租賃案件（#1594）。 */
const asHandler = <T,>(caseId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgB, partyId: WANG, record: { kind: 'case', id: caseId } }, fn);

async function seed(validUntil: string | null): Promise<{ granted: GrantedProperty; mandate: ActiveMandate; leaseCaseId: string }> {
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
  const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes: ['repair'], validUntil });
  // 租約建立在過去的日期：只有種子的身分能寫資料庫時間 5 分鐘以外的時間（#909，ADR-0115）
  const leaseCaseId = await kit.asSeed(() => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) =>
    createCaseFromProperty(tx, {
      orgId: kit.orgA,
      hostRole: 'practice',
      lessorPartyId: TEST_PARTY_ID,
      property: { id: granted.propertyId, name: '地址', address: '地址', rental_unit_id: granted.unitId },
      caseKind: 'lease',
      // 租約在委託期間內建立。委託過期後就建不了新的代管租賃案件
    }, new Date('2026-06-01T12:00:00+08:00')),
  ));
  return { granted, mandate, leaseCaseId };
}

const stateOf = (caseId: string) => inPractice(async (tx) => (await tx.query<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [caseId])).rows[0].state);
const ownerNotices = () =>
  withTx({ kind: 'org', orgId: kit.orgB, partyId: WANG }, async (tx) => (await tx.query<{ kind: string }>(`SELECT kind FROM org.notifications WHERE kind IN ('mandate.ended', 'mandate.handed_over')`)).rows);

describe('mandate_expiry 計時器：scan', () => {
  it('已註冊在正式的註冊處（名稱全系統唯一）', () => {
    expect(timerRegistry.list().map((t) => t.name)).toContain('mandate_expiry');
  });

  it('期限的最後一天含：當天不掃出，隔天起掃出；冪等鍵日期是期滿日的隔天', async () => {
    const { mandate } = await seed('2026-12-01');
    expect(await inPractice((tx) => mandateExpiryTimer.scan(tx, '2026-12-01'))).toEqual([]);
    expect(await inPractice((tx) => mandateExpiryTimer.scan(tx, '2026-12-02'))).toEqual([{ subjectId: mandate.caseId, event: 'mandate_expired', date: '2026-12-02' }]);
    // 補跑多日是同一把鍵
    expect(await inPractice((tx) => mandateExpiryTimer.scan(tx, '2026-12-20'))).toEqual([{ subjectId: mandate.caseId, event: 'mandate_expired', date: '2026-12-02' }]);
  });

  it('沒有期限的委託、不在生效中的委託管理案件：不掃出', async () => {
    const { mandate } = await seed(null);
    expect(await inPractice((tx) => mandateExpiryTimer.scan(tx, TODAY))).toEqual([]);
    expect(mandate.caseId).toBeTruthy();
  });

  it('只看自己組織：別的組織的計時器掃描看不到業者的案件', async () => {
    await seed('2026-10-01');
    expect(await withTx({ kind: 'org', orgId: kit.orgB, partyId: WANG }, (tx) => mandateExpiryTimer.scan(tx, TODAY))).toEqual([]);
  });
});

describe('到期的轉移：案件轉 expired，同一個交易收尾', () => {
  it('expireMandateCase：案件轉 expired、租賃案件由屋主接手、受託人成員關閉、屋主收到一則通知、代操作被拒', async () => {
    const { mandate, leaseCaseId } = await seed('2026-10-01');
    const result = await inPractice((tx) => expireMandateCase(tx, mandate.caseId, { now: new Date() }));
    expect(result).toMatchObject({ ok: true, state: 'expired' });
    expect(await stateOf(mandate.caseId)).toBe('expired');
    const members = await asHandler(leaseCaseId, (tx) => listCaseMembers(tx, leaseCaseId));
    expect(members.filter((m) => m.relation === 'mandatary').map((m) => m.validUntil !== null)).toEqual([true]);
    expect(members.filter((m) => m.relation === 'lessor').map((m) => m.validUntil !== null)).toEqual([false]);
    expect(await ownerNotices()).toEqual([{ kind: 'mandate.handed_over' }]);
    // 委託已結束：代操作的事實載入器回沒有委託
    const scopes = await inPractice(async (tx) => (await tx.query('SELECT scopes FROM registry.on_behalf_mandate($1)', [leaseCaseId])).rows);
    expect(scopes).toEqual([]);
  });

  it('還沒到期的案件：案件拒絕輸入，狀態不變，沒有收尾', async () => {
    const { mandate, leaseCaseId } = await seed('2999-12-31');
    const result = await inPractice((tx) => expireMandateCase(tx, mandate.caseId, { now: new Date() }));
    expect(result).toMatchObject({ ok: false });
    expect(await stateOf(mandate.caseId)).toBe('active');
    const members = await inPractice((tx) => listCaseMembers(tx, leaseCaseId));
    expect(members.filter((m) => m.relation === 'mandatary').map((m) => m.validUntil !== null)).toEqual([false]);
    expect(await ownerNotices()).toEqual([]);
  });

  it('移交生效（handover_effective）：租賃案件由屋主接手，受託人成員關閉，屋主只收到換手的那一則通知', async () => {
    const { mandate, leaseCaseId } = await seed(null);
    const result = await inPractice((tx) => dispatch(tx, mandate.caseId, { type: 'handover_effective', handoverId: newUlid(), effectiveDate: '2020-01-01' }, { now: new Date() }));
    expect(result).toMatchObject({ ok: true, state: 'terminated' });
    const members = await asHandler(leaseCaseId, (tx) => listCaseMembers(tx, leaseCaseId));
    expect(members.filter((m) => m.relation === 'mandatary').map((m) => m.validUntil !== null)).toEqual([true]);
    expect(await ownerNotices()).toEqual([{ kind: 'mandate.handed_over' }]);
  });
});

describe('scan-timers 端到端', () => {
  it('跑一次：到期的案件轉 expired；再跑一次：冪等鍵已存在，不再執行', async () => {
    const { mandate, leaseCaseId } = await seed('2026-10-01');
    const registry = createTimerRegistry();
    registry.register(mandateExpiryTimer);
    const first = await runScanTimers(registry, { today: TODAY, limit: 100 });
    expect({ fired: first.fired, failed: first.failed }).toEqual({ fired: 1, failed: 0 });
    expect(await stateOf(mandate.caseId)).toBe('expired');
    expect(await ownerNotices()).toHaveLength(1);

    const second = await runScanTimers(registry, { today: TODAY, limit: 100 });
    expect({ fired: second.fired, failed: second.failed }).toEqual({ fired: 0, failed: 0 });
    expect(await ownerNotices()).toHaveLength(1);
    expect((await asHandler(leaseCaseId, (tx) => listCaseMembers(tx, leaseCaseId))).filter((m) => m.relation === 'mandatary')).toHaveLength(1);
    expect(await inPractice((tx) => listCaseMembers(tx, leaseCaseId))).toEqual([]);
  });

  it('到期的結束原因寫進租賃單位的履歷（#1039）：到期，期間的最後一天是委託期間的最後一天', async () => {
    const { granted } = await seed('2026-10-01');
    const registry = createTimerRegistry();
    registry.register(mandateExpiryTimer);
    await runScanTimers(registry, { today: TODAY, limit: 100 });
    const history = await withTx({ kind: 'org', orgId: kit.orgB, partyId: WANG }, (tx) => listUnitCaseHistory(tx, granted.unitId));
    expect(history).toEqual([expect.objectContaining({ caseKind: 'management', periodEnd: '2026-10-01', endReason: 'expiry', endReasonText: null })]);
  });
});
