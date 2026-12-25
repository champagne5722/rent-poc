import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withCaseMemberTx } from '@/lib/case-store';
import { createContractSubscriber } from '@/lib/contract-signing';
import { createLocalFileStore } from '@/lib/file-store/local-file-store';
import { useTxDriver as installTxDriver } from '@/lib/pg/database';
import { pgDriver } from '@/lib/pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '@/lib/pg/pg-database-kit';
import { newUlid } from '@/lib/pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '@/lib/pg/with-tx';
import { createMockProvider } from '@/lib/signing-module/mock-adapter';
import { createSigningModule } from '@/lib/signing-module/module';
import type { SignableDocument, Signer, SigningProvider } from '@/lib/signing-module/provider';
import type { SigningDb } from '@/lib/signing-module/db';
import { CONTRACT_SENDING_SQLSTATE } from '../contract-sending';
import { withPayeeAccount } from './payee-account';
import { getMandateItems } from '../mandate-schedule/repository';
import { getContract, getContractCaseId, setReviewDelivery } from './repository';
import { getAssignments } from '../practitioner-assignment/repository';
import { assertContentUnchanged, contentKey } from './send-content';
import { describeSendingGuard } from './sending-guard-suite';

// 送簽處理中不得改草稿，真實 PostgreSQL 版（#1589）。只在有 TEST_DATABASE_URL 時執行。
// PGlite 只有一條連線，測不出列鎖。這裡讓改草稿的交易和送簽的兩個交易真的同時進行，兩種先後都測。

const adminUrl = process.env.TEST_DATABASE_URL;

async function openDatabase(poolMax: number) {
  const dbh = await createPgTestDatabase(adminUrl!, poolMax);
  const withTx = createWithTx(pgDriver(dbh.pool));
  return {
    dbh,
    withTx,
    async createOrg() {
      const id = newUlid();
      await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A')`, [id]);
      return id;
    },
    async createParty() {
      const id = newUlid();
      await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '測試')`, [id, `${id.toLowerCase()}@example.com`]);
      return id;
    },
    async createCaseOf(orgId: string, kind: 'lease' | 'management') {
      const caseId = newUlid();
      await withTx({ kind: 'org', orgId }, (tx) =>
        tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, $3, 'draft', $4, '測試')`, [caseId, orgId, kind, kind === 'lease' ? 'self_managed' : null]),
      );
      return caseId;
    },
  };
}

if (!adminUrl) {
  describe.skip('送簽處理中不得改草稿：真實 PostgreSQL', () => {});
} else {
  describeSendingGuard('送簽處理中不得改草稿（真實 PostgreSQL）', async () => {
    const env = await openDatabase(2);
    return {
      withTx: env.withTx,
      createOrg: env.createOrg,
      createCase: async (orgId) => ({ caseId: await env.createCaseOf(orgId, 'lease'), partyId: await env.createParty() }),
      close: () => env.dbh.close(),
    };
  });
}

describe.skipIf(!adminUrl)('送簽與改草稿同時進行（真實 PostgreSQL）', () => {
  let env: Awaited<ReturnType<typeof openDatabase>>;
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  let dataDir: string;
  let org: string;
  let party: string;

  beforeAll(async () => {
    env = await openDatabase(8);
    ({ dbh, withTx } = env);
    installTxDriver(pgDriver(dbh.pool)); // withCaseMemberTx 用應用程式的入口
    org = await env.createOrg();
    party = await env.createParty();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sending-guard-pg-'));
  }, 120_000);
  afterAll(async () => {
    installTxDriver(undefined);
    await dbh?.close();
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });
  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));

  const run = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: org, partyId: party }, fn);
  const FIELDS = { landlordName: '林房東', landlordEmail: 'l@example.com', tenantName: '王租客', tenantEmail: 't@example.com', rent: 20000, paymentTerms: { transferAccountMasked: '****7890' } };
  const signers: Signer[] = [
    { role: 'party_b', name: '王租客', email: 't@example.com', signatureFields: [] },
    { role: 'party_a', name: '林房東', email: 'l@example.com', signatureFields: [] },
  ];
  const document: SignableDocument = { fileName: 'x', pdf: new Uint8Array([37, 80, 68, 70]), pageSize: { width: 1, height: 1 } };
  const blocked = { code: CONTRACT_SENDING_SQLSTATE };
  const contentChanged = { status: 409, code: 'content_changed' };

  function signal() {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, opened };
  }

  type Kind = 'lease' | 'management';
  /** 草稿有這種契約會印的全部資料。收款帳號只印在租賃契約，委託標的清單只印在委託管理契約。 */
  async function newDraft(kind: Kind = 'lease', inCase?: string): Promise<string> {
    const id = newUlid();
    const caseId = inCase ?? (await env.createCaseOf(org, kind));
    await run((tx) => tx.query('INSERT INTO org.contracts (id, org_id, case_id, contract_type, fields) VALUES ($1, $2, $3, $4, $5::jsonb)', [id, org, caseId, kind, JSON.stringify(FIELDS)]));
    await run((tx) => tx.query('INSERT INTO org.contract_payee_accounts (id, org_id, contract_id, account_number) VALUES ($1, $2, $3, $4)', [newUlid(), org, id, '123-456-7890']));
    await run((tx) => tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id) VALUES ($1, $2, $3, $4, 'practitioner', 'test.practitioner', 'e', 'm')`, [newUlid(), org, caseId, party]));
    if (kind === 'management') {
      // 清單的租賃單位要有整套登記資料。這裡只測鎖，所以由管理者關掉外鍵檢查，直接放一列
      await dbh.owner.query('BEGIN');
      await dbh.owner.query('SET LOCAL session_replication_role = replica');
      await dbh.owner.query(
        `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id) VALUES ($1, $2, $3, 0, $4, '物件', '地址', '["listing"]'::jsonb, $5)`,
        [newUlid(), org, id, newUlid(), newUlid()],
      );
      await dbh.owner.query('COMMIT');
    }
    await run((tx) => setReviewDelivery(tx, id, '2026-01-01'));
    return id;
  }
  /** 產生 PDF 那一刻的內容。 */
  const printedOf = (id: string) =>
    run(async (tx) =>
      contentKey({ contract: await withPayeeAccount(tx, (await getContract(tx, id))!), caseId: await getContractCaseId(tx, id), mandateItems: await getMandateItems(tx, id), assignments: await getAssignments(tx, id) }),
    );

  /** 送簽，服務商用替身。during 在服務商建立任務的期間執行；db 可換掉開交易的方式。 */
  async function startSend(id: string, options: { during?: () => Promise<void>; verify?: (tx: OrgTx, check: () => Promise<void>) => Promise<void>; inOrg?: SigningDb['inOrg'] } = {}) {
    const taskRef = newUlid();
    const voided: string[] = [];
    let created = 0;
    const provider: SigningProvider = {
      ...createMockProvider(),
      id: 'dottedsign',
      mode: 'live',
      unsupported: {},
      createTask: async () => {
        created += 1;
        await options.during?.();
        return { taskRef };
      },
      voidTask: async (ref) => void voided.push(ref),
    };
    const signing = createSigningModule({
      provider,
      subscribers: { contract: createContractSubscriber() },
      files: createLocalFileStore(dataDir),
      db: { requestOrg: async () => ({ kind: 'org', orgId: org }), inOrg: options.inOrg ?? ((ctx, fn) => withTx(ctx, fn)), inControl: (fn) => withTx({ kind: 'control' }, fn) },
    });
    const printed = await printedOf(id);
    const check = (tx: OrgTx) => assertContentUnchanged(tx, id, printed);
    const result = signing.send({ type: 'contract', id }, document, signers, { verifyInTx: (tx) => (options.verify ? options.verify(tx, () => check(tx)) : check(tx)) });
    result.catch(() => {}); // 斷言之前就失敗時，不當成沒人處理的例外
    return { result, taskRef, voided, created: () => created };
  }

  const stateOf = async (id: string) => {
    const { rows } = await run((tx) =>
      tx.query<{ status: string; rent: number; outbox: string | null }>(
        `SELECT c.status, (c.fields ->> 'rent')::int AS rent, (SELECT o.status FROM org.outbox o WHERE o.subject_id = c.id ORDER BY o.id DESC LIMIT 1) AS outbox FROM org.contracts c WHERE c.id = $1`,
        [id],
      ),
    );
    return rows[0];
  };
  const changeRent = (tx: OrgTx, id: string) => tx.query(`UPDATE org.contracts SET fields = jsonb_set(fields, '{rent}', '88000') WHERE id = $1`, [id]);
  const CHANGES: [string, (tx: OrgTx, id: string) => Promise<unknown>, Kind?][] = [
    ['契約欄位', changeRent],
    ['簽名框', (tx, id) => tx.query(`UPDATE org.contracts SET signature_fields = '[{"id":"moved"}]'::jsonb WHERE id = $1`, [id])],
    ['收款帳號', (tx, id) => tx.query(`UPDATE org.contract_payee_accounts SET account_number = '999-999' WHERE contract_id = $1`, [id])],
    ['刪除收款帳號', (tx, id) => tx.query('DELETE FROM org.contract_payee_accounts WHERE contract_id = $1', [id])],
    ['刪除委託標的', (tx, id) => tx.query('DELETE FROM org.contract_mandate_items WHERE contract_id = $1', [id]), 'management'],
    ['簽章席位', (tx, id) => tx.query(`DELETE FROM org.case_members WHERE slot IS NOT NULL AND case_id = (SELECT case_id FROM org.contracts WHERE id = $1)`, [id])],
  ];
  const DELETE_DRAFT: (typeof CHANGES)[number] = ['刪除草稿', (tx, id) => tx.query('DELETE FROM org.contracts WHERE id = $1', [id])];

  /** 等到有連線卡在列鎖。有的案例在交易的 callback 內呼叫它：要在送簽持有鎖的時候確認另一方真的在等，所以刻意停在交易裡。 */
  const waitForLockWaiter = () =>
    vi.waitFor(
      async () => {
        const { rows } = await dbh.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        expect(rows[0].n).toBeGreaterThan(0);
      },
      { timeout: 5000 },
    );

  it('建立任務的期間改內容：改的一方被擋下，送簽成立，內容不變', async () => {
    const id = await newDraft();
    let edit: unknown;
    const send = await startSend(id, { during: async () => void (edit = await run((tx) => changeRent(tx, id)).catch((e: unknown) => e)) });
    await send.result;
    expect(edit).toMatchObject(blocked);
    expect(send.voided).toEqual([]);
    expect(await stateOf(id)).toEqual({ status: 'awaiting_tenant', rent: 20000, outbox: 'done' });
  });

  it.each(CHANGES)('改%s的交易先寫、還沒提交，送簽才開始：送簽等它提交，看到改動，不建立任務', async (label, change, kind) => {
    const id = await newDraft(kind);
    const written = signal();
    const commit = signal();
    const edit = run(async (tx) => {
      await change(tx, id);
      written.open();
      await commit.opened;
    });
    await written.opened;
    const send = await startSend(id); // 這裡讀到的還是改動之前的內容，和產生 PDF 時相同
    await waitForLockWaiter();
    commit.open();
    await edit;
    await expect(send.result).rejects.toMatchObject(contentChanged);
    expect(send.created()).toBe(0);
    expect(await stateOf(id)).toMatchObject({ status: 'draft', outbox: null });
    // 之後能再送一次。改過契約欄位的，交付日已清空，要重新過審閱期，這裡不送
    if (label === '契約欄位') return;
    await (await startSend(id)).result;
    expect(await stateOf(id)).toMatchObject({ status: 'awaiting_tenant', outbox: 'done' });
  });

  it('改的交易先開始，送簽的第一個交易提交之後才寫：被擋下', async () => {
    const id = await newDraft();
    const begun = signal();
    const write = signal();
    const edit = run(async (tx) => {
      await getContract(tx, id); // 快照在送簽之前
      begun.open();
      await write.opened;
      await changeRent(tx, id);
    });
    edit.catch(() => {});
    await begun.opened;
    const send = await startSend(id, {
      during: async () => {
        write.open();
        await edit.catch(() => {});
      },
    });
    await send.result;
    await expect(edit).rejects.toMatchObject(blocked);
    expect(await stateOf(id)).toEqual({ status: 'awaiting_tenant', rent: 20000, outbox: 'done' });
  });

  it.each([
    ...[...CHANGES, DELETE_DRAFT].map(([label, change, kind]) => [label, '第一個', change, kind] as const),
    ...[...CHANGES, DELETE_DRAFT].map(([label, change, kind]) => [label, '第二個', change, kind] as const),
  ])('改%s，在送簽的%s交易持有鎖的時候開始：等到它提交，然後被擋下，簽的和留存的相同', async (_, which, change, kind) => {
    const id = await newDraft(kind);
    const before = await printedOf(id);
    // 在送簽的交易之外等訊號再開始：withTx 不得巢狀
    const locked = signal();
    const edit = locked.opened.then(() => run((tx) => change(tx, id)));
    edit.catch(() => {});
    let nth = 0;
    const send = await startSend(id, {
      verify: async (_tx, check) => {
        await check();
        nth += 1;
        if (nth !== (which === '第一個' ? 1 : 2)) return;
        // 合約已經鎖住。改的一方在這時開始，必須卡在鎖上
        locked.open();
        await waitForLockWaiter();
      },
      during: async () => void (which === '第一個' && (await edit.catch(() => {}))),
    });
    await send.result;
    // 送簽已經完成時，合約本身由原本的凍結規則擋（42501），其他資料由送簽處理中的規則擋
    await expect(edit).rejects.toMatchObject({ code: expect.stringMatching(which === '第一個' ? /^CS001$/ : /^(CS001|42501)$/) });
    expect(send.voided).toEqual([]);
    expect(await stateOf(id)).toEqual({ status: 'awaiting_tenant', rent: 20000, outbox: 'done' });
    // 只有狀態變了，印進契約的資料都沒有變
    expect(await printedOf(id)).toBe(before);
  });

  it('委託人從自己的組織寫（withCaseMemberTx）：看得到業者組織的 outbox，建立任務的期間被擋下', async () => {
    const caseId = await env.createCaseOf(org, 'management');
    const id = await newDraft('management', caseId);
    const mandator = await env.createParty();
    await run((tx) => tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'mandator')`, [newUlid(), org, caseId, mandator]));
    const write = () =>
      withCaseMemberTx({ kind: 'party', userId: newUlid(), partyId: mandator, requestId: 't' }, { caseId, action: 'management.fill_mandator_contact' }, (tx) =>
        tx.query(`UPDATE org.contracts SET fields = jsonb_set(fields, '{mandatorContact}', '{"phone":"02-2345-6789"}') WHERE id = $1 RETURNING id`, [id]),
      );
    let during: unknown;
    const send = await startSend(id, { during: async () => void (during = await write().catch((e: unknown) => e)) });
    await send.result.catch(() => {});
    expect(send.created()).toBe(1);
    expect(during).toMatchObject(blocked);
  });

  it('提交的回應沒收到、交易其實還在提交：等到結果確定，送簽成立，不撤回', async () => {
    const id = await newDraft();
    const release = signal();
    let calls = 0;
    let late: Promise<unknown> | undefined;
    const send = await startSend(id, {
      inOrg: (ctx, fn) => {
        calls += 1;
        if (calls !== 2) return withTx(ctx, fn);
        // 第 2 次是寫回結果：呼叫端先收到中斷，交易在背景晚一點才提交
        return new Promise((_, reject) => {
          late = withTx(ctx, async (tx) => {
            const value = await fn(tx);
            reject(new Error('連線中斷'));
            await release.opened;
            return value;
          });
          late.catch(reject);
        });
      },
    });
    await waitForLockWaiter(); // 確認結果的一方卡在 outbox 列的鎖上
    release.open();
    await send.result;
    await late;
    expect(send.voided).toEqual([]);
    expect(await stateOf(id)).toEqual({ status: 'awaiting_tenant', rent: 20000, outbox: 'done' });
  });
});
