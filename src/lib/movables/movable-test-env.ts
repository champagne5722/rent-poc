// 動產測試的環境：一個屋主組織、一個業者組織、一個旁觀的組織，各有一位管理員。
// PGlite 與真實 PostgreSQL 開同一種環境，測試本體（*-suite.ts）因此只寫一份。只給測試用。
import type { PGliteInterface } from '@electric-sql/pglite';
import { listVocabulary } from '@/lib/properties';
import { pgDriver, pgliteDriver } from '@/lib/pg/drivers';
import { createPgTestDatabase } from '@/lib/pg/pg-database-kit';
import { createRequestKit, type SeededUnit } from '@/lib/pg/request-test-kit';
import { createTestDb } from '@/lib/pg/test-harness';
import { newUlid } from '@/lib/pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '@/lib/pg/with-tx';
import type { Movable } from '@/lib/types';
import { registerMovable, type RegisterMovableInput, type WriteClock } from './index';

export interface Actor {
  orgId: string;
  partyId: string;
}

export interface MovableEnv {
  withTx: WithTx;
  /** 屋主的組織。 */
  owner: Actor;
  /** 代管業者的組織。 */
  practice: Actor;
  /** 和前兩者無關的組織。 */
  stranger: Actor;
  kit: ReturnType<typeof createRequestKit>;
  /** 在某個組織的成員脈絡內執行。 */
  as<T>(actor: Actor, fn: (tx: OrgTx) => Promise<T>): Promise<T>;
  /** 用管理者連線（app_owner）直接查詢或寫入，可指定組織脈絡。 */
  ownerQuery<T extends Record<string, unknown>>(sql: string, params?: unknown[], orgId?: string): Promise<T[]>;
  /** 再建一個組織與它的管理員。 */
  newOrg(): Promise<Actor>;
  /** 預設種類的編號。 */
  kindId(actor: Actor, name: string): Promise<string>;
  /** 登記一件動產，失敗就丟錯。 */
  register(actor: Actor, kindName: string, extra?: Omit<RegisterMovableInput, 'kindId'>, clock?: WriteClock): Promise<Movable>;
  /** 屋主的租賃單位：物件已成立，屋主的節點已核對。 */
  ownerUnit(): Promise<SeededUnit>;
  close(): Promise<void>;
}

async function buildEnv(db: PGliteInterface, withTx: WithTx, close: () => Promise<void>): Promise<MovableEnv> {
  const owner = { orgId: newUlid(), partyId: newUlid() };
  const practice = { orgId: newUlid(), partyId: newUlid() };
  const entityId = newUlid();
  const kit = createRequestKit(() => ({ db, withTx, ownerOrg: owner.orgId, practiceOrg: practice.orgId, ownerParty: owner.partyId, practiceParty: practice.partyId, entityId }));
  await kit.seedBase();

  const addAdmin = async (actor: Actor) => {
    const userId = newUlid();
    await db.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, actor.partyId]);
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), actor.orgId, userId]);
  };
  const newOrg = async () => {
    const actor = { orgId: newUlid(), partyId: newUlid() };
    await kit.owner(async () => {
      await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '測試組織')`, [actor.orgId]);
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '測試成員')`, [actor.partyId, `${actor.partyId.toLowerCase()}@example.com`]);
      await addAdmin(actor);
    });
    return actor;
  };
  await kit.owner(async () => {
    await addAdmin(owner);
    await addAdmin(practice);
  });
  const stranger = await newOrg();

  const as: MovableEnv['as'] = (actor, fn) => withTx({ kind: 'org', orgId: actor.orgId, partyId: actor.partyId }, fn);
  const kindId = async (actor: Actor, name: string) => {
    const found = (await as(actor, (tx) => listVocabulary(tx, { includeDisabled: true }))).find((i) => i.name === name);
    if (!found) throw new Error(`找不到種類 ${name}`);
    return found.id;
  };
  return {
    withTx,
    owner,
    practice,
    stranger,
    kit,
    as,
    newOrg,
    kindId,
    ownerQuery: (sql, params = [], orgId) =>
      kit.owner(async () => {
        // 兩個都設：這個查詢當成那個組織自己開的，才寫得進只給組織自己的表（org.case_member_names）
        await db.query(`SELECT set_config('app.org_id', $1, false), set_config('app.home_org_id', $1, false)`, [orgId ?? '']);
        try {
          return (await db.query(sql, params)).rows as never;
        } finally {
          await db.query(`SELECT set_config('app.org_id', '', false), set_config('app.home_org_id', '', false)`);
        }
      }),
    async register(actor, kindName, extra = {}, clock = {}) {
      const id = await kindId(actor, kindName);
      const result = await as(actor, (tx) => registerMovable(tx, { kindId: id, ...extra }, clock));
      if (!result.ok) throw new Error(`登記失敗：${result.reason}`);
      return result.movable;
    },
    ownerUnit: () => kit.seedUnit(),
    close,
  };
}

export async function openPgliteMovableEnv(): Promise<MovableEnv> {
  const testDb = await createTestDb();
  const db = await testDb.fresh();
  return buildEnv(db, createWithTx(pgliteDriver(db)), () => testDb.close());
}

export async function openPgMovableEnv(adminUrl: string): Promise<MovableEnv> {
  const dbh = await createPgTestDatabase(adminUrl, 3);
  // 申請的測試工具寫給 PGlite 用，只用到 query 與 exec。管理者連線換成同樣的形狀
  const db = {
    query: (sql: string, params?: unknown[]) => dbh.owner.query(sql, params),
    exec: (sql: string) => dbh.owner.query(sql),
  } as unknown as PGliteInterface;
  return buildEnv(db, createWithTx(pgDriver(dbh.pool)), () => dbh.close());
}
