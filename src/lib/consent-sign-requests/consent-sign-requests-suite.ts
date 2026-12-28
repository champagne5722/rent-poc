import { describe, expect, it } from 'vitest';
import { PLATFORM_ORG_ID } from '../auth/config';
import { newUlid } from '../pg/ulid';
import type { OrgTx, WithTx } from '../pg/with-tx';
import { PAST_MEMBERSHIP_CHECK } from '../pg/test-harness';

// 同意簽署要求與聯絡表（#537，migration 0105_consent_sign_requests）的行為測試本體。
// PGlite 版是 consent-sign-requests.test.ts，真實 PostgreSQL 版是 consent-sign-requests.pg.test.ts，兩邊共用這一份。
// 一律以 app_rw 從外部觀察。建立資料與直接改列是 app_owner 的事：app_rw 沒有這兩張表的任何權限，建立要求的函式由 #543 新增。

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;
export type OwnerQuery = (sql: string, params?: unknown[]) => Promise<Row[]>;

export interface ConsentSignRequestEnv {
  readonly orgA: string;
  readonly orgB: string;
  readonly withTx: WithTx;
  /** 以 app_owner 的身分執行（FORCE RLS 照常生效），app.org_id 設為 orgId，結束後還原。 */
  owner<T>(orgId: string, fn: (q: OwnerQuery) => Promise<T>): Promise<T>;
  /** 以 app_owner 的身分執行，不設組織脈絡。給建立組織、帳號與成員用。 */
  ownerRaw<T>(fn: (q: OwnerQuery) => Promise<T>): Promise<T>;
}

const ENDINGS = [
  { outcome: 'signed', status: 'signed', reason: null },
  { outcome: 'electronic_refused', status: 'paper_chosen', reason: 'electronic_refused' },
  { outcome: 'do_not_contact', status: 'paper_chosen', reason: 'do_not_contact' },
  { outcome: 'provider_declined', status: 'declined', reason: 'provider_declined' },
  { outcome: 'expired', status: 'expired', reason: 'expired' },
  { outcome: 'applicant_voided', status: 'voided', reason: 'applicant_voided' },
  { outcome: 'task_creation_failed', status: 'voided', reason: 'task_creation_failed' },
  { outcome: 'row_has_pending_review', status: 'failed', reason: 'row_has_pending_review' },
] as const;

// 特徵值：掃描時看這兩個字串有沒有出現在不該有的地方。手機號碼用國際格式，email 用保留網域
const PHONE = '+886987654321';
const PHONE_LOCAL = '0987654321';
const EMAIL = 'feature-value-537@example.test';

const people = {
  adminA: { party: newUlid(), user: newUlid() },
  staffA: { party: newUlid(), user: newUlid() },
  viewerA: { party: newUlid(), user: newUlid() },
  adminB: { party: newUlid(), user: newUlid() },
  outsider: { party: newUlid(), user: newUlid() },
  operator: { party: newUlid(), user: newUlid() },
};

export function defineConsentSignRequestSuite(env: ConsentSignRequestEnv): void {
  const orgA = () => env.orgA;
  const orgB = () => env.orgB;

  // PGlite 版每個測試換新的資料庫，所以每個測試前都建一次帳號與成員。真實 PostgreSQL 版共用資料庫，用 ON CONFLICT 略過重複
  async function ensurePeople(): Promise<void> {
    await env.ownerRaw(async (q) => {
      const memberships: ReadonlyArray<[keyof typeof people, string, string]> = [
        ['adminA', orgA(), 'admin'],
        ['staffA', orgA(), 'staff'],
        ['viewerA', orgA(), 'viewer'],
        ['adminB', orgB(), 'admin'],
        ['operator', PLATFORM_ORG_ID, 'admin'],
      ];
      for (const [key, p] of Object.entries(people)) {
        await q(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [
          p.party,
          `${p.party.toLowerCase()}@example.com`,
          key,
        ]);
        await q(`INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [p.user, p.party]);
      }
      for (const [key, org, role] of memberships) {
        await q(
          `INSERT INTO control.org_memberships (id, org_id, user_id, role)
           SELECT $1, $2, $3, $4 WHERE NOT EXISTS (SELECT 1 FROM control.org_memberships WHERE org_id = $2 AND user_id = $3)`,
          [newUlid(), org, people[key].user, role],
        );
      }
    });
  }

  const as = <T>(orgId: string, partyId: string, fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId, partyId }, fn);
  const asAdminA = <T>(fn: (tx: OrgTx) => Promise<T>) => as(orgA(), people.adminA.party, fn);
  const asAdminB = <T>(fn: (tx: OrgTx) => Promise<T>) => as(orgB(), people.adminB.party, fn);

  interface SeedOptions {
    org?: string;
    contractId?: string | null;
    requestId?: string | null;
    rentalUnitId?: string | null;
    withContact?: boolean;
    matter?: string;
    holder?: string;
    verification?: string[];
  }

  /** 以 app_owner 建一個處理中的要求。預設綁一份新的合約，並附聯絡列。 */
  async function seedRequest(opts: SeedOptions = {}): Promise<{ id: string; org: string; contractId: string | null }> {
    const org = opts.org ?? orgA();
    const id = newUlid();
    let contractId: string | null = null;
    if (opts.contractId === undefined && opts.requestId === undefined) {
      contractId = newUlid();
    } else if (opts.contractId) {
      contractId = opts.contractId;
    }
    await env.owner(org, async (q) => {
      if (contractId !== null && opts.contractId === undefined) {
        await q(`INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)`, [contractId, org]);
      }
      await q(
        `INSERT INTO org.consent_sign_requests
           (id, org_id, created_by, contract_id, request_id, rental_unit_id, covered_row_no, covered_holder_masked, matter,
            template_version, signer_verification)
         VALUES ($1, $2, $3, $4, $5, $6, 2, $7, $8, 'v2', $9)`,
        [
          id,
          org,
          people.adminA.party,
          contractId,
          opts.requestId ?? null,
          opts.rentalUnitId ?? null,
          opts.holder ?? '王○明',
          opts.matter ?? 'lease',
          opts.verification ?? ['sms'],
        ],
      );
      if (opts.withContact ?? true) {
        await q(`INSERT INTO org.consent_sign_request_contacts (org_id, request_id, phone, email) VALUES ($1, $2, $3, $4)`, [
          org,
          id,
          PHONE,
          EMAIL,
        ]);
      }
    });
    return { id, org, contractId };
  }

  const requestRow = (org: string, id: string) =>
    env.owner(org, async (q) => (await q(`SELECT * FROM org.consent_sign_requests WHERE id = $1`, [id]))[0]);
  const contactCount = (org: string, id: string) =>
    env.owner(org, async (q) => Number((await q(`SELECT count(*)::int AS n FROM org.consent_sign_request_contacts WHERE request_id = $1`, [id]))[0].n));
  const end = (org: string, party: string, id: string, outcome: string) =>
    as(org, party, async (tx) => (await tx.query<Row>(`SELECT org.end_consent_sign_request($1, $2) AS r`, [id, outcome])).rows[0].r as string);
  const list = (org: string, party: string, contractId: string | null, requestId: string | null = null, unitId: string | null = null) =>
    as(org, party, async (tx) =>
      (await tx.query<Row>(`SELECT * FROM org.list_consent_sign_requests($1, $2, $3)`, [contractId, requestId, unitId])).rows,
    );

  const insertSql = `INSERT INTO org.consent_sign_requests
    (id, org_id, created_by, contract_id, request_id, rental_unit_id, covered_row_no, covered_holder_masked, matter, template_version,
     period_start, period_end, signer_verification, status, end_reason, ended_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'v2', $10, $11, $12, $13, $14, $15)`;
  interface RawInsert {
    contractId?: string | null;
    requestId?: string | null;
    unitId?: string | null;
    rowNo?: number;
    holder?: string;
    matter?: string;
    periodStart?: string | null;
    periodEnd?: string | null;
    verification?: string[];
    status?: string;
    reason?: string | null;
    endedAt?: string | null;
    org?: string;
  }
  async function rawInsert(r: RawInsert): Promise<void> {
    const org = r.org ?? orgA();
    await env.owner(org, (q) =>
      q(insertSql, [
        newUlid(),
        org,
        people.adminA.party,
        r.contractId ?? null,
        r.requestId ?? null,
        r.unitId ?? null,
        r.rowNo ?? 1,
        r.holder ?? '王○明',
        r.matter ?? 'lease',
        r.periodStart ?? null,
        r.periodEnd ?? null,
        r.verification ?? [],
        r.status ?? 'pending',
        r.reason ?? null,
        r.endedAt ?? null,
      ]),
    );
  }
  const newContract = async (org = orgA()) => {
    const id = newUlid();
    await env.owner(org, (q) => q(`INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)`, [id, org]));
    return id;
  };

  const beforeEachTest = async () => {
    await ensurePeople();
  };

  // ---------------------------------------------------------------------------
  describe('結構與 CHECK（以 app_owner 直接寫入，驗資料庫自己的守門）', () => {
    it('綁定目標恰有一種：合約，或委託申請加租賃單位', async () => {
      await beforeEachTest();
      const contract = await newContract();
      await expect(rawInsert({}), '兩種都不填').rejects.toThrow(/consent_sign_requests_one_binding/);
      await expect(rawInsert({ contractId: contract, requestId: newUlid(), unitId: newUlid() }), '兩種都填').rejects.toThrow(
        /consent_sign_requests_one_binding/,
      );
      await expect(rawInsert({ requestId: newUlid() }), '只有申請，沒有租賃單位').rejects.toThrow(/consent_sign_requests_one_binding/);
      await expect(rawInsert({ unitId: newUlid() }), '只有租賃單位').rejects.toThrow(/consent_sign_requests_one_binding/);
      await expect(rawInsert({ contractId: contract }), '合約').resolves.toBeUndefined();
      await expect(rawInsert({ requestId: newUlid(), unitId: newUlid() }), '申請加租賃單位').resolves.toBeUndefined();
    });

    it('綁定的編號必須是 ULID，合約必須是同一個組織的（複合外鍵）', async () => {
      await beforeEachTest();
      await expect(rawInsert({ contractId: 'not-a-ulid' })).rejects.toThrow(/consent_sign_requests_binding_ids|violates/);
      await expect(rawInsert({ requestId: 'x', unitId: newUlid() })).rejects.toThrow(/consent_sign_requests_binding_ids/);
      const contractOfB = await newContract(orgB());
      await expect(rawInsert({ contractId: contractOfB }), '別的組織的合約').rejects.toThrow(/foreign key/);
      await expect(rawInsert({ contractId: newUlid() }), '不存在的合約，錯誤與別的組織的合約相同').rejects.toThrow(/foreign key/);
    });

    it('同意事項、期間、驗證設定、遮罩姓名與列號的值受 CHECK 限制', async () => {
      await beforeEachTest();
      const c = () => newContract();
      await expect(rawInsert({ contractId: await c(), matter: 'sublease' }), '同意事項不在三種內').rejects.toThrow(/matter/);
      await expect(rawInsert({ contractId: await c(), periodStart: '2026-12-31', periodEnd: '2026-01-01' }), '結束日早於開始日').rejects.toThrow(
        /consent_sign_requests_period_order/,
      );
      await expect(rawInsert({ contractId: await c(), verification: ['voice'] }), '驗證方式不認得').rejects.toThrow(
        /consent_sign_requests_verification/,
      );
      await expect(rawInsert({ contractId: await c(), holder: '  ' }), '遮罩姓名是空白').rejects.toThrow(/covered_holder_masked/);
      await expect(rawInsert({ contractId: await c(), rowNo: 0 }), '列號小於 1').rejects.toThrow(/covered_row_no/);
      for (const matter of ['lease', 'management', 'master_lease']) {
        await expect(rawInsert({ contractId: await c(), matter, verification: ['sms', 'email'], periodStart: '2026-01-01', periodEnd: '2026-12-31' })).resolves.toBeUndefined();
      }
    });

    it('狀態與原因碼必須一致：處理中與已簽署沒有原因碼，其餘各狀態只收對應的原因碼', async () => {
      await beforeEachTest();
      const bad: Array<[string, string | null]> = [
        ['pending', 'expired'],
        ['signed', 'expired'],
        ['paper_chosen', 'expired'],
        ['paper_chosen', null],
        ['declined', 'do_not_contact'],
        ['expired', 'applicant_voided'],
        ['voided', 'provider_declined'],
        ['failed', 'applicant_voided'],
      ];
      for (const [status, reason] of bad) {
        await expect(
          rawInsert({ contractId: await newContract(), status, reason, endedAt: status === 'pending' ? null : '2026-12-01T00:00:00Z' }),
          `${status} + ${reason}`,
        ).rejects.toThrow(/consent_sign_requests_status_reason/);
      }
      await expect(rawInsert({ contractId: await newContract(), status: 'pending', endedAt: '2026-12-01T00:00:00Z' }), '處理中有結束時間').rejects.toThrow(
        /consent_sign_requests_status_reason/,
      );
      await expect(rawInsert({ contractId: await newContract(), status: 'signed', endedAt: null }), '已簽署沒有結束時間').rejects.toThrow(
        /consent_sign_requests_status_reason/,
      );
      await expect(rawInsert({ contractId: await newContract(), status: 'bogus' })).rejects.toThrow(/violates check constraint/);
    });

    it('聯絡表：手機號碼是國際格式，email 選填且要像 email，每個要求最多一列', async () => {
      await beforeEachTest();
      const { id, org } = await seedRequest({ withContact: false });
      const insert = (phone: string, email: string | null) =>
        env.owner(org, (q) => q(`INSERT INTO org.consent_sign_request_contacts (org_id, request_id, phone, email) VALUES ($1, $2, $3, $4)`, [org, id, phone, email]));
      await expect(insert('0987654321', null), '本地格式').rejects.toThrow(/phone/);
      await expect(insert('+886 987 654 321', null), '含空白').rejects.toThrow(/phone/);
      await expect(insert(PHONE, 'not-an-email')).rejects.toThrow(/email/);
      await expect(insert(PHONE, null)).resolves.toBeDefined();
      await expect(insert(PHONE, EMAIL), '同一個要求第二列').rejects.toThrow(/duplicate key|unique/);
    });

    it('聯絡列的外鍵含 org_id：不能掛在別的組織的要求上', async () => {
      await beforeEachTest();
      const { id } = await seedRequest({ withContact: false });
      await expect(
        env.owner(orgB(), (q) => q(`INSERT INTO org.consent_sign_request_contacts (org_id, request_id, phone) VALUES ($1, $2, $3)`, [orgB(), id, PHONE])),
      ).rejects.toThrow(/foreign key|不能再寫入聯絡資料/);
    });
  });

  // ---------------------------------------------------------------------------
  describe('權限：應用程式角色沒有直接權限', () => {
    it('要求表與聯絡表，app_rw 的讀、寫、刪、清空都被拒', async () => {
      await beforeEachTest();
      const { id } = await seedRequest();
      const statements = [
        `SELECT * FROM org.consent_sign_requests`,
        `INSERT INTO org.consent_sign_requests (id, org_id) VALUES ('${newUlid()}', '${orgA()}')`,
        `UPDATE org.consent_sign_requests SET status = 'signed' WHERE id = '${id}'`,
        `DELETE FROM org.consent_sign_requests`,
        `TRUNCATE org.consent_sign_requests`,
        `SELECT * FROM org.consent_sign_request_contacts`,
        `SELECT phone FROM org.consent_sign_request_contacts`,
        `INSERT INTO org.consent_sign_request_contacts (org_id, request_id, phone) VALUES ('${orgA()}', '${id}', '${PHONE}')`,
        `UPDATE org.consent_sign_request_contacts SET phone = phone`,
        `DELETE FROM org.consent_sign_request_contacts`,
        `TRUNCATE org.consent_sign_request_contacts`,
      ];
      for (const sql of statements) {
        await expect(asAdminA((tx) => tx.query(sql)), sql).rejects.toThrow(/permission denied/);
      }
      expect((await requestRow(orgA(), id)).status).toBe('pending');
      expect(await contactCount(orgA(), id)).toBe(1);
    });

    it('兩個函式只有 app_rw 能執行，PUBLIC 不能；都是定義者函式且固定 search_path', async () => {
      await beforeEachTest();
      const rows = await env.ownerRaw((q) =>
        q(
          `SELECT p.proname AS name, p.prosecdef AS secdef, coalesce(p.proconfig::text ~ 'search_path=', false) AS has_path,
                  has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
                  has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw_exec
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'org' AND p.proname IN ('end_consent_sign_request', 'list_consent_sign_requests') ORDER BY 1`,
        ),
      );
      expect(rows).toEqual([
        { name: 'end_consent_sign_request', secdef: true, has_path: true, public_exec: false, rw_exec: true },
        { name: 'list_consent_sign_requests', secdef: true, has_path: true, public_exec: false, rw_exec: true },
      ]);
      const triggers = await env.ownerRaw((q) =>
        q(
          `SELECT p.proname AS name, p.prosecdef AS secdef, has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'org' AND p.proname LIKE 'consent_sign_requests_%' ORDER BY 1`,
        ),
      );
      expect(triggers.length).toBe(2);
      expect(triggers.filter((t) => t.public_exec)).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  describe('狀態轉移與聯絡資料的刪除', () => {
    it.each(ENDINGS)('結果 $outcome：狀態是 $status，原因碼固定，同一個交易內聯絡列刪除', async ({ outcome, status, reason }) => {
      await beforeEachTest();
      const { id } = await seedRequest();
      expect(await contactCount(orgA(), id)).toBe(1);
      expect(await end(orgA(), people.adminA.party, id, outcome)).toBe('ended');
      const row = await requestRow(orgA(), id);
      expect({ status: row.status, end_reason: row.end_reason }).toEqual({ status, end_reason: reason });
      expect(row.ended_at).toBeTruthy();
      expect(await contactCount(orgA(), id), '聯絡列已刪除').toBe(0);
    });

    it('結束狀態不能轉回，也不能換成另一個結束狀態，重複呼叫不改任何列', async () => {
      await beforeEachTest();
      const { id } = await seedRequest();
      expect(await end(orgA(), people.adminA.party, id, 'signed')).toBe('ended');
      const before = await requestRow(orgA(), id);
      for (const { outcome } of ENDINGS) {
        expect(await end(orgA(), people.adminA.party, id, outcome), outcome).toBe('not_pending');
      }
      expect(await requestRow(orgA(), id)).toEqual(before);
    });

    it('直接 UPDATE 也被觸發器擋下：結束狀態轉回處理中、換成另一個結束狀態、改原因碼', async () => {
      await beforeEachTest();
      const { id } = await seedRequest();
      expect(await end(orgA(), people.adminA.party, id, 'provider_declined')).toBe('ended');
      const updates = [
        `UPDATE org.consent_sign_requests SET status = 'pending', end_reason = NULL, ended_at = NULL WHERE id = $1`,
        `UPDATE org.consent_sign_requests SET status = 'signed', end_reason = NULL WHERE id = $1`,
        `UPDATE org.consent_sign_requests SET status = 'expired', end_reason = 'expired' WHERE id = $1`,
        `UPDATE org.consent_sign_requests SET ended_at = now() + interval '1 day' WHERE id = $1`,
      ];
      for (const sql of updates) {
        await expect(env.owner(orgA(), (q) => q(sql, [id])), sql).rejects.toThrow(/狀態不能再變更/);
      }
      expect((await requestRow(orgA(), id)).status).toBe('declined');
    });

    it('直接 UPDATE 把處理中改成結束狀態，觸發器也刪聯絡列（後續票的函式也受保障）', async () => {
      await beforeEachTest();
      const { id } = await seedRequest();
      await env.owner(orgA(), (q) =>
        q(`UPDATE org.consent_sign_requests SET status = 'expired', end_reason = 'expired', ended_at = now() WHERE id = $1`, [id]),
      );
      expect(await contactCount(orgA(), id)).toBe(0);
    });

    it('沒有對應組織脈絡時結束要求被擋下，聯絡列不會被靜默留下', async () => {
      await beforeEachTest();
      const { id } = await seedRequest();
      const endSql = `UPDATE org.consent_sign_requests SET status = 'expired', end_reason = 'expired', ended_at = now() WHERE id = $1`;
      // 脈絡是別的組織：RLS 讓更新看不到列，更新 0 列，聯絡列保留
      await env.owner(orgB(), (q) => q(endSql, [id]));
      expect((await requestRow(orgA(), id)).status).toBe('pending');
      // 脈絡與列的組織相同才能結束，結束時聯絡列一定被刪
      await env.owner(orgA(), (q) => q(endSql, [id]));
      expect(await contactCount(orgA(), id)).toBe(0);
    });

    it('要求已結束後，不能再寫入聯絡列', async () => {
      await beforeEachTest();
      const { id } = await seedRequest({ withContact: false });
      await end(orgA(), people.adminA.party, id, 'provider_declined');
      await expect(
        env.owner(orgA(), (q) => q(`INSERT INTO org.consent_sign_request_contacts (org_id, request_id, phone) VALUES ($1, $2, $3)`, [orgA(), id, PHONE])),
      ).rejects.toThrow(/已結束/);
      expect(await contactCount(orgA(), id)).toBe(0);
    });

    it('要求已結束後，兩項確認的時間不能再改', async () => {
      await beforeEachTest();
      const { id } = await seedRequest();
      await env.owner(orgA(), (q) => q(`UPDATE org.consent_sign_requests SET privacy_consented_at = now(), e_form_consented_at = now() WHERE id = $1`, [id]));
      await end(orgA(), people.adminA.party, id, 'signed');
      await expect(
        env.owner(orgA(), (q) => q(`UPDATE org.consent_sign_requests SET e_form_consented_at = now() + interval '1 day' WHERE id = $1`, [id])),
      ).rejects.toThrow(/兩項確認的時間不能再改/);
    });

    it('處理中的要求能更新連結與確認時間的欄位，聯絡列保留', async () => {
      await beforeEachTest();
      const { id } = await seedRequest();
      await env.owner(orgA(), (q) =>
        q(
          `UPDATE org.consent_sign_requests SET link_code_sha256 = repeat('a', 64), link_version = 2, link_expires_at = now() + interval '2 days',
                  privacy_consented_at = now(), e_form_consented_at = now() WHERE id = $1`,
          [id],
        ),
      );
      const row = await requestRow(orgA(), id);
      expect(row.link_version).toBe(2);
      expect(row.status).toBe('pending');
      expect(await contactCount(orgA(), id)).toBe(1);
    });

    it('建立時的欄位（綁定、涵蓋的列、遮罩姓名、同意事項、驗證設定）不能改', async () => {
      await beforeEachTest();
      const { id } = await seedRequest();
      for (const set of [
        `covered_holder_masked = '李○華'`,
        `covered_row_no = 3`,
        `matter = 'management'`,
        `signer_verification = ARRAY['email']`,
        `template_version = 'v3'`,
        `contract_id = NULL, request_id = '${newUlid()}', rental_unit_id = '${newUlid()}'`,
      ]) {
        await expect(env.owner(orgA(), (q) => q(`UPDATE org.consent_sign_requests SET ${set} WHERE id = $1`, [id])), set).rejects.toThrow(
          /建立時的欄位不能修改/,
        );
      }
    });

    it('交易還原時，狀態與聯絡列都保留', async () => {
      await beforeEachTest();
      const { id } = await seedRequest();
      await expect(
        asAdminA(async (tx) => {
          expect((await tx.query<Row>(`SELECT org.end_consent_sign_request($1, 'expired') AS r`, [id])).rows[0].r).toBe('ended');
          throw new Error('rollback-on-purpose');
        }),
      ).rejects.toThrow('rollback-on-purpose');
      expect((await requestRow(orgA(), id)).status).toBe('pending');
      expect(await contactCount(orgA(), id), '聯絡列保留').toBe(1);
    });

    it('不認得的結果、不合規的編號、沒有組織脈絡：丟錯，不改任何列', async () => {
      await beforeEachTest();
      const { id } = await seedRequest();
      await expect(end(orgA(), people.adminA.party, id, 'pending')).rejects.toThrow(/不認得的結束結果/);
      await expect(end(orgA(), people.adminA.party, id, 'void')).rejects.toThrow(/不認得的結束結果/);
      await expect(end(orgA(), people.adminA.party, id, "signed'; --")).rejects.toThrow(/不認得的結束結果/);
      await expect(end(orgA(), people.adminA.party, 'not-a-ulid', 'signed')).rejects.toThrow(/ULID/);
      await expect(
        env.withTx({ kind: 'control' }, (tx) => tx.query(`SELECT org.end_consent_sign_request($1, 'signed')`, [id])),
      ).rejects.toThrow(/組織脈絡/);
      expect((await requestRow(orgA(), id)).status).toBe('pending');
      expect(await contactCount(orgA(), id)).toBe(1);
    });

    it('別的組織呼叫：回 not_found，與不存在的編號逐位元相同，要求與聯絡列都不動', async () => {
      await beforeEachTest();
      const { id } = await seedRequest();
      const foreign = await end(orgB(), people.adminB.party, id, 'signed');
      const missing = await end(orgB(), people.adminB.party, newUlid(), 'signed');
      expect(foreign).toBe('not_found');
      expect(foreign).toBe(missing);
      expect((await requestRow(orgA(), id)).status).toBe('pending');
      expect(await contactCount(orgA(), id)).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  describe('讀取函式', () => {
    it('依合約列出，欄位只有六個，依建立時間排序，不回手機號碼、email 與連結資料', async () => {
      await beforeEachTest();
      const first = await seedRequest();
      const second = await seedRequest({ contractId: first.contractId, holder: '李○華' });
      await env.owner(orgA(), (q) =>
        q(`UPDATE org.consent_sign_requests SET link_code_sha256 = repeat('b', 64), link_expires_at = '2026-12-31T00:00:00Z' WHERE id = $1`, [first.id]),
      );
      const rows = await list(orgA(), people.adminA.party, first.contractId);
      expect(rows.map((r) => r.sign_request_id).sort()).toEqual([first.id, second.id].sort());
      for (const r of rows) {
        expect(Object.keys(r).sort()).toEqual(['created_at', 'end_reason', 'holder_masked', 'link_expires_at', 'sign_request_id', 'status']);
        expect(r.status).toBe('pending');
        expect(r.end_reason).toBeNull();
      }
      const withLink = rows.find((r) => r.sign_request_id === first.id)!;
      expect(withLink.holder_masked).toBe('王○明');
      expect(new Date(withLink.link_expires_at).toISOString()).toBe('2026-12-31T00:00:00.000Z');
      const text = JSON.stringify(rows);
      for (const secret of [PHONE, PHONE_LOCAL, EMAIL, 'bbbbbbbb']) expect(text).not.toContain(secret);
    });

    it('依委託申請加租賃單位列出，與合約的要求分開', async () => {
      await beforeEachTest();
      const requestId = newUlid();
      const unitId = newUlid();
      const a = await seedRequest({ contractId: null, requestId, rentalUnitId: unitId });
      await seedRequest({ contractId: null, requestId, rentalUnitId: newUlid() });
      const byContract = await seedRequest();
      expect((await list(orgA(), people.adminA.party, null, requestId, unitId)).map((r) => r.sign_request_id)).toEqual([a.id]);
      expect((await list(orgA(), people.adminA.party, byContract.contractId)).map((r) => r.sign_request_id)).toEqual([byContract.id]);
    });

    it('結束後回結束狀態與原因碼', async () => {
      await beforeEachTest();
      const { id, contractId } = await seedRequest();
      await end(orgA(), people.adminA.party, id, 'do_not_contact');
      expect(await list(orgA(), people.adminA.party, contractId)).toMatchObject([{ sign_request_id: id, status: 'paper_chosen', end_reason: 'do_not_contact' }]);
    });

    it('管理員、業務人員、唯讀成員都能讀', async () => {
      await beforeEachTest();
      const { id, contractId } = await seedRequest();
      for (const party of [people.adminA.party, people.staffA.party, people.viewerA.party]) {
        expect((await list(orgA(), party, contractId)).map((r) => r.sign_request_id)).toEqual([id]);
      }
    });

    it('別的組織讀不到：與不存在的綁定目標都是零列', async () => {
      await beforeEachTest();
      const { contractId } = await seedRequest();
      expect(await list(orgB(), people.adminB.party, contractId)).toEqual([]);
      expect(await list(orgB(), people.adminB.party, newUlid())).toEqual([]);
      expect(await list(orgB(), people.adminB.party, null, newUlid(), newUlid())).toEqual([]);
    });

    it('非成員與營運者脈絡被拒', async () => {
      await beforeEachTest();
      const { contractId } = await seedRequest();
      // 走過 withTx 的確認，測資料庫函式自己也會擋
      await expect(
        env.withTx({ kind: 'org', orgId: orgA(), partyId: people.outsider.party, ...PAST_MEMBERSHIP_CHECK }, (tx) =>
          tx.query(`SELECT * FROM org.list_consent_sign_requests($1, NULL, NULL)`, [contractId]),
        ),
      ).rejects.toThrow(/只有組織成員/);
      await expect(
        env.withTx({ kind: 'operator', operatorId: people.operator.user, orgId: orgA(), ticketId: 'desk:test' }, (tx) =>
          (tx as OrgTx).query(`SELECT * FROM org.list_consent_sign_requests($1, NULL, NULL)`, [contractId]),
        ),
      ).rejects.toThrow(/只有組織成員/);
      await expect(env.withTx({ kind: 'org', orgId: orgA() }, (tx) => tx.query(`SELECT * FROM org.list_consent_sign_requests($1, NULL, NULL)`, [contractId]))).rejects.toThrow(
        /只有組織成員/,
      );
    });

    it('綁定目標必須恰有一種，編號必須是 ULID', async () => {
      await beforeEachTest();
      const party = people.adminA.party;
      await expect(list(orgA(), party, null)).rejects.toThrow(/綁定目標/);
      await expect(list(orgA(), party, newUlid(), newUlid(), newUlid())).rejects.toThrow(/綁定目標/);
      await expect(list(orgA(), party, newUlid(), newUlid(), null)).rejects.toThrow(/綁定目標/);
      await expect(list(orgA(), party, null, newUlid(), null)).rejects.toThrow(/綁定目標/);
      await expect(list(orgA(), party, 'bad')).rejects.toThrow(/ULID/);
      await expect(list(orgA(), party, null, 'bad', newUlid())).rejects.toThrow(/ULID/);
    });
  });

  // ---------------------------------------------------------------------------
  describe('個資：簽署人表、要求表與稽核事件查不到手機號碼與 email（特徵值掃描）', () => {
    it('要求處理中與結束後，特徵值只出現在聯絡表，結束後連聯絡表也沒有', async () => {
      await beforeEachTest();
      const { id, org, contractId } = await seedRequest();
      // 一位簽署人與一筆稽核事件，與要求同組織：掃描要涵蓋它們
      await as(org, people.adminA.party, async (tx) => {
        const taskId = newUlid();
        await tx.query(
          `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $3, 'contract', $4)`,
          [taskId, org, `ref-${taskId}`, contractId],
        );
        await tx.query(
          `INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email) VALUES ($1, $2, $3, 0, 'co_owner', '王○明', $4)`,
          [newUlid(), org, taskId, 'alias-537@signers.invalid'],
        );
      });

      const scan = async () => {
        const hits: string[] = [];
        // app_rw 看得到的表：簽署人表、稽核事件
        const signers = (await asAdminA((tx) => tx.query<Row>(`SELECT to_jsonb(s)::text AS t FROM org.signers s`))).rows;
        const events = (await asAdminA((tx) => tx.query<Row>(`SELECT to_jsonb(e)::text AS t FROM audit.events e`))).rows;
        for (const r of [...signers.map((x) => ['org.signers', x.t]), ...events.map((x) => ['audit.events', x.t])]) {
          for (const secret of [PHONE, PHONE_LOCAL, EMAIL]) if (String(r[1]).includes(secret)) hits.push(`${r[0]} 含 ${secret}`);
        }
        // org schema 的其他表（用 app_owner 讀，不含聯絡表）
        const tables = await env.owner(org, async (q) =>
          (await q(`SELECT tablename FROM pg_tables WHERE schemaname = 'org' AND tablename <> 'consent_sign_request_contacts' ORDER BY 1`)).map((x) => x.tablename as string),
        );
        for (const table of tables) {
          const rows = await env.owner(org, (q) => q(`SELECT to_jsonb(t)::text AS t FROM org.${table} t`));
          for (const r of rows) for (const secret of [PHONE, PHONE_LOCAL, EMAIL]) if (String(r.t).includes(secret)) hits.push(`org.${table} 含 ${secret}`);
        }
        return hits;
      };

      expect(await scan(), '處理中').toEqual([]);
      // 聯絡表在這個時候確實有特徵值，掃描方法才有意義
      const contact = await env.owner(org, (q) => q(`SELECT phone, email FROM org.consent_sign_request_contacts WHERE request_id = $1`, [id]));
      expect(contact).toEqual([{ phone: PHONE, email: EMAIL }]);

      expect(await end(org, people.adminA.party, id, 'signed')).toBe('ended');
      expect(await scan(), '結束後').toEqual([]);
      expect(await contactCount(org, id)).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  describe('組織隔離（行為）', () => {
    it('兩個組織各有一份要求，各自只讀得到、只結束得了自己的', async () => {
      await beforeEachTest();
      const a = await seedRequest({ org: orgA() });
      const b = await seedRequest({ org: orgB() });
      expect((await list(orgA(), people.adminA.party, a.contractId)).map((r) => r.sign_request_id)).toEqual([a.id]);
      expect((await list(orgB(), people.adminB.party, b.contractId)).map((r) => r.sign_request_id)).toEqual([b.id]);
      expect(await end(orgB(), people.adminB.party, a.id, 'signed')).toBe('not_found');
      expect(await end(orgA(), people.adminA.party, b.id, 'signed')).toBe('not_found');
      expect(await end(orgB(), people.adminB.party, b.id, 'signed')).toBe('ended');
      expect((await requestRow(orgA(), a.id)).status).toBe('pending');
      expect(await contactCount(orgA(), a.id)).toBe(1);
      expect(await contactCount(orgB(), b.id)).toBe(0);
    });

    it('app_rw 在自己的脈絡裡也讀不到別人的列（RLS 對 app_owner 的直接查詢一樣生效）', async () => {
      await beforeEachTest();
      const a = await seedRequest({ org: orgA() });
      const seenByB = await env.owner(orgB(), (q) => q(`SELECT id FROM org.consent_sign_requests WHERE id = $1`, [a.id]));
      expect(seenByB).toEqual([]);
      const contactsSeenByB = await env.owner(orgB(), (q) => q(`SELECT 1 FROM org.consent_sign_request_contacts WHERE request_id = $1`, [a.id]));
      expect(contactsSeenByB).toEqual([]);
      await expect(asAdminB((tx) => tx.query(`SELECT 1`))).resolves.toBeDefined();
    });
  });
}
