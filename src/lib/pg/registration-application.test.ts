import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PLATFORM_ORG_ID } from '../auth/config';
import { createContract } from '../contracts';
import { decideConflictFlow, decideOwnershipFlow, type OperatorRuns } from '../ownership';
import { advanceOwnership } from '../ownership/test-kit';
import { getProperty, parseAnchorKey, parsePropertyCreateInput, registerProperty, removeProperty, setPropertyAnchorKey, withdrawRegistration } from '../properties';
import type { ContractFields } from '../types';
import { withTx } from './database';
import { setupRouteDb, TEST_PARTY_ID, type RouteDb } from './route-test-kit';
import { newUlid } from './ulid';
import type { OrgTx } from './with-tx';

// MIL-221 資料段第一部分：登錄是申請，核對通過物件才成立（ADR-0031，migration 0070_ownership）。
// 連線是 PGlite 的 app_rw，RLS 生效。看 registry 的列時才換成 app_owner。
//
// 分三組：
//   1. 物件何時成立：佔位者擋不住真正的屋主、兩份申請同時通過、兩種成立的決定、節點已核對就是物件已成立。
//   2. 收回申請與刪除：收回之後建號能被別人成立、已成立的物件刪不掉。
//   3. 不洩漏：登錄、修改建號、上傳謄本、收回的回應，在別人沒有登錄、有申請、有已成立的物件、
//      個案停住四種情況下逐位元相同。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());

const OPERATOR_USER_ID = '00000000000000000000000A01';
const OPERATOR_PARTY_ID = '00000000000000000000000A02';

async function ensureOperator(): Promise<void> {
  await kit.asOwner(async (db) => {
    await db.query(
      `INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'test-operator@example.com', '測試營運者') ON CONFLICT DO NOTHING`,
      [OPERATOR_PARTY_ID],
    );
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [OPERATOR_USER_ID, OPERATOR_PARTY_ID]);
    await db.query(
      `INSERT INTO control.org_memberships (id, org_id, user_id, role)
       SELECT $1, $2, $3, 'admin' WHERE NOT EXISTS (SELECT 1 FROM control.org_memberships WHERE org_id = $2 AND user_id = $3)`,
      [newUlid(), PLATFORM_ORG_ID, OPERATOR_USER_ID],
    );
  });
}

const operatorIn = <T>(orgId: string, ticketId: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> =>
  withTx({ kind: 'operator', operatorId: OPERATOR_USER_ID, orgId, ticketId }, (tx) => fn(tx as OrgTx));
const runs: OperatorRuns = {
  platform: (ticketId, fn) => operatorIn(PLATFORM_ORG_ID, ticketId, fn),
  inOrg: (orgId, ticketId, fn) => operatorIn(orgId, ticketId, fn),
};

const inOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> => withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, fn);

const KEY = { city: 'A', town: '02', section: '0021', buildingNo: '1234', subNo: '' };
const KEY_2 = { ...KEY, buildingNo: '2222' };

/** 登錄一份申請。回傳物件 ID 與結果種類。 */
async function register(orgId: string, key = KEY, name = '物件'): Promise<{ id: string; kind: 'created' | 'existing' }> {
  const parsed = parsePropertyCreateInput({ name, address: '台北市大安區某路 1 號', equipment: [], anchor: { key } });
  if (!parsed.ok) throw new Error(parsed.error);
  return inOrg(orgId, (tx) => registerProperty(tx, parsed.value));
}

/** 同意告知、送出謄本，等營運者核對。 */
const submit = (orgId: string, propertyId: string) => advanceOwnership(kit, propertyId, 'pending_verification', { orgId });

interface Inspect {
  unitId: string;
  anchorId: string;
  established: boolean;
  nodes: Array<{ id: string; status: string }>;
}

async function inspect(orgId: string, propertyId: string): Promise<Inspect | null> {
  return inOrg(orgId, async (tx) => {
    const { rows: props } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId]);
    if (!props[0]) return null;
    const { rows } = await tx.query<{ anchor_id: string; established: boolean }>('SELECT anchor_id, established FROM registry.get_anchors_for_units($1::text[])', [
      [props[0].rental_unit_id],
    ]);
    const { rows: nodes } = await tx.query<{ id: string; status: string }>('SELECT id, status FROM org.ownership_nodes WHERE anchor_id = $1 ORDER BY created_at, id', [
      rows[0].anchor_id,
    ]);
    return { unitId: props[0].rental_unit_id, anchorId: rows[0].anchor_id, established: rows[0].established, nodes };
  });
}

const owner = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  kit.asOwner(async (db) => (await db.query<T>(sql, params)).rows);

/** 這個物件目前待核對的審核項目。 */
async function openItem(orgId: string, propertyId: string): Promise<string> {
  const info = (await inspect(orgId, propertyId))!;
  const node = info.nodes.find((n) => n.status === 'pending_verification');
  if (!node) throw new Error('沒有待核對的節點');
  const rows = await owner<{ id: string }>(`SELECT id FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open' AND subject_id = $1`, [node.id]);
  return rows[0].id;
}

const MATCH = { keyMatch: true, holderMatch: true, holderMasked: '王○明', reason: '謄本相符' };

async function judge(orgId: string, propertyId: string, form: Record<string, unknown> = MATCH) {
  await ensureOperator();
  return decideOwnershipFlow(runs, await openItem(orgId, propertyId), form);
}

/** 登錄、送件、營運者判定通過。 */
async function verified(orgId: string, key = KEY): Promise<string> {
  const { id } = await register(orgId, key);
  await submit(orgId, id);
  expect(await judge(orgId, id)).toEqual({ status: 'recorded', outcome: 'verified' });
  return id;
}

/** 已成立的錨點（鍵不為空而且有成立時間）。 */
const establishedAnchors = (key = KEY) =>
  owner<{ id: string; status: string }>(
    `SELECT id, status FROM registry.anchors WHERE established_at IS NOT NULL AND building_no = $1 ORDER BY created_at`,
    [key.buildingNo.padStart(5, '0')],
  );

/**
 * 節點已核對就是物件已成立：每個沒被合併、沒停用的錨點，有成立時間，若且唯若它（或併入它的錨點）有已驗證的鍵。
 * 後來的成立之後，先前的一方節點已失效，但後來的一方的已驗證的鍵掛在併入的錨點上，所以仍然成立。
 */
async function expectEstablishedMatchesVerified() {
  const rows = await owner<{ id: string; est: boolean; ver: boolean }>(
    `SELECT a.id, a.established_at IS NOT NULL AS est,
            EXISTS (SELECT 1 FROM registry.verified_ownership_keys v JOIN registry.anchors va ON va.id = v.anchor_id
                     WHERE v.anchor_id = a.id OR va.merged_into_id = a.id) AS ver
       FROM registry.anchors a WHERE a.status NOT IN ('merged', 'retired')`,
  );
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) expect({ id: r.id, established: r.est }).toEqual({ id: r.id, established: r.ver });
}

describe('登錄是申請：不佔建號', () => {
  it('兩個組織登錄同一個建號：兩份申請各自持有建號，都未成立，沒有審核項目', async () => {
    const a = await register(kit.orgA);
    const b = await register(kit.orgB);
    expect([a.kind, b.kind]).toEqual(['created', 'created']);
    const rows = await owner<{ status: string; building_no: string; established_at: Date | null }>(
      'SELECT status, building_no, established_at FROM registry.anchors ORDER BY created_at',
    );
    expect(rows).toEqual([
      { status: 'keyed', building_no: '01234', established_at: null },
      { status: 'keyed', building_no: '01234', established_at: null },
    ]);
    expect(await owner('SELECT id FROM registry.review_items')).toEqual([]);
    expect((await inspect(kit.orgA, a.id))!.established).toBe(false);
    expect((await inspect(kit.orgB, b.id))!.established).toBe(false);
  });

  it('同一個組織登錄同一個鍵第二次：回原本那一筆', async () => {
    const first = await register(kit.orgA);
    const second = await register(kit.orgA);
    expect(second).toEqual({ id: first.id, kind: 'existing' });
    expect(await owner('SELECT id FROM registry.anchors')).toHaveLength(1);
  });
});

describe('物件何時成立', () => {
  it('佔位者擋不住真正的屋主：陳先生只填建號，王先生登錄同一個建號並交謄本，核對通過後物件成立在王先生名下', async () => {
    const chen = await register(kit.orgA, KEY, '陳先生的申請');
    const wang = await register(kit.orgB, KEY, '王先生的物件');
    await submit(kit.orgB, wang.id);
    expect(await judge(kit.orgB, wang.id)).toEqual({ status: 'recorded', outcome: 'verified' });

    expect((await inspect(kit.orgB, wang.id))!.established).toBe(true);
    expect((await inspect(kit.orgA, chen.id))!.established).toBe(false);
    const established = await establishedAnchors();
    expect(established).toEqual([{ id: (await inspect(kit.orgB, wang.id))!.anchorId, status: 'keyed' }]);
    // 陳先生的申請沒有節點、沒有項目，建號仍在自己的欄位
    expect((await inspect(kit.orgA, chen.id))!.nodes).toEqual([]);
    expect(await owner(`SELECT building_no FROM registry.anchors WHERE id = $1`, [(await inspect(kit.orgA, chen.id))!.anchorId])).toEqual([{ building_no: '01234' }]);
    await expectEstablishedMatchesVerified();
  });

  it('核對通過前不成立；通過的瞬間成立；不通過不成立', async () => {
    const ok = await register(kit.orgA, KEY);
    const bad = await register(kit.orgB, KEY_2);
    await submit(kit.orgA, ok.id);
    await submit(kit.orgB, bad.id);
    expect((await inspect(kit.orgA, ok.id))!.established).toBe(false);
    await judge(kit.orgA, ok.id);
    expect((await inspect(kit.orgA, ok.id))!.established).toBe(true);
    expect(await judge(kit.orgB, bad.id, { ...MATCH, keyMatch: false })).toEqual({ status: 'recorded', outcome: 'failed' });
    expect((await inspect(kit.orgB, bad.id))!.established).toBe(false);
    await expectEstablishedMatchesVerified();
  });

  it('兩份申請同時通過：後到的判定看到先到的已驗證列，走個案（held），只有一個已成立的物件，沒有唯一索引的錯誤', async () => {
    const a = await register(kit.orgA);
    const b = await register(kit.orgB);
    await submit(kit.orgA, a.id);
    await submit(kit.orgB, b.id);
    const itemA = await openItem(kit.orgA, a.id);
    const itemB = await openItem(kit.orgB, b.id);
    await ensureOperator();
    // 兩份申請的偵測都在對方通過之前做，都回 clear（模擬兩個營運者同時開始判定）
    const pre = (itemId: string) =>
      runs.platform('desk:pre', (tx) =>
        tx.query<{ r: string }>('SELECT registry.precheck_ownership_conflict($1, true, true, $2, $3, $4) AS r', [itemId, '王○明', '相符', newUlid()]),
      );
    expect((await pre(itemA)).rows[0].r).toBe('clear');
    // 甲先通過
    const first = await operatorIn(kit.orgA, 'desk:a', (tx) =>
      tx.query('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4)', [itemA, '王○明', '相符', newUlid()]),
    );
    expect(first.rows[0]).toMatchObject({ outcome: 'verified' });
    // 乙的偵測在甲通過之前就回 clear 的情況：直接判定也不會寫第二個已成立的錨點
    const second = await operatorIn(kit.orgB, 'desk:b', (tx) =>
      tx.query('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4)', [itemB, '王○明', '相符', newUlid()]),
    );
    expect(second.rows[0]).toMatchObject({ outcome: 'held', property_id: null, status: 'pending_verification' });
    expect(await establishedAnchors()).toHaveLength(1);
    expect((await inspect(kit.orgB, b.id))!.established).toBe(false);
    expect((await inspect(kit.orgB, b.id))!.nodes.map((n) => n.status)).toEqual(['pending_verification']);
    expect(await owner(`SELECT status FROM registry.ownership_conflicts`)).toEqual([{ status: 'open' }]);
    await expectEstablishedMatchesVerified();
  });

  it('已有已成立的物件：後來的一方通過核對時停在核對中（held），申請維持未成立', async () => {
    await verified(kit.orgA);
    const b = await register(kit.orgB);
    await submit(kit.orgB, b.id);
    expect(await judge(kit.orgB, b.id)).toEqual({ status: 'held' });
    expect((await inspect(kit.orgB, b.id))!.established).toBe(false);
    expect(await establishedAnchors()).toHaveLength(1);
  });

  describe('後來的一方與先前已成立的物件並存或後來的成立', () => {
    async function held() {
      const aId = await verified(kit.orgA);
      const b = await register(kit.orgB);
      await submit(kit.orgB, b.id);
      expect(await judge(kit.orgB, b.id)).toEqual({ status: 'held' });
      const itemId = await openItem(kit.orgB, b.id);
      return { aId, bId: b.id, itemId };
    }
    const decide = (itemId: string, decision: string) => decideConflictFlow(runs, itemId, { decision, reason: '已聯絡雙方', basis: decision === 'later_rejected' ? 'key_mismatch' : null }, { confirmOwnershipChange: decision === 'later_prevails' });

    it('後來的成立：後來的申請併入先前已成立的物件，先前的節點失效，不換建號，之後這個建號只有一個已成立的物件', async () => {
      const { aId, bId, itemId } = await held();
      const aBefore = (await inspect(kit.orgA, aId))!;
      expect(await decide(itemId, 'later_prevails')).toMatchObject({ status: 'decided', decision: 'later_prevails' });

      const a = (await inspect(kit.orgA, aId))!;
      const b = (await inspect(kit.orgB, bId))!;
      expect(a.nodes.map((n) => n.status)).toEqual(['lapsed']);
      expect(b.nodes.map((n) => n.status)).toEqual(['verified']);
      // 建號沒有換：已成立的錨點仍是先前的那一個，後來的錨點併入它
      expect(await establishedAnchors()).toEqual([{ id: aBefore.anchorId, status: 'keyed' }]);
      expect(await owner(`SELECT status, merged_into_id, established_at IS NOT NULL AS est FROM registry.anchors WHERE id = $1`, [b.anchorId])).toEqual([
        { status: 'merged', merged_into_id: aBefore.anchorId, est: false },
      ]);
      expect(b.established).toBe(true);
      await expectEstablishedMatchesVerified();
    });

    it('兩方並存：後來的申請併入先前的物件，後來的一方經存續的錨點成為已成立，只有一個已成立的錨點', async () => {
      const { aId, bId, itemId } = await held();
      expect(await decide(itemId, 'coexist')).toMatchObject({ status: 'decided', decision: 'coexist' });
      expect((await inspect(kit.orgB, bId))!.established).toBe(true);
      expect((await inspect(kit.orgA, aId))!.established).toBe(true);
      expect(await establishedAnchors()).toHaveLength(1);
      await expectEstablishedMatchesVerified();
    });

    it('後來的不成立：後來的申請維持未成立，建號留在自己的欄位', async () => {
      const { bId, itemId } = await held();
      expect(await decide(itemId, 'later_rejected')).toMatchObject({ status: 'decided', decision: 'later_rejected' });
      const b = (await inspect(kit.orgB, bId))!;
      expect(b.established).toBe(false);
      expect(b.nodes.map((n) => n.status)).toEqual(['failed']);
      expect(await owner(`SELECT building_no FROM registry.anchors WHERE id = $1`, [b.anchorId])).toEqual([{ building_no: '01234' }]);
      await expectEstablishedMatchesVerified();
    });
  });
});

describe('誰能讓物件成立：資料庫的守門觸發器', () => {
  async function anyAnchor(): Promise<string> {
    const { id } = await register(kit.orgA);
    return (await inspect(kit.orgA, id))!.anchorId;
  }
  const asOwnerWithOperator = async <T>(operatorId: string | null, fn: (db: import('@electric-sql/pglite').PGliteInterface) => Promise<T>): Promise<T> =>
    kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.operator_id', $1, false)`, [operatorId ?? '']);
      try {
        return await fn(db);
      } finally {
        await db.query(`SELECT set_config('app.operator_id', '', false)`);
      }
    });

  it('app_rw 不能直接改錨點', async () => {
    const anchorId = await anyAnchor();
    await expect(inOrg(kit.orgA, (tx) => tx.query('UPDATE registry.anchors SET established_at = now() WHERE id = $1', [anchorId]))).rejects.toThrow(/permission denied/);
  });

  it('沒有平台營運者的脈絡，連 app_owner 也不能設成立時間', async () => {
    const anchorId = await anyAnchor();
    await expect(asOwnerWithOperator(null, (db) => db.query('UPDATE registry.anchors SET established_at = now() WHERE id = $1', [anchorId]))).rejects.toThrow(
      /只有平台營運者/,
    );
    await expect(asOwnerWithOperator(newUlid(), (db) => db.query('UPDATE registry.anchors SET established_at = now() WHERE id = $1', [anchorId]))).rejects.toThrow(
      /只有平台營運者/,
    );
  });

  it('平台營運者的脈絡可以設；設了之後不能清空、不能修改、新增的列不能帶成立時間；已成立的鍵只有營運者能改', async () => {
    const anchorId = await anyAnchor();
    await ensureOperator();
    await asOwnerWithOperator(OPERATOR_USER_ID, (db) => db.query('UPDATE registry.anchors SET established_at = now() WHERE id = $1', [anchorId]));
    await expect(asOwnerWithOperator(OPERATOR_USER_ID, (db) => db.query('UPDATE registry.anchors SET established_at = NULL WHERE id = $1', [anchorId]))).rejects.toThrow(
      /不得修改成立時間/,
    );
    await expect(
      asOwnerWithOperator(OPERATOR_USER_ID, (db) => db.query(`UPDATE registry.anchors SET established_at = now() + interval '1 day' WHERE id = $1`, [anchorId])),
    ).rejects.toThrow(/不得修改成立時間/);
    await expect(asOwnerWithOperator(null, (db) => db.query(`UPDATE registry.anchors SET building_no = '00001' WHERE id = $1`, [anchorId]))).rejects.toThrow(/只有平台營運者/);
    await expect(
      asOwnerWithOperator(null, (db) => db.query(`INSERT INTO registry.anchors (id, status, established_at) VALUES ($1, 'pending_verification', now())`, [newUlid()])),
    ).rejects.toThrow(/新增的物件不得有成立時間/);
  });

  it('已成立的錨點必須有鍵（CHECK）', async () => {
    const anchorId = await anyAnchor();
    await ensureOperator();
    // 先把鍵清掉：申請可以沒有鍵。再設成立時間會被 CHECK 擋下
    await kit.asOwner((db) => db.query(`UPDATE registry.anchors SET city_code = NULL, town_code = NULL, section_code = NULL, building_no = NULL, sub_no = NULL, status = 'pending_verification' WHERE id = $1`, [anchorId]));
    await expect(asOwnerWithOperator(OPERATOR_USER_ID, (db) => db.query('UPDATE registry.anchors SET established_at = now() WHERE id = $1', [anchorId]))).rejects.toThrow(
      /anchors_established_has_key/,
    );
  });

  it('唯一索引只套用已成立的物件：兩個已成立的錨點不能有相同的建號', async () => {
    const a = await register(kit.orgA);
    const b = await register(kit.orgB);
    await ensureOperator();
    const anchorA = (await inspect(kit.orgA, a.id))!.anchorId;
    const anchorB = (await inspect(kit.orgB, b.id))!.anchorId;
    await asOwnerWithOperator(OPERATOR_USER_ID, (db) => db.query('UPDATE registry.anchors SET established_at = now() WHERE id = $1', [anchorA]));
    await expect(asOwnerWithOperator(OPERATOR_USER_ID, (db) => db.query('UPDATE registry.anchors SET established_at = now() WHERE id = $1', [anchorB]))).rejects.toThrow(
      /anchors_key_unique|duplicate key/,
    );
  });
});

describe('已成立的物件不得刪除，只能封存', () => {
  it('資料庫：DELETE 失敗', async () => {
    const id = await verified(kit.orgA);
    await expect(inOrg(kit.orgA, (tx) => tx.query('DELETE FROM org.properties WHERE id = $1', [id]))).rejects.toThrow(/已成立的物件不得刪除/);
    expect(await inspect(kit.orgA, id)).not.toBeNull();
  });

  it('併入已成立物件的申請也不能刪（後來的一方經存續的錨點成立）', async () => {
    await verified(kit.orgA);
    const b = await register(kit.orgB);
    await submit(kit.orgB, b.id);
    await judge(kit.orgB, b.id);
    await decideConflictFlow(runs, await openItem(kit.orgB, b.id), { decision: 'coexist', reason: '共有', basis: null });
    await expect(inOrg(kit.orgB, (tx) => tx.query('DELETE FROM org.properties WHERE id = $1', [b.id]))).rejects.toThrow(/已成立的物件不得刪除/);
  });

  it('repository：removeProperty 對已成立的物件封存，不送出刪除；重複封存不再寫事件', async () => {
    const id = await verified(kit.orgA);
    expect(await inOrg(kit.orgA, (tx) => removeProperty(tx, id))).toBe('archived');
    const events = async () => (await inOrg(kit.orgA, async (tx) => (await tx.query<{ action: string }>('SELECT action FROM audit.events ORDER BY seq')).rows)).map((e) => e.action);
    const after = await events();
    expect(after.filter((a) => a === 'property.archive')).toHaveLength(1);
    expect(await inOrg(kit.orgA, (tx) => removeProperty(tx, id))).toBe('archived');
    expect(await events()).toEqual(after);
    const property = await inOrg(kit.orgA, (tx) => getProperty(tx, id));
    expect(property?.archived_at).not.toBeNull();
  });
});

describe('收回申請', () => {
  it('收回之後：物件列、節點、項目、錨點與單位都處理完，稽核事件寫在自己的鏈', async () => {
    const reg = await register(kit.orgA);
    await submit(kit.orgA, reg.id);
    const before = (await inspect(kit.orgA, reg.id))!;
    const itemId = await openItem(kit.orgA, reg.id);

    expect(await inOrg(kit.orgA, (tx) => withdrawRegistration(tx, reg.id))).toBe('withdrawn');

    expect(await inspect(kit.orgA, reg.id)).toBeNull();
    expect(await owner(`SELECT status, resolution FROM registry.review_items WHERE id = $1`, [itemId])).toEqual([{ status: 'resolved', resolution: 'withdrawn' }]);
    expect(await owner(`SELECT status FROM registry.anchors WHERE id = $1`, [before.anchorId])).toEqual([{ status: 'retired' }]);
    expect(await owner(`SELECT status FROM registry.rental_units WHERE id = $1`, [before.unitId])).toEqual([{ status: 'retired' }]);
    const nodes = await inOrg(kit.orgA, async (tx) => (await tx.query<{ status: string }>('SELECT status FROM org.ownership_nodes')).rows);
    expect(nodes).toEqual([{ status: 'lapsed' }]);
    const events = await inOrg(kit.orgA, async (tx) => (await tx.query<{ action: string; object_id: string; payload: unknown }>('SELECT action, object_id, payload FROM audit.events ORDER BY seq')).rows);
    expect(events.filter((e) => e.action === 'property.registration_withdraw')).toEqual([
      { action: 'property.registration_withdraw', object_id: reg.id, payload: { rental_unit_id: before.unitId } },
    ]);
    // 已失效的申請，建號不再有人持有已驗證的鍵
    expect(await owner('SELECT node_id FROM registry.verified_ownership_keys')).toEqual([]);
  });

  it('收回之後建號能被別人成立：沒有個案、不 held', async () => {
    const chen = await register(kit.orgA, KEY, '陳先生的申請');
    await submit(kit.orgA, chen.id);
    expect(await inOrg(kit.orgA, (tx) => withdrawRegistration(tx, chen.id))).toBe('withdrawn');

    const wang = await verified(kit.orgB);
    expect((await inspect(kit.orgB, wang))!.established).toBe(true);
    expect(await owner('SELECT id FROM registry.ownership_conflicts')).toEqual([]);
    expect(await establishedAnchors()).toHaveLength(1);
    // 收回的申請自己再登錄同一個鍵，得到新的申請（原本那筆已不存在）
    const again = await register(kit.orgA, KEY, '陳先生再登錄');
    expect(again.kind).toBe('created');
    expect((await inspect(kit.orgA, again.id))!.established).toBe(false);
  });

  it('申請是開啟中個案的後來一方：個案以 later_withdrawn 結案，平台鏈寫一筆事件，先前的一方什麼都看不到', async () => {
    const aId = await verified(kit.orgA);
    const aSnapshot = async () => ({
      node: (await inspect(kit.orgA, aId))!.nodes,
      events: await inOrg(kit.orgA, async (tx) => (await tx.query('SELECT action, payload FROM audit.events ORDER BY seq')).rows),
      notices: await inOrg(kit.orgA, async (tx) => (await tx.query('SELECT kind FROM org.notifications')).rows),
    });
    const b = await register(kit.orgB);
    await submit(kit.orgB, b.id);
    expect(await judge(kit.orgB, b.id)).toEqual({ status: 'held' });
    const itemId = await openItem(kit.orgB, b.id);
    const before = await aSnapshot();

    expect(await inOrg(kit.orgB, (tx) => withdrawRegistration(tx, b.id))).toBe('withdrawn');

    expect(await owner(`SELECT status, decision, decided_by FROM registry.ownership_conflicts`)).toEqual([
      { status: 'decided', decision: 'later_withdrawn', decided_by: TEST_PARTY_ID },
    ]);
    expect(await owner(`SELECT status, resolution FROM registry.review_items WHERE id = $1`, [itemId])).toEqual([{ status: 'resolved', resolution: 'withdrawn' }]);
    expect(await aSnapshot()).toEqual(before);
    const platform = await runs.platform('desk:test', async (tx) =>
      (await tx.query<{ action: string; payload: unknown }>(`SELECT action, payload FROM audit.events WHERE action = 'ownership.conflict.withdraw'`)).rows,
    );
    expect(platform).toEqual([{ action: 'ownership.conflict.withdraw', payload: { later_org_id: kit.orgB } }]);
    await expectEstablishedMatchesVerified();
  });

  it('已成立的物件不能收回：回 established，什麼都沒改，不留稽核事件', async () => {
    const id = await verified(kit.orgA);
    const events = async () => inOrg(kit.orgA, async (tx) => (await tx.query('SELECT action FROM audit.events ORDER BY seq')).rows);
    const before = await events();
    expect(await inOrg(kit.orgA, (tx) => withdrawRegistration(tx, id))).toBe('established');
    expect(await events()).toEqual(before);
    expect((await inspect(kit.orgA, id))!.established).toBe(true);
  });

  it('併入已成立物件的申請不能收回', async () => {
    await verified(kit.orgA);
    const b = await register(kit.orgB);
    await submit(kit.orgB, b.id);
    await judge(kit.orgB, b.id);
    await decideConflictFlow(runs, await openItem(kit.orgB, b.id), { decision: 'later_prevails', reason: '後來的成立', basis: null }, { confirmOwnershipChange: true });
    expect(await inOrg(kit.orgB, (tx) => withdrawRegistration(tx, b.id))).toBe('established');
  });

  it('別組織的物件與不存在的物件：回應相同（not_found），不刪任何列，不留事件', async () => {
    const a = await register(kit.orgA);
    const outcome = (id: string) => inOrg(kit.orgB, (tx) => withdrawRegistration(tx, id));
    const results = [await outcome(a.id), await outcome(newUlid()), await outcome('not-a-ulid')];
    expect(results).toEqual(['not_found', 'not_found', 'not_found']);
    expect(await inspect(kit.orgA, a.id)).not.toBeNull();
    expect(await inOrg(kit.orgB, async (tx) => (await tx.query('SELECT action FROM audit.events')).rows)).toEqual([]);
  });

  it('申請已被合約引用：回 in_use，什麼都沒改', async () => {
    const a = await register(kit.orgA);
    await inOrg(kit.orgA, (tx) => createContract(tx, { property_id: a.id, fields: { endDate: '2999-12-31' } as unknown as ContractFields, contract_type: 'lease' }));
    expect(await inOrg(kit.orgA, (tx) => withdrawRegistration(tx, a.id))).toBe('in_use');
    expect(await inspect(kit.orgA, a.id)).not.toBeNull();
  });

  it('申請已被委託管理申請引用（mandate_request_units）：回 in_use；已收回的委託管理申請不算引用', async () => {
    const a = await register(kit.orgA);
    const info = (await inspect(kit.orgA, a.id))!;
    const reqId = newUlid();
    await kit.asOwner(async (db) => {
      // 申請本體需要執業主體與建立者。這個測試只用得到狀態與引用的單位
      await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '業者有限公司', 'company', $2)`, [
        newUlid(),
        kit.orgB,
      ]);
      await db.query(
        `INSERT INTO registry.mandate_requests (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at, owner_org_id, claimed_at, submitted_at)
         SELECT $1, 'management', $2, e.id, $3, repeat('a', 64), 'pending_practice', now(), now() + interval '7 days', $4, now(), now()
           FROM registry.practice_entities e WHERE e.org_id = $2`,
        [reqId, kit.orgB, TEST_PARTY_ID, kit.orgA],
      );
      await db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [reqId, info.unitId]);
    });
    expect(await inOrg(kit.orgA, (tx) => withdrawRegistration(tx, a.id))).toBe('in_use');
    await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET status = 'withdrawn', withdrawn_at = now() WHERE id = $1`, [reqId]));
    expect(await inOrg(kit.orgA, (tx) => withdrawRegistration(tx, a.id))).toBe('withdrawn');
  });

  it('removeProperty 對登錄申請走收回：節點失效、錨點停用，回 deleted', async () => {
    const reg = await register(kit.orgA);
    await submit(kit.orgA, reg.id);
    const before = (await inspect(kit.orgA, reg.id))!;
    expect(await inOrg(kit.orgA, (tx) => removeProperty(tx, reg.id))).toBe('deleted');
    expect(await owner(`SELECT status FROM registry.anchors WHERE id = $1`, [before.anchorId])).toEqual([{ status: 'retired' }]);
    expect(await inOrg(kit.orgA, async (tx) => (await tx.query<{ status: string }>('SELECT status FROM org.ownership_nodes')).rows)).toEqual([{ status: 'lapsed' }]);
  });

  it('只有營運者脈絡不能收回', async () => {
    const reg = await register(kit.orgA);
    await ensureOperator();
    await expect(operatorIn(kit.orgA, 'desk:test', (tx) => withdrawRegistration(tx, reg.id))).rejects.toThrow(/必須由組織成員呼叫/);
  });
});

describe('不洩漏：回應不因別人的申請或物件而不同（ADR-0028 決議 1）', () => {
  // 顯示編碼由單位 ID 的後 6 碼組成，每次不同，所以和 ID 一起略過
  const strip = (value: unknown) =>
    JSON.stringify(value)
      .replace(/[0-9A-HJKMNP-TV-Z]{26}/g, '<id>')
      .replace(/"display_code":"[^"]*"/g, '"display_code":"<code>"');

  /** 乙組織做一連串動作，記下它自己能看到的一切。 */
  async function runAsB(): Promise<string> {
    const seen: Record<string, unknown> = {};
    const first = await register(kit.orgB, KEY, '乙的物件');
    seen.register = first.kind;
    seen.registerAgain = (await register(kit.orgB, KEY, '乙的物件')).kind;
    const parsedKey = (key: typeof KEY) => {
      const p = parseAnchorKey(key);
      if (!p.ok) throw new Error('key');
      return p.value;
    };
    const changed = await inOrg(kit.orgB, (tx) => setPropertyAnchorKey(tx, first.id, parsedKey(KEY_2)));
    seen.changeKey = changed;
    const back = await inOrg(kit.orgB, (tx) => setPropertyAnchorKey(tx, first.id, parsedKey(KEY)));
    seen.changeKeyBack = back;
    seen.changeKeyToSame = await inOrg(kit.orgB, (tx) => setPropertyAnchorKey(tx, first.id, parsedKey(KEY)));
    await submit(kit.orgB, first.id);
    seen.afterSubmit = await inOrg(kit.orgB, async (tx) => {
      const property = await getProperty(tx, first.id);
      return { verification_status: property!.verification_status, anchor: property!.anchor, unit: property!.unit };
    });
    seen.changeKeyWhilePending = await inOrg(kit.orgB, (tx) => setPropertyAnchorKey(tx, first.id, parsedKey(KEY_2))).then(
      () => 'ok',
      (e: Error) => e.constructor.name + ':' + e.message,
    );
    seen.nodes = await inOrg(kit.orgB, async (tx) => (await tx.query('SELECT status, key_match, holder_match FROM org.ownership_nodes')).rows);
    seen.submissions = await inOrg(kit.orgB, async (tx) => (await tx.query('SELECT seq, city_code, building_no, sub_no FROM org.ownership_submissions')).rows);
    seen.notifications = await inOrg(kit.orgB, async (tx) => (await tx.query('SELECT kind, title, body FROM org.notifications')).rows);
    seen.withdraw = await inOrg(kit.orgB, (tx) => withdrawRegistration(tx, first.id));
    seen.properties = await inOrg(kit.orgB, async (tx) => (await tx.query('SELECT id FROM org.properties')).rows);
    seen.audit = await inOrg(kit.orgB, async (tx) => (await tx.query('SELECT action, payload FROM audit.events ORDER BY seq')).rows);
    return strip(seen);
  }

  async function worldNothing() {
    await kit.reset();
  }
  async function worldApplication() {
    await kit.reset();
    await register(kit.orgA, KEY);
    await register(kit.orgA, KEY_2);
  }
  async function worldEstablished() {
    await kit.reset();
    await verified(kit.orgA, KEY);
    await verified(kit.orgA, KEY_2);
  }

  it('別人沒有登錄、有申請、有已成立的物件：乙的登錄、修改建號、上傳謄本、收回與稽核事件逐位元相同', async () => {
    await worldNothing();
    const none = await runAsB();
    await worldApplication();
    const application = await runAsB();
    await worldEstablished();
    const established = await runAsB();
    expect(application).toBe(none);
    expect(established).toBe(none);
    // 內容確實有東西，不是三個空字串相等
    expect(none).toContain('"withdraw":"withdrawn"');
    expect(none).toContain('property.registration_withdraw');
  });

  it('乙的申請被個案停住（營運者判定時 held）：乙看到的一切與營運者還沒判定時逐位元相同，收回後也相同', async () => {
    await worldNothing();
    const none = await runAsB();

    await worldEstablished();
    // 同一串動作，但在送件之後讓營運者判定（個案停住），乙看到的不得不同
    const seen: Record<string, unknown> = {};
    const first = await register(kit.orgB, KEY, '乙的物件');
    seen.register = first.kind;
    seen.registerAgain = (await register(kit.orgB, KEY, '乙的物件')).kind;
    await submit(kit.orgB, first.id);
    const snapshot = async () => ({
      property: await inOrg(kit.orgB, async (tx) => {
        const p = await getProperty(tx, first.id);
        return { verification_status: p!.verification_status, anchor: p!.anchor, unit: p!.unit };
      }),
      nodes: await inOrg(kit.orgB, async (tx) => (await tx.query('SELECT status, key_match, holder_match FROM org.ownership_nodes')).rows),
      notifications: await inOrg(kit.orgB, async (tx) => (await tx.query('SELECT kind, title, body FROM org.notifications')).rows),
      audit: await inOrg(kit.orgB, async (tx) => (await tx.query('SELECT action, payload FROM audit.events ORDER BY seq')).rows),
    });
    const before = strip(await snapshot());
    expect(await judge(kit.orgB, first.id)).toEqual({ status: 'held' });
    expect(strip(await snapshot())).toBe(before);
    // 收回：個案結案，乙的回應與稽核事件和沒有個案時相同
    seen.withdraw = await inOrg(kit.orgB, (tx) => withdrawRegistration(tx, first.id));
    expect(seen.withdraw).toBe('withdrawn');
    const audit = await inOrg(kit.orgB, async (tx) => (await tx.query<{ action: string }>('SELECT action FROM audit.events ORDER BY seq')).rows);
    expect(audit.map((e) => e.action)).toEqual(['property.create', 'consent.record', 'ownership.submit', 'property.registration_withdraw']);
    void none;
  });

  it('登錄的稽核事件在平台鏈沒有任何撞號事件，也沒有撞號項目', async () => {
    await verified(kit.orgA);
    await register(kit.orgB);
    await ensureOperator();
    const platform = await runs.platform('desk:test', async (tx) =>
      (await tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE action LIKE 'property.anchor_collision%'`)).rows,
    );
    expect(platform).toEqual([]);
    expect(await owner(`SELECT id FROM registry.review_items WHERE type IN ('anchor_collision', 'anchor_collision_limit')`)).toEqual([]);
  });

  it('別的組織的錨點 ID 與不存在的 ID 去修改建號、送謄本，錯誤逐位元相同', async () => {
    const a = await register(kit.orgA);
    const anchorId = (await inspect(kit.orgA, a.id))!.anchorId;
    const probe = (id: string) =>
      inOrg(kit.orgB, (tx) => tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [id, 'A', '02', '0021', '1', newUlid()])).then(
        (r) => ({ rows: r.rows }),
        (e: { code?: string; message?: string }) => ({ code: e.code, message: e.message }),
      );
    expect(await probe(anchorId)).toEqual(await probe(newUlid()));
    expect(await probe(anchorId)).toMatchObject({ code: 'P0002' });
  });
});

describe('轉換前後的相容：節點已核對就是物件已成立', () => {
  it('每個走正式流程核對通過的物件都已成立，每個沒通過的都未成立', async () => {
    await verified(kit.orgA, KEY);
    const pending = await register(kit.orgA, KEY_2);
    await submit(kit.orgA, pending.id);
    await register(kit.orgB, { ...KEY, buildingNo: '3333' });
    await expectEstablishedMatchesVerified();
  });
});
