import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handOver } from '../case-store/case-custodies-suite';
import type { Actor, MovableEnv } from '../movables/movable-test-env';
import { newUlid } from '../pg/ulid';

// 定義者函式的讀取界線（#1593，migration 0534）。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 這些函式用擁有者的身分查，不受 app_rw 的讀取政策限制，所以逐一證明：換手之後前一手拿真的編號呼叫，和拿不存在的編號逐位元相同。
// 每一個函式在換手之前都要先答得出東西，不然「相同」證明不了什麼。

const TODAY = `(now() AT TIME ZONE 'Asia/Taipei')::date`;

interface Ids {
  lease: string;
  /** 自管的租賃案件：合約、同意書與簽署要求屬於它。 */
  ownLease: string;
  mandate: string;
  contract: string;
  consent: string;
  withdrawn: string;
  request: string;
  repair: string;
}
const fakeIds = (): Ids => ({
  lease: newUlid(),
  ownLease: newUlid(),
  mandate: newUlid(),
  contract: newUlid(),
  consent: newUlid(),
  withdrawn: newUlid(),
  request: newUlid(),
  repair: newUlid(),
});

/** 照順序執行。連到經紀委託排第一：後面的前提關係與經紀工作要有這條連結才答得出東西。 */
const PROBES: Array<[string, string, (ids: Ids) => unknown[]]> = [
  ['link_brokering_case', `SELECT registry.link_brokering_case($1, ${TODAY}) AS r`, (i) => [i.lease]],
  ['case_prerequisites', `SELECT * FROM registry.case_prerequisites($1, ${TODAY})`, (i) => [i.lease]],
  ['brokering_tasks', `SELECT * FROM org.brokering_tasks($1)`, (i) => [i.mandate]],
  ['case_receipt_cash', `SELECT * FROM registry.case_receipt_cash($1)`, (i) => [i.lease]],
  ['case_document_states', `SELECT * FROM registry.case_document_states($1)`, (i) => [i.lease]],
  ['case_brokered', `SELECT registry.case_brokered($1) AS r`, (i) => [i.lease]],
  ['case_co_owned', `SELECT registry.case_co_owned($1) AS r`, (i) => [i.lease]],
  ['case_co_owner_consent_met', `SELECT registry.case_co_owner_consent_met($1) AS r`, (i) => [i.lease]],
  ['case_term_overlap', `SELECT registry.case_term_overlap($1, '2026-01-01', '2027-12-31') AS r`, (i) => [i.lease]],
  ['on_behalf_mandate', `SELECT * FROM registry.on_behalf_mandate($1)`, (i) => [i.lease]],
  ['notify_repair_to_owner', `SELECT * FROM registry.notify_repair_to_owner($1, $2)`, (i) => [i.lease, i.repair]],
  ['co_owner_consent_summary', `SELECT registry.co_owner_consent_summary($1) AS r`, (i) => [i.contract]],
  ['check_co_owner_consent_for_contract', `SELECT registry.check_co_owner_consent_for_contract($1) AS r`, (i) => [i.contract]],
  ['list_co_owner_consents', `SELECT * FROM org.list_co_owner_consents($1)`, (i) => [i.contract]],
  ['read_co_owner_consent_file', `SELECT * FROM org.read_co_owner_consent_file($1)`, (i) => [i.consent]],
  [
    'register_co_owner_consent',
    `SELECT * FROM org.register_co_owner_consent($2, $1, 'consent_letter', '[{"row_no":2,"holder_masked":"王○華"}]', 'x', repeat('b', 64), 10, 'application/pdf', 'a.pdf')`,
    (i) => [i.contract, newUlid()],
  ],
  ['withdraw_co_owner_consent', `SELECT * FROM org.withdraw_co_owner_consent($1)`, (i) => [i.withdrawn]],
  ['list_consent_sign_requests', `SELECT * FROM org.list_consent_sign_requests($1, NULL, NULL)`, (i) => [i.contract]],
  ['end_consent_sign_request', `SELECT org.end_consent_sign_request($1, 'expired') AS r`, (i) => [i.request]],
];

export function describeCustodyFunctions(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    }, 120_000);
    afterAll(() => env?.close());

    const write = (sql: string, params: unknown[] = []) => env.ownerQuery(sql, params, env.practice.orgId);
    /** 業者的案件交給 to。擁有者的查詢工具每一句各自設定組織，所以交易用 BEGIN 與 COMMIT 包起來。 */
    async function giveTo(to: Actor, caseId: string) {
      await write('BEGIN');
      try {
        await handOver(async (sql, params) => ({ rows: (await write(sql, params as unknown[])) as never }), { orgId: env.practice.orgId, caseId, to: to.orgId });
        await write('COMMIT');
      } catch (error) {
        await write('ROLLBACK');
        throw error;
      }
    }
    const call = async (actor: Actor, [, sql, params]: (typeof PROBES)[number], ids: Ids) => JSON.stringify(await env.as(actor, async (tx) => (await tx.query(sql, params(ids))).rows));
    async function answers(actor: Actor, ids: Ids): Promise<Record<string, string>> {
      const out: Record<string, string> = {};
      for (const probe of PROBES) out[probe[0]] = await call(actor, probe, ids);
      return out;
    }

    /** 業者代管的租賃案件（草稿），每一個函式都答得出東西。 */
    async function seed(): Promise<Ids> {
      const unit = await env.ownerUnit();
      const requestId = await env.kit.seedRequest('accepted', [unit.unitId], { contractSent: true });
      const [journal, account, reporter] = [newUlid(), newUlid(), newUlid()];
      const management = await env.kit.seedCase(requestId, unit.unitId, { caseKind: 'management' });
      await write(`UPDATE org.contract_mandate_items SET scopes = '["repair"]' WHERE org_id = $1`, [env.practice.orgId]);
      const ids: Ids = { ...fakeIds(), lease: await env.kit.seedCase(requestId, unit.unitId, { caseKind: 'lease' }) };
      await write(`UPDATE org.contracts SET status = 'completed' WHERE case_id = $1`, [management]);
      await env.kit.setCaseState(env.practice.orgId, management, 'active');
      await env.kit.setRequestStatus(requestId, 'completed');
      ids.mandate = await env.kit.seedCase(null, unit.unitId, { caseKind: 'letting_mandate', state: 'active' });

      await write(`UPDATE registry.case_terms SET term_start = '2026-01-01', term_end = '2099-12-31' WHERE case_id = $1`, [ids.mandate]);
      // 同一個單位的另一件租賃案件，期間重疊
      const other = await env.kit.seedCase(null, unit.unitId, { caseKind: 'lease', orgId: env.owner.orgId, state: 'active' });
      await write(`UPDATE registry.case_terms SET term_start = '2026-06-01', term_end = '2026-12-31' WHERE case_id = $1`, [other]);
      await write(`INSERT INTO org.case_documents (id, org_id, case_id, requirement_key) VALUES ($1, $2, $3, 'lease.property_disclosure')`, [newUlid(), env.practice.orgId, ids.lease]);

      // 共有人同意只對自己是所有權人的物件判定，所以合約在另一件自管的案件
      const own = await env.kit.seedUnit({ established: true, ownerHolds: true }, env.practice.orgId, env.practice.partyId);
      ids.ownLease = newUlid();
      await write(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id) VALUES ($1, $2, 'lease', 'draft', 'self_managed', '自管', $3)`, [ids.ownLease, env.practice.orgId, own.unitId]);
      await write(`INSERT INTO org.contracts (id, org_id, case_id, property_id, contract_type) VALUES ($1, $2, $3, $4, 'lease')`, [ids.contract, env.practice.orgId, ids.ownLease, own.propertyId]);
      for (const [seq, id] of [ids.consent, ids.withdrawn].entries()) {
        await write(
          `INSERT INTO org.co_owner_consents (id, org_id, contract_id, seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs, object_key, sha256, byte_size, content_type, file_name, uploaded_by)
           VALUES ($1, $2, $3, $4, 'consent_letter', $5, ARRAY[2], ARRAY['王○華'], ARRAY['0002'], $6, repeat('d', 64), 1, 'application/pdf', 'a.pdf', $7)`,
          [id, env.practice.orgId, ids.contract, seq + 1, newUlid(), `org/${env.practice.orgId}/co-owner-consents/${id}.pdf`, env.practice.partyId],
        );
      }
      await write(
        `INSERT INTO org.consent_sign_requests (id, org_id, created_by, contract_id, covered_row_no, covered_holder_masked, matter, template_version) VALUES ($1, $2, $3, $4, 1, '王*明', 'lease', 'v1')`,
        [ids.request, env.practice.orgId, env.practice.partyId, ids.contract],
      );
      await env.as(env.practice, async (tx) => {
        const org = env.practice.orgId;
        await tx.query(
          `INSERT INTO org.payment_accounts (id, org_id, name, holder_kind, holder_name, account_kind, bank_code, account_last4) VALUES ($1, $2, '帳戶', 'other', 'x', 'general', '812', '0123')`,
          [account, org],
        );
        await tx.query(`INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date) VALUES ($1, $2, $3, 'receipt_confirmed', $1, '2026-11-08')`, [journal, org, ids.lease]);
        await tx.query(
          `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES ($1, $2, $3, $4, 1, $5, 1000, 0), ($6, $2, $3, $4, 2, $7, 0, 1000)`,
          [newUlid(), org, ids.lease, journal, `asset.bank.${account}`, newUlid(), `liability.deposit.${ids.lease}`],
        );
        await tx.query(
          `INSERT INTO org.receipt_confirmations (id, org_id, case_id, purpose, amount, value_date, payment_account_id, source, external_id, journal_id)
           VALUES ($1, $2, $3, 'security_deposit', 1000, '2026-11-08', $4, 'manual', $1, $5)`,
          [newUlid(), org, ids.lease, account, journal],
        );
      });
      await write(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '承租人')`, [reporter, `lessee-${reporter.toLowerCase()}@example.com`]);
      for (const [party, relation] of [[reporter, 'lessee'], [env.owner.partyId, 'lessor']]) {
        await write('INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)', [newUlid(), env.practice.orgId, ids.lease, party, relation]);
      }
      await write(
        `INSERT INTO org.repair_records (id, org_id, case_id, reporter_party_id, reporter_relation, description, created_by_party_id, rental_unit_id) VALUES ($1, $2, $3, $4, 'lessee', '漏水', $4, $5)`,
        [ids.repair, env.practice.orgId, ids.lease, reporter, unit.unitId],
      );
      return ids;
    }

    it('每一個以案件、合約或同意書編號查詢的函式：換手之後前一手得到的回應和編號不存在相同，案件成員照舊', async () => {
      const ids = await seed();
      const before = await answers(env.practice, ids);
      const missing = await answers(env.practice, fakeIds());
      expect(PROBES.map(([name]) => name).filter((name) => before[name] === missing[name]), '換手之前就答不出東西的函式').toEqual([]);

      const brokered = PROBES.find(([name]) => name === 'case_brokered')!;
      const asMember = await call(env.owner, brokered, ids);
      await giveTo(env.stranger, ids.lease);
      await giveTo(env.stranger, ids.ownLease);
      expect(await answers(env.practice, ids)).toEqual(missing);
      expect(await call(env.owner, brokered, ids), '案件成員').toBe(asMember);
    });

    it('租賃單位上的案件：交出去的當成別人的，不回案件編號；出租履歷不列；屋主照舊讀得到', async () => {
      const unit = await env.ownerUnit();
      await env.kit.seedRequest('accepted', [unit.unitId]);
      const lease = await env.kit.seedCase(null, unit.unitId, { caseKind: 'lease', state: 'active' });
      await env.ownerQuery(
        `INSERT INTO registry.rental_unit_history (id, rental_unit_id, case_org_id, case_id, case_kind, period_start, period_end, ended_on, end_reason, end_reason_text)
         VALUES ($1, $2, $3, $4, 'lease', '2026-01-01', '2026-06-30', '2026-07-01', 'early_termination', '原因')`,
        [newUlid(), unit.unitId, env.practice.orgId, lease],
      );
      const read = (actor: Actor) =>
        env.as(actor, async (tx) => ({
          facts: (await tx.query('SELECT case_id, own FROM registry.unit_case_facts($1)', [unit.unitId])).rows,
          flow: (await tx.query('SELECT code FROM registry.unit_outside_flow(ARRAY[$1])', [unit.unitId])).rows,
          history: (await tx.query('SELECT case_id, own FROM registry.rental_unit_history_for($1)', [unit.unitId])).rows,
        }));
      const owner = await read(env.owner);
      expect(owner.history).toEqual([{ case_id: null, own: false }]);
      expect(await read(env.practice)).toEqual({ facts: [{ case_id: lease, own: true }], flow: [], history: [{ case_id: lease, own: true }] });
      await giveTo(env.stranger, lease);
      expect(await read(env.practice)).toEqual({ facts: [{ case_id: null, own: false }], flow: [{ code: 'rented' }], history: [] });
      expect(await read(env.owner)).toEqual(owner);
    });
  });
}
