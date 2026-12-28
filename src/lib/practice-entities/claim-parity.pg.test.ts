import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentNoticeVersion } from '../consent';
import { pgDriver } from '../pg/drivers';
import { fromPgClient } from '../pg/executor';
import { migrate } from '../pg/migrate';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { MIGRATIONS_DIR } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { createEmployment, getMyPractitioner, recordCertificateConsent } from '../practitioners/applicant';
import { getMyRegistration, submitLicense } from './applicant';
import { resolveEntityClaim, type ClaimDecision } from './desk';
import { APPLICANT_NOTE_REVEALS } from './rules';

// 認領結案與申請人的動作同時發生，在真實 PostgreSQL 用不同連線驗證；以及既有資料與前一版程式的語句。
// 只在有 TEST_DATABASE_URL 時執行。規則本身的比對在 claim-parity.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;
const MIGRATION = '0612_practice_registration_parity.sql';

describe.skipIf(!adminUrl)('認領與任職：真實 PostgreSQL', () => {
  let db: PgTestDatabase;
  let withTx: WithTx;
  const platform = '00000000000000000000000000';
  let operatorId = newUlid();
  let platformOrg = platform;
  let taxId = 10_000_000;

  beforeAll(async () => {
    db = await createPgTestDatabase(adminUrl!, 12);
    withTx = createWithTx(pgDriver(db.pool));
    const existing = await db.owner.query<{ id: string }>('SELECT id FROM control.orgs WHERE is_platform');
    platformOrg = existing.rows[0]?.id ?? newUlid();
    if (existing.rows.length === 0) await db.owner.query(`INSERT INTO control.orgs (id, name, is_platform) VALUES ($1, '平台', true)`, [platformOrg]);
    operatorId = (await member(platformOrg, 'admin')).userId;
  }, 120_000);
  afterAll(() => db?.close());

  interface Person {
    orgId: string;
    partyId: string;
    userId: string;
  }
  async function member(orgId: string, role = 'admin'): Promise<Person> {
    const [partyId, userId] = [newUlid(), newUlid()];
    await db.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '人員')`, [partyId, `${partyId.toLowerCase()}@example.com`]);
    await db.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
    await db.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)`, [newUlid(), orgId, userId, role]);
    return { orgId, partyId, userId };
  }
  const inOrg = <R>(a: Person, fn: (tx: OrgTx) => Promise<R>) => withTx({ kind: 'org', orgId: a.orgId, partyId: a.partyId }, (tx) => fn(tx as OrgTx));
  const asOperator = <R>(fn: (tx: OrgTx) => Promise<R>) => withTx({ kind: 'operator', operatorId, orgId: platformOrg, ticketId: 'desk:test' }, (tx) => fn(tx as OrgTx));

  async function register(tax: string, kinds: string[]): Promise<Person> {
    const orgId = newUlid();
    await db.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '新業者')`, [orgId]);
    const person = await member(orgId);
    await inOrg(person, (tx) =>
      tx.query(`SELECT registry.claim_practice_entity($1, $2, '新業者', 'company', $3::text[], $4, $5::text[], $6::text[])`, [
        orgId, tax, kinds, newUlid(), kinds.map(() => newUlid()), [...kinds, ''].map(() => newUlid()),
      ]),
    );
    return person;
  }
  /** 先登錄的一家，與統編相同的認領方。 */
  async function pair(kinds = ['management', 'master_lease']) {
    taxId += 1;
    const first = await register(String(taxId), kinds);
    const claimant = await register(String(taxId), kinds);
    return { first, claimant };
  }
  async function certificate(a: Person) {
    const id = newUlid();
    const serial = String(taxId);
    await db.owner.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', $3, $4, '2024-03-01', '2099-03-01', 'verified')`,
      [id, a.partyId, serial, `rental_housing_manager:112:內授營:${serial}`],
    );
    await inOrg(a, (tx) => recordCertificateConsent(tx, a.partyId, 'agree', currentNoticeVersion('certificate_pii')));
    return id;
  }
  const claims = async (a: Person) =>
    (await db.owner.query<{ id: string; status: string }>(`SELECT id, status FROM registry.review_items WHERE type = 'entity_claim' AND payload ->> 'claimant_org_id' = $1 ORDER BY created_at, id`, [a.orgId])).rows;
  const submit = (a: Person, kind: 'management' | 'master_lease') => inOrg(a, (tx) => submitLicense(tx, { userId: a.userId, kind, permitNo: '測試字第 1 號', files: [] }));
  const resolve = (itemId: string, decision: ClaimDecision) =>
    asOperator((tx) => resolveEntityClaim(tx, itemId, { decision, note: '內部理由', applicantNote: decision === 'keep_registrant' ? '請補件' : null }));
  const phases = async (a: Person) => (await inOrg(a, getMyRegistration))?.licenses.map((l) => l.phase);

  /** 讓 first 的交易停在做完動作、還沒提交的地方，確認 second 真的在等鎖，再放行。 */
  async function overlap<A, B>(first: (hold: () => Promise<void>) => Promise<A>, second: () => Promise<B>): Promise<[A, B]> {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const ready = new Promise<void>((r) => (reached = r));
    const a = first(async () => {
      reached();
      await gate;
    });
    await Promise.race([ready, a]);
    const b = second();
    b.catch(() => undefined);
    try {
      for (let i = 0; ; i += 1) {
        const { rows } = await db.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        if (rows[0].n > 0) break;
        if (i > 200) throw new Error('第二個交易沒有等鎖，兩者沒有重疊');
        await new Promise((r) => setTimeout(r, 10));
      }
    } finally {
      release();
    }
    return Promise.all([a, b]);
  }
  const resolveHeld = (itemId: string, decision: ClaimDecision) => (hold: () => Promise<void>) =>
    asOperator(async (tx) => {
      const r = await resolveEntityClaim(tx, itemId, { decision, note: '內部理由', applicantNote: decision === 'keep_registrant' ? '請補件' : null });
      await hold();
      return r;
    });

  it('結案進行中送件：送件算在新的一次，不會寫進剛結案的項目', async () => {
    const { claimant } = await pair();
    await submit(claimant, 'management');
    const [item] = await claims(claimant);
    await overlap(resolveHeld(item.id, 'keep_registrant'), () => submit(claimant, 'master_lease'));
    expect((await claims(claimant)).map((c) => c.status)).toEqual(['resolved', 'open']);
    expect(await phases(claimant)).toEqual(['needs_resubmission', 'awaiting_review']);
  });

  it('改歸屬進行中送件：送件寫進執業主體的業別，不會再認領自己', async () => {
    const { claimant } = await pair();
    await submit(claimant, 'management');
    const [item] = await claims(claimant);
    await overlap(resolveHeld(item.id, 'to_claimant'), () => submit(claimant, 'master_lease'));
    expect((await claims(claimant)).map((c) => c.status)).toEqual(['resolved']);
    expect(await phases(claimant)).toEqual(['awaiting_review', 'awaiting_review']);
    const open = await db.owner.query(
      `SELECT 1 FROM registry.review_items r JOIN registry.practice_licenses l ON l.id = r.subject_id JOIN registry.practice_entities e ON e.id = l.entity_id
        WHERE r.type = 'license' AND r.status = 'open' AND e.org_id = $1`,
      [claimant.orgId],
    );
    expect(open.rows).toHaveLength(2);
  });

  it('改歸屬進行中登錄任職：任職掛在執業主體上；反過來先登錄再改歸屬也一樣', async () => {
    for (const employmentFirst of [false, true]) {
      const { claimant } = await pair();
      const cert = await certificate(claimant);
      const [item] = await claims(claimant);
      const employ = (tx: OrgTx) => createEmployment(tx, { partyId: claimant.partyId, certificateId: cert, startedOn: '2026-11-10', now: new Date() });
      if (employmentFirst) {
        await overlap(
          (hold) => inOrg(claimant, async (tx) => { const r = await employ(tx); await hold(); return r; }),
          () => resolve(item.id, 'to_claimant'),
        );
      } else {
        await overlap(resolveHeld(item.id, 'to_claimant'), () => inOrg(claimant, employ));
      }
      const { rows } = await db.owner.query(
        `SELECT m.state, e.org_id FROM registry.practitioner_employments m LEFT JOIN registry.practice_entities e ON e.id = m.entity_id WHERE m.practitioner_id = $1`,
        [cert],
      );
      expect(rows, `employmentFirst=${employmentFirst}`).toEqual([{ state: 'pending', org_id: claimant.orgId }]);
    }
  });

  it('同一個人同時登錄兩次任職：認領方與一般登錄者都只成立一筆', async () => {
    for (const who of ['first', 'claimant'] as const) {
      const person = (await pair())[who];
      const cert = await certificate(person);
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () => inOrg(person, (tx) => createEmployment(tx, { partyId: person.partyId, certificateId: cert, startedOn: '2026-11-10', now: new Date() }))),
      );
      expect(results.filter((r) => r.status === 'fulfilled' && r.value.status === 'created'), who).toHaveLength(1);
      expect((await inOrg(person, getMyPractitioner)).employments, who).toHaveLength(1);
    }
  });

  it('結案後同時重送兩個業別：只有一筆新的認領項目，兩個業別都在', async () => {
    const { claimant } = await pair();
    await submit(claimant, 'management');
    await submit(claimant, 'master_lease');
    await resolve((await claims(claimant))[0].id, 'keep_registrant');
    expect(await phases(claimant)).toEqual(['needs_resubmission', 'needs_resubmission']);
    await overlap(
      (hold) => inOrg(claimant, async (tx) => { const r = await submitLicense(tx, { userId: claimant.userId, kind: 'management', permitNo: '補件', files: [] }); await hold(); return r; }),
      () => submit(claimant, 'master_lease'),
    );
    expect((await claims(claimant)).map((c) => c.status)).toEqual(['resolved', 'open']);
    expect(await phases(claimant)).toEqual(['awaiting_review', 'awaiting_review']);
  });

  it('前一版程式的語句照常運作：七個參數的結案、沒有登錄組織的任職', async () => {
    const { first, claimant } = await pair();
    await submit(claimant, 'management');
    const [item] = await claims(claimant);
    await asOperator((tx) => tx.query(`SELECT * FROM registry.resolve_entity_claim($1, 'keep_registrant', '內部理由', '{}'::text[], '{}'::text[], $2, 1)`, [item.id, platformOrg]));
    const mine = await inOrg(claimant, getMyRegistration);
    expect(mine?.licenses.map((l) => l.phase)).toEqual(['needs_resubmission', 'not_submitted']);
    expect(JSON.stringify(mine)).not.toContain('內部理由');

    const cert = await certificate(first);
    const { rows } = await db.owner.query<{ org_id: string }>(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, started_on)
       SELECT $1, p.id, p.certificate_key, p.certificate_kind, (SELECT id FROM registry.practice_entities WHERE org_id = $2), '2026-11-10'
         FROM registry.practitioners p WHERE p.id = $3 RETURNING org_id`,
      [newUlid(), first.orgId, cert],
    );
    expect(rows).toEqual([{ org_id: first.orgId }]);
  });

  it('寫給申請人的說明含有原登錄者的名稱時不結案', async () => {
    const { first, claimant } = await pair();
    await db.owner.query(`UPDATE registry.practice_entities SET name = '先到公司' WHERE org_id = $1`, [first.orgId]);
    const [item] = await claims(claimant);
    expect(await asOperator((tx) => resolveEntityClaim(tx, item.id, { decision: 'keep_registrant', note: 'x', applicantNote: '請洽先到公司' }))).toEqual({
      status: 'applicant_note_names_registrant',
    });
    expect((await claims(claimant)).map((c) => c.status)).toEqual(['open']);
    expect(APPLICANT_NOTE_REVEALS).toContain('不得');
  });
});

describe.skipIf(!adminUrl)('既有資料升級（真實 PostgreSQL）', () => {
  it(`${MIGRATION} 之前的資料：任職補上登錄組織，改過歸屬的不留前一家的失效業別與人員`, async () => {
    const oldDir = mkdtempSync(path.join(os.tmpdir(), 'migrations-before-'));
    for (const f of readdirSync(MIGRATIONS_DIR).filter((n) => n.endsWith('.sql') && n < MIGRATION)) copyFileSync(path.join(MIGRATIONS_DIR, f), path.join(oldDir, f));
    const db = await createPgTestDatabase(adminUrl!, 1, oldDir);
    try {
      const q = db.owner;
      const [orgA, orgB, plain, moved] = [newUlid(), newUlid(), newUlid(), newUlid()];
      for (const [id, name] of [[orgA, '甲'], [orgB, '乙']]) await q.query(`INSERT INTO control.orgs (id, name) VALUES ($1, $2)`, [id, name]);
      await q.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '11111111', '甲', 'company', $2), ($3, '22222222', '乙', 'company', $4)`, [plain, orgA, moved, orgB]);
      const license = async (entity: string, kind: string, state: string, permit: string | null) => {
        const id = newUlid();
        await q.query(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state, permit_no, submitted_at) VALUES ($1, $2, $3, $4, $5, CASE WHEN $5::text IS NOT NULL THEN now() END)`, [id, entity, kind, state, permit]);
        return id;
      };
      const ids = {
        plainLapsed: await license(plain, 'management', 'lapsed', '甲字'),
        plainNew: await license(plain, 'master_lease', 'pending', null),
        movedLapsed: await license(moved, 'management', 'lapsed', null),
        movedExtra: await license(moved, 'brokerage', 'lapsed', null),
        movedSubmitted: await license(moved, 'master_lease', 'pending', '乙字'),
      };
      await q.query(
        `INSERT INTO registry.review_items (id, type, subject_type, subject_id, status, resolution, resolved_at, payload)
         VALUES ($1, 'entity_claim', 'entity', $2, 'resolved', 'claim_to_claimant', now() - interval '1 day', $3)`,
        [newUlid(), moved, JSON.stringify({ claimant_org_id: orgB, name: '乙', entity_type: 'company', kinds: ['management', 'master_lease'], tax_id: '22222222' })],
      );
      const employment = async (entity: string, serial: string, age: string) => {
        const [party, cert, id] = [newUlid(), newUlid(), newUlid()];
        await q.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '人員')`, [party, `${party.toLowerCase()}@example.com`]);
        await q.query(
          `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until)
           VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', $3, 'rental_housing_manager:112:內授營:' || $3, '2024-03-01', '2099-03-01')`,
          [cert, party, serial],
        );
        await q.query(
          `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, started_on, created_at)
           VALUES ($1, $2, 'rental_housing_manager:112:內授營:' || $3::text, 'rental_housing_manager', $4, '2025-01-01', now() - $5::interval)`,
          [id, cert, serial, entity, age],
        );
        return id;
      };
      const plainOld = await employment(plain, '1', '5 days');
      const movedOld = await employment(moved, '2', '5 days');
      const movedNew = await employment(moved, '3', '1 hour');

      expect(await migrate(fromPgClient(q), { dir: MIGRATIONS_DIR, runAs: 'app_owner' })).toContain(MIGRATION);

      const orgOf = async (id: string) => (await q.query<{ org_id: string | null }>('SELECT org_id FROM registry.practitioner_employments WHERE id = $1', [id])).rows[0].org_id;
      expect([await orgOf(plainOld), await orgOf(movedOld), await orgOf(movedNew)]).toEqual([orgA, null, orgB]);
      const stateOf = async (id: string) => (await q.query('SELECT state, declared, checks_from IS NOT NULL AS reset FROM registry.practice_licenses WHERE id = $1', [id])).rows[0];
      expect(await stateOf(ids.plainLapsed)).toEqual({ state: 'lapsed', declared: true, reset: false });
      expect(await stateOf(ids.plainNew)).toEqual({ state: 'pending', declared: true, reset: false });
      expect(await stateOf(ids.movedLapsed)).toEqual({ state: 'pending', declared: true, reset: true });
      expect(await stateOf(ids.movedExtra)).toEqual({ state: 'pending', declared: false, reset: true });
      expect(await stateOf(ids.movedSubmitted)).toEqual({ state: 'pending', declared: true, reset: false });
    } finally {
      await db.close();
      rmSync(oldDir, { recursive: true });
    }
  }, 120_000);
});
