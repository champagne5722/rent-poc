import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentNoticeVersion } from '../consent';
import { useTxDriver, withTx } from '../pg/database';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { createEmployment, recordCertificateConsent } from './applicant';

// #1577 在真實 PostgreSQL 的驗證：換公司只建任職時，三種證書狀態各自的結果（app_rw 連線，資料庫函式與角色權限都是真的）。
// PGlite 版的流程測試在 practitioners.test.ts。只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('換公司只建任職：證書狀態（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  const org = newUlid();
  const entity = newUlid();
  type State = 'pending' | 'verified' | 'lapsed';
  const people = {} as Record<State, { party: string; cert: string }>;

  async function person(state: State, serial: string) {
    const party = newUlid();
    const user = newUlid();
    const cert = newUlid();
    const o = dbh.owner;
    await o.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $2)`, [party, `${state}@example.com`]);
    await o.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [user, party]);
    await o.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), org, user]);
    await o.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', $3, $4, '2024-03-01', '2030-03-01', $5)`,
      [cert, party, serial, `rental_housing_manager:112:內授營:${serial}`, state],
    );
    people[state] = { party, cert };
  }

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 1);
    useTxDriver(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '乙')`, [org]);
    await dbh.owner.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '22222222', '乙', 'company', $2)`, [entity, org]);
    // 執業主體有業別通過驗證之後，才能登錄證書與任職（migration 0612）
    await dbh.owner.query(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state, permit_no) VALUES ($1, $2, 'management', 'verified', '測試字第000001號')`, [newUlid(), entity]);
    await person('pending', '100001');
    await person('verified', '100002');
    await person('lapsed', '100003');
  }, 120_000);
  afterAll(async () => {
    useTxDriver(undefined);
    await dbh?.close();
  });

  const run = (state: State) =>
    withTx({ kind: 'org', orgId: org, partyId: people[state].party }, async (tx) => {
      const orgTx = tx as OrgTx;
      await recordCertificateConsent(orgTx, people[state].party, 'agree', currentNoticeVersion('certificate_pii'));
      return createEmployment(orgTx, { partyId: people[state].party, certificateId: people[state].cert, startedOn: '2026-11-10', now: new Date() });
    });
  const written = async (state: State) => {
    const employments = await dbh.owner.query(`SELECT id FROM registry.practitioner_employments WHERE practitioner_id = $1`, [people[state].cert]);
    const items = await dbh.owner.query(
      `SELECT 1 FROM registry.review_items r JOIN registry.practitioner_employments m ON m.id = r.subject_id WHERE m.practitioner_id = $1`,
      [people[state].cert],
    );
    return { employments: employments.rows.length, items: items.rows.length };
  };

  it('證書已驗證：建立待驗證任職，排一個審核項目', async () => {
    expect(await run('verified')).toMatchObject({ status: 'created' });
    expect(await written('verified')).toEqual({ employments: 1, items: 1 });
  });

  it('證書待驗證：回 certificate_not_verified，不寫任職、不排審核項目', async () => {
    expect(await run('pending')).toEqual({ status: 'certificate_not_verified', certificateState: 'pending' });
    expect(await written('pending')).toEqual({ employments: 0, items: 0 });
  });

  it('證書已失效：回 certificate_not_verified，不寫任職、不排審核項目', async () => {
    expect(await run('lapsed')).toEqual({ status: 'certificate_not_verified', certificateState: 'lapsed' });
    expect(await written('lapsed')).toEqual({ employments: 0, items: 0 });
  });
});
