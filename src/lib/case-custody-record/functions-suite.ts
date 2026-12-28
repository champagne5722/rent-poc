import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PLATFORM_ORG_ID } from '../auth/config';
import { managedLeaseReadyToClose } from '../case-history/write-back-kit';
import { openCaseLedger } from '../case-ledger';
import { recordSettlement } from '../case-settlement';
import { custodyLockedBy, handOver, type OwnerQuery } from '../case-store/case-custodies-suite';
import { LINK_CASE_SQL } from '../case-store/link-sql';
import { openConsentFile, registerConsent, withdrawConsent } from '../co-owner-consent/repository';
import type { FileStore } from '../file-store';
import type { Actor, MovableEnv } from '../movables/movable-test-env';
import { decideCoOwnerConsentFlow, endCoOwnerConsentFlow, openCoOwnerConsentFileFlow, previewCoOwnerConsentFlow } from '../ownership/co-owner-desk';
import type { OperatorRuns } from '../ownership/desk';
import { signCaseContract } from '../pg/signed-contract-test-kit';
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
  /** 代管申請與它的委託管理案件。 */
  mandateRequest: string;
  management: string;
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
  mandateRequest: newUlid(),
  management: newUlid(),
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
  ['brokered_case_org', `SELECT registry.brokered_case_org($1) AS r`, (i) => [i.lease]],
  ['mark_request_contract_sent', `SELECT * FROM registry.mark_request_contract_sent($1, $2, now())`, (i) => [i.mandateRequest, i.management]],
  ['complete_request_for_case', `SELECT * FROM registry.complete_request_for_case($1, $2, now())`, (i) => [i.mandateRequest, i.management]],
  ['notify_mandate_ended', `SELECT * FROM registry.notify_mandate_ended($1, $2)`, (i) => [i.management, newUlid()]],
  ['notify_mandator_fill_contact', `SELECT * FROM registry.notify_mandator_fill_contact($1, $2)`, (i) => [i.management, newUlid()]],
];

export function describeCustodyFunctions(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    }, 120_000);
    afterAll(() => env?.close());

    const write = (sql: string, params: unknown[] = []) => env.ownerQuery(sql, params, env.practice.orgId);
    /** 案件交給 to。資料放在 host，沒寫時是業者。擁有者的查詢工具每一句各自設定組織，所以交易用 BEGIN 與 COMMIT 包起來。 */
    async function giveTo(to: Actor, caseId: string, host: Actor = env.practice) {
      const own = (sql: string, params: unknown[] = []) => env.ownerQuery(sql, params, host.orgId);
      await own('BEGIN');
      try {
        await handOver(async (sql, params) => ({ rows: (await own(sql, params as unknown[])) as never }), { orgId: host.orgId, caseId, to: to.orgId });
        await own('COMMIT');
      } catch (error) {
        await own('ROLLBACK');
        throw error;
      }
    }
    const call = async (actor: Actor, [, sql, params]: (typeof PROBES)[number], ids: Ids) => JSON.stringify(await env.as(actor, async (tx) => (await tx.query(sql, params(ids))).rows));
    async function answers(actor: Actor, ids: Ids): Promise<Record<string, string>> {
      const out: Record<string, string> = {};
      for (const probe of PROBES) out[probe[0]] = await call(actor, probe, ids);
      return out;
    }

    const addConsent = (id: string, contractId: string, seq: number) =>
      write(
        `INSERT INTO org.co_owner_consents (id, org_id, contract_id, seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs, object_key, sha256, byte_size, content_type, file_name, uploaded_by)
         VALUES ($1, $2, $3, $4, 'consent_letter', $5, ARRAY[2], ARRAY['王○華'], ARRAY['0002'], $6, repeat('d', 64), 1, 'application/pdf', 'a.pdf', $7)`,
        [id, env.practice.orgId, contractId, seq, newUlid(), `org/${env.practice.orgId}/co-owner-consents/${id}.pdf`, env.practice.partyId],
      );

    /** 業者代管的租賃案件（草稿），每一個函式都答得出東西。 */
    async function seed(): Promise<Ids> {
      const unit = await env.ownerUnit();
      const requestId = await env.kit.seedRequest('accepted', [unit.unitId], { contractSent: true });
      const [journal, account, reporter] = [newUlid(), newUlid(), newUlid()];
      const management = await env.kit.seedCase(requestId, unit.unitId, { caseKind: 'management' });
      await write(`UPDATE org.contract_mandate_items SET scopes = '["repair"]' WHERE contract_id IN (SELECT id FROM org.contracts WHERE case_id = $1)`, [management]);
      const ids: Ids = { ...fakeIds(), mandateRequest: requestId, management, lease: await env.kit.seedCase(requestId, unit.unitId, { caseKind: 'lease' }) };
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
      for (const [seq, id] of [ids.consent, ids.withdrawn].entries()) await addConsent(id, ids.contract, seq + 1);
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
        await signCaseContract(tx, ids.lease);
        await openCaseLedger(tx, ids.lease, { deposit: 60000, startDate: '2026-11-01', endDate: '2027-01-31', payDay: 5, rent: 30000 });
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
      await giveTo(env.stranger, ids.management);
      expect(await answers(env.practice, ids)).toEqual(missing);
      expect(await call(env.owner, brokered, ids), '案件成員').toBe(asMember);
    });

    it('經紀委託交出去之後：前一手替租約指派經紀人、上傳不動產說明書都被拒，和租約不存在相同', async () => {
      const ids = await seed();
      await call(env.practice, PROBES[0], ids);
      await write('DELETE FROM org.case_documents WHERE case_id = $1', [ids.lease]);
      const [entity] = await env.ownerQuery<{ id: string }>('SELECT id FROM registry.practice_entities WHERE org_id = $1', [env.practice.orgId]);
      const [practitioner, employment] = [newUlid(), newUlid()];
      const key = 'real_estate_broker:112:北市經:7770002';
      await write(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state, permit_no) VALUES ($1, $2, 'brokerage', 'verified', '測試字第1號')`, [newUlid(), entity.id]);
      await write(
        `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
         VALUES ($1, $2, 'real_estate_broker', '112', '北市經', '7770002', $3, '2024-03-01', '2036-03-01', 'verified')`,
        [practitioner, env.practice.partyId, key],
      );
      await write(
        `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on) VALUES ($1, $2, $3, 'real_estate_broker', $4, 'verified', '2026-01-01')`,
        [employment, practitioner, key, entity.id],
      );
      const attempt = (sql: string, params: unknown[]) =>
        env.as(env.practice, async (tx) => (await tx.query(sql, params)).rows).then(
          () => 'ok',
          (error: { code?: string; message: string }) => `${error.code} ${error.message}`,
        );
      const assign = (caseId: string) => attempt('SELECT org.assign_broker($1, $2, $3, now())', [caseId, employment, env.practice.partyId]);
      const submit = (caseId: string) =>
        attempt(`SELECT org.submit_property_disclosure($1, $2, repeat('a', 64), 'a.pdf', 10, now())`, [caseId, `org/${env.practice.orgId}/case-documents/${newUlid()}.pdf`]);
      expect([await assign(ids.lease), await submit(ids.lease)]).toEqual(['ok', 'ok']);
      const missing = [await assign(newUlid()), await submit(newUlid())];
      expect(missing).toEqual([expect.stringMatching(/^42501 /), expect.stringMatching(/^42501 /)]);
      await giveTo(env.stranger, ids.mandate);
      expect([await assign(ids.lease), await submit(ids.lease)]).toEqual(missing);
    });

    it('共有人同意書的上傳、讀原檔與撤下，都先鎖住案件的經手紀錄；換手之後和同意書不存在相同（#1594）', async () => {
      const ids = await seed();
      const file = { id: newUlid(), objectKey: 'x', sha256: 'b'.repeat(64), byteSize: 10, contentType: 'application/pdf', fileName: 'a.pdf' };
      const actions = {
        上傳: (i: Ids) => env.as(env.practice, (tx) => registerConsent(tx, i.contract, 'consent_letter', [{ rowNo: 2, holderMasked: '王○華' }], file)),
        讀原檔: (i: Ids) => env.as(env.practice, (tx) => openConsentFile(tx, i.consent)),
        撤下: (i: Ids) => env.as(env.practice, (tx) => withdrawConsent(tx, i.withdrawn)),
      };
      const query: OwnerQuery = async (sql, params) => ({ rows: (await write(sql, params as unknown[])) as never });
      const lockedBy = () => custodyLockedBy(query, env.practice.orgId, ids.ownLease);
      for (const [name, run] of Object.entries(actions)) {
        const before = await lockedBy();
        await run(ids);
        expect(await lockedBy(), name).not.toBe(before);
      }
      await giveTo(env.stranger, ids.ownLease);
      for (const [name, run] of Object.entries(actions)) expect(await run(ids), name).toEqual(await run(fakeIds()));
    });

    it('涵蓋一個單位的包租案件：交出去的不算自己的', async () => {
      const unit = await env.ownerUnit();
      const master = await env.kit.seedCase(null, unit.unitId, { caseKind: 'master_lease', state: 'active' });
      const covering = () => env.as(env.practice, async (tx) => (await tx.query('SELECT registry.caller_master_leases_covering($1) AS id', [unit.unitId])).rows);
      expect(await covering()).toEqual([{ id: master }]);
      await giveTo(env.stranger, master);
      expect(await covering()).toEqual([]);
    });

    // 只有換持有人的票會產生這個情況。產品還沒決定要不要關上，先固定現況（#1594）
    it('包租交出去、轉租仍由前一手經手：前一手只看得到包租現在有效或無效，看不到是哪一件、迄日與原因', async () => {
      const unit = await env.ownerUnit();
      const master = await env.kit.seedCase(null, unit.unitId, { caseKind: 'master_lease', state: 'active' });
      const sublease = await env.kit.seedCase(null, unit.unitId, { caseKind: 'sublease', state: 'active' });
      await write(`UPDATE org.cases SET term_start = '2026-01-01', term_end = '2999-12-31' WHERE id = $1`, [master]);
      await write(LINK_CASE_SQL, [sublease, 'sublet_under', master]);
      const seen = () => env.as(env.practice, async (tx) => (await tx.query(`SELECT * FROM registry.case_prerequisites($1, ${TODAY})`, [sublease])).rows);
      expect(await seen()).toEqual([{ kind: 'sublet_under', effective: true }]);
      await giveTo(env.stranger, master);
      expect(await seen()).toEqual([{ kind: 'sublet_under', effective: true }]);
      await write(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [master]);
      expect(await seen()).toEqual([{ kind: 'sublet_under', effective: false }]);
    });

    /** 平台審核台的共有人同意書：一份已通過、一份待核對、一份待開檔，屬於業者自管的租賃案件。 */
    async function seedConsentDesk() {
      const own = await env.kit.seedUnit({ established: true, ownerHolds: true }, env.practice.orgId, env.practice.partyId);
      const [caseId, contractId, verified, pending, operator, operatorParty] = Array.from({ length: 6 }, () => newUlid());
      const org = env.practice.orgId;
      await write(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id) VALUES ($1, $2, 'lease', 'draft', 'self_managed', '自管', $3)`, [caseId, org, own.unitId]);
      await write(`INSERT INTO org.contracts (id, org_id, case_id, property_id, contract_type) VALUES ($1, $2, $3, $4, 'lease')`, [contractId, org, caseId, own.propertyId]);
      await write(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '營運者')`, [operatorParty, `${operatorParty.toLowerCase()}@example.com`]);
      await write('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [operator, operatorParty]);
      await write(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operator]);
      await addConsent(verified, contractId, 1);
      await write(
        `INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by, template_version, check_template, check_sign_lease, check_sign_pii, check_no_id_number, grants_lease)
         VALUES ($1, $2, $3, 1, 'verified', 'operator', $4, 'v1', true, true, true, true, true)`,
        [org, verified, contractId, operator],
      );
      await addConsent(pending, contractId, 2);
      for (const id of [verified, pending]) {
        await write(`INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload) VALUES ($1, 'co_owner_consent', 'co_owner_consent', $1, jsonb_build_object('claimant_org_id', $2::text))`, [id, org]);
      }
      const base = { kind: 'operator', operatorId: operator } as const;
      const runs: OperatorRuns = {
        platform: (ticketId, fn) => env.withTx({ ...base, orgId: PLATFORM_ORG_ID, ticketId }, (tx) => fn(tx)),
        inOrg: (orgId, ticketId, fn, record) => env.withTx({ ...base, orgId, ticketId, record }, (tx) => fn(tx)),
      };
      const store = { read: async () => null } as unknown as FileStore;
      return { caseId, contractId, verified, pending, runs, store };
    }
    /** 一個組織讀得到的整條稽核鏈。 */
    const chainOf = (actor: Actor) =>
      env.as(actor, async (tx) => (await tx.query<{ action: string; actor_type: string; case_id: string | null }>(`SELECT action, actor_type, payload ->> 'caseId' AS case_id FROM audit.events ORDER BY seq`)).rows);

    it('平台在換手之後預覽、開啟原檔、核對、結束共有人同意書：存取與動作都記在現在的經手方並帶案件編號，前一手的稽核鏈一筆都沒有增加', async () => {
      const { caseId, verified, pending, runs, store } = await seedConsentDesk();
      // 還沒換手：照舊記在案件所在的組織，不帶案件編號
      const start = (await chainOf(env.practice)).length;
      expect((await previewCoOwnerConsentFlow(runs, pending)).status).toBe('ok');
      expect((await openCoOwnerConsentFileFlow(runs, pending, store)).status).toBe('file_missing');
      const kept = await chainOf(env.practice);
      expect(kept.slice(start)).toEqual(['operator.access', 'operator.access', 'vault.read'].map((action) => ({ action, actor_type: 'operator', case_id: null })));

      await giveTo(env.stranger, caseId);
      const before = (await chainOf(env.stranger)).length;
      expect((await previewCoOwnerConsentFlow(runs, pending)).status).toBe('ok');
      expect((await openCoOwnerConsentFileFlow(runs, pending, store)).status).toBe('file_missing');
      expect(await decideCoOwnerConsentFlow(runs, pending, { verdict: 'reject', reject_reason: 'unreadable' })).toEqual({ status: 'rejected' });
      expect(await endCoOwnerConsentFlow(runs, verified, { reason: 'lease_consent_withdrawn', requested_on: '2026-01-01' })).toMatchObject({ status: 'ended' });
      expect(await chainOf(env.practice)).toEqual(kept);
      expect((await chainOf(env.stranger)).slice(before)).toEqual(
        ['operator.access', 'operator.access', 'vault.read', 'operator.access', 'co_owner_consent.reject', 'operator.access', 'co_owner_consent.end'].map((action) => ({
          action,
          actor_type: 'operator',
          case_id: caseId,
        })),
      );
    });

    it('平台預覽、開啟原檔、退回、結束共有人同意書，與平台直接呼叫判定函式，都鎖住案件的經手紀錄（#1594）', async () => {
      const { caseId, verified, pending, runs, store } = await seedConsentDesk();
      const query: OwnerQuery = async (sql, params) => ({ rows: (await write(sql, params as unknown[])) as never });
      const actions: Array<[string, () => Promise<unknown>]> = [
        ['預覽', () => previewCoOwnerConsentFlow(runs, pending)],
        ['開啟原檔', () => openCoOwnerConsentFileFlow(runs, pending, store)],
        ['退回', () => decideCoOwnerConsentFlow(runs, pending, { verdict: 'reject', reject_reason: 'unreadable' })],
        // 進入時沒有帶案件：函式自己鎖
        ['直接結束', () => runs.inOrg(env.practice.orgId, 'test:1', (tx) => tx.query(`SELECT outcome FROM registry.end_co_owner_consent($1, 'lease_consent_withdrawn', '2026-01-01')`, [verified]))],
      ];
      for (const [name, run] of actions) {
        const before = await custodyLockedBy(query, env.practice.orgId, caseId);
        await run();
        expect(await custodyLockedBy(query, env.practice.orgId, caseId), name).not.toBe(before);
      }
    });

    it('平台不是為了特定案件進入：有交出去的案件時，存取紀錄仍記在被進入的組織', async () => {
      const { caseId, runs } = await seedConsentDesk();
      await giveTo(env.stranger, caseId);
      const [host, handler] = [await chainOf(env.practice), await chainOf(env.stranger)];
      await runs.inOrg(env.practice.orgId, 'test:1', async (tx) => {
        await tx.query('SELECT 1');
      });
      expect((await chainOf(env.practice)).slice(host.length)).toEqual([{ action: 'operator.access', actor_type: 'operator', case_id: null }]);
      expect(await chainOf(env.stranger)).toEqual(handler);
    });

    it('案件結束時寫回點交內容：經手過、今天不再經手的組織的動產不變；沒有換手過與收回來的案件照舊寫', async () => {
      const notes = async (route: Actor[]) => {
        const { leaseCase, movable, hostMovable } = await managedLeaseReadyToClose(env, { endMandateFirst: true });
        for (const to of route) await giveTo(to, leaseCase);
        const closer = route.at(-1) ?? env.practice;
        const settled = await env.as(closer, async (tx) => {
          await tx.query(`SELECT set_config('app.actor_org_id', $1, true), set_config('app.actor_case_id', $2, true), set_config('app.org_id', $3, true)`, [closer.orgId, leaseCase, env.practice.orgId]);
          return recordSettlement(tx, { caseId: leaseCase, method: 'external', settledOn: '2026-01-15', note: '已在系統外結清', evidence: null, actorPartyId: closer.partyId, path: 'host_org' });
        });
        expect(settled.ok).toBe(true);
        const noteOf = async (actor: Actor, id: string) => (await env.as(actor, (tx) => tx.query<{ condition_note: string | null }>('SELECT condition_note FROM org.movables WHERE id = $1', [id]))).rows[0].condition_note;
        return { host: await noteOf(env.practice, hostMovable.id), owner: await noteOf(env.owner, movable.id) };
      };
      expect(await notes([]), '沒有換手過').toEqual({ host: '刮傷', owner: '損壞：不冷' });
      expect(await notes([env.stranger]), '甲交給乙').toEqual({ host: null, owner: '損壞：不冷' });
      expect(await notes([env.owner, env.stranger]), '甲交給屋主，屋主再交給丙').toEqual({ host: null, owner: null });
      expect(await notes([env.stranger, env.practice]), '甲收回來').toEqual({ host: '刮傷', owner: '損壞：不冷' });
    });

    /** 一個組織看到的租賃單位：單位上的案件（全部欄位）、清單標示與出租履歷。 */
    const unitSeenBy = (actor: Actor, unitId: string) =>
      env.as(actor, async (tx) => ({
        facts: (await tx.query(`SELECT case_id, case_kind, state, to_char(term_end, 'YYYY-MM-DD') AS term_end, own, via FROM registry.unit_case_facts($1)`, [unitId])).rows,
        flow: (await tx.query('SELECT code FROM registry.unit_outside_flow(ARRAY[$1])', [unitId])).rows,
        history: (await tx.query('SELECT case_id, own FROM registry.rental_unit_history_for($1)', [unitId])).rows,
      }));
    const setTermEnd = (caseId: string, day: string) => write('UPDATE registry.case_terms SET term_end = $2 WHERE case_id = $1', [caseId, day]);
    const OCCUPIED = { case_id: null, case_kind: 'lease', state: 'active', term_end: null, own: false, via: null };

    it('租賃單位上的案件：交出去的當成別人的，不回案件編號；出租履歷不列；屋主照舊讀得到', async () => {
      const unit = await env.ownerUnit();
      await env.kit.seedRequest('accepted', [unit.unitId]);
      const lease = await env.kit.seedCase(null, unit.unitId, { caseKind: 'lease', state: 'active' });
      await setTermEnd(lease, '2027-06-30');
      await env.ownerQuery(
        `INSERT INTO registry.rental_unit_history (id, rental_unit_id, case_org_id, case_id, case_kind, period_start, period_end, ended_on, end_reason, end_reason_text)
         VALUES ($1, $2, $3, $4, 'lease', '2026-01-01', '2026-06-30', '2026-07-01', 'early_termination', '原因')`,
        [newUlid(), unit.unitId, env.practice.orgId, lease],
      );
      const owner = await unitSeenBy(env.owner, unit.unitId);
      expect(owner.facts).toEqual([{ ...OCCUPIED, term_end: '2027-06-30' }]);
      expect(owner.history).toEqual([{ case_id: null, own: false }]);
      expect(await unitSeenBy(env.practice, unit.unitId)).toEqual({ facts: [{ ...OCCUPIED, case_id: lease, term_end: '2027-06-30', own: true }], flow: [], history: [{ case_id: lease, own: true }] });
      await giveTo(env.stranger, lease);
      expect(await unitSeenBy(env.practice, unit.unitId)).toEqual({ facts: [OCCUPIED], flow: [{ code: 'rented' }], history: [] });
      expect(await unitSeenBy(env.owner, unit.unitId)).toEqual(owner);
    });

    it('經手過、今天不再經手的組織仍持有單位：只看得到「有人占用」，換手之後狀態與迄日怎麼變都看不出來，不論案件資料放在哪裡', async () => {
      const unit = await env.ownerUnit();
      await env.kit.seedRequest('accepted', [unit.unitId]);
      const lease = await env.kit.seedCase(null, unit.unitId, { caseKind: 'lease', state: 'signing' });
      // 資料放在業者（甲）。甲交給屋主（乙），乙再交給丙。甲與乙都還持有這個單位
      await giveTo(env.owner, lease);
      const current = await unitSeenBy(env.owner, unit.unitId);
      expect(current.facts, '還在經手時看得到現在的狀態').toEqual([{ ...OCCUPIED, state: 'signing' }]);
      await giveTo(env.stranger, lease);
      const occupied = { facts: [OCCUPIED], flow: [{ code: 'rented' }], history: [] };
      const both = async () => [await unitSeenBy(env.practice, unit.unitId), await unitSeenBy(env.owner, unit.unitId)];
      expect(await both()).toEqual([occupied, occupied]);
      for (const day of ['2027-06-30', '2026-12-31']) {
        await setTermEnd(lease, day);
        expect(await both(), `迄日改成 ${day}`).toEqual([occupied, occupied]);
      }
      for (const state of ['active', 'move_out', 'settling']) {
        await env.kit.setCaseState(env.practice.orgId, lease, state);
        expect(await both(), `狀態改成 ${state}`).toEqual([occupied, occupied]);
      }
    });

    it('經手過、今天不再經手的組織在同一個單位另建租賃案件：期間重疊的說明不寫交出去案件的迄日，別的持有單位的組織照舊看得到', async () => {
      const unit = await env.ownerUnit();
      const requestId = await env.kit.seedRequest('accepted', [unit.unitId], { contractSent: true });
      const lease = await env.kit.seedCase(requestId, unit.unitId, { caseKind: 'lease', state: 'active' });
      await write(`UPDATE registry.case_terms SET term_start = '2026-01-01', term_end = '2027-06-30' WHERE case_id = $1`, [lease]);
      const drafts = { practice: await env.kit.seedCase(requestId, unit.unitId, { caseKind: 'lease' }), owner: await env.kit.seedCase(null, unit.unitId, { caseKind: 'lease', orgId: env.owner.orgId }) };
      const overlap = async (actor: Actor, caseId: string) =>
        (await env.as(actor, (tx) => tx.query<{ r: { start: string; end: string | null } }>(`SELECT registry.case_term_overlap($1, '2026-01-01', '2099-12-31') AS r`, [caseId]))).rows[0].r;
      const seen = async () => [await overlap(env.practice, drafts.practice), await overlap(env.owner, drafts.owner)].map((r) => [r.start, r.end]);
      expect(await seen()).toEqual([['2026-01-01', '2027-06-30'], ['2026-01-01', '2027-06-30']]);
      await giveTo(env.stranger, lease);
      expect(await seen()).toEqual([['2026-01-01', null], ['2026-01-01', '2027-06-30']]);
      // 資料庫擋下時的說明是同一份
      const blocked = write(`UPDATE registry.case_terms SET state = 'active', term_start = '2026-01-01', term_end = '2099-12-31' WHERE case_id = $1`, [drafts.practice]);
      await expect(blocked).rejects.toMatchObject({ code: '23P01', detail: expect.stringMatching(/"end": null/) });

      // 前一手之後經手放在別的組織的案件，切到那個組織處理時也一樣：看的是它自己經手過什麼，不是資料所在的組織
      await giveTo(env.practice, lease);
      await giveTo(env.stranger, drafts.owner, env.owner);
      const asStranger = await env.as(env.stranger, async (tx) => {
        await tx.query(`SELECT set_config('app.actor_org_id', $1, true), set_config('app.actor_case_id', $2, true), set_config('app.org_id', $3, true)`, [env.stranger.orgId, drafts.owner, env.owner.orgId]);
        return (await tx.query<{ r: { start: string; end: string | null } }>(`SELECT registry.case_term_overlap($1, '2026-01-01', '2099-12-31') AS r`, [drafts.owner])).rows[0].r;
      });
      expect([asStranger.start, asStranger.end]).toEqual(['2026-01-01', null]);
    });
  });
}
