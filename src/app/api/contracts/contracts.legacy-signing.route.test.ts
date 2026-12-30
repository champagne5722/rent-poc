import fs, { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite, type PGliteInterface } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { useTxDriver as installTxDriver, withTx } from '@/lib/pg/test-tx';
import { pgliteDriver } from '@/lib/pg/drivers';
import { migrate } from '@/lib/pg/migrate';
import { actAs, nextAnchorKey, setupRouteDb } from '@/lib/pg/route-test-kit';
import { MIGRATIONS_DIR } from '@/lib/pg/test-harness';
import { newUlid } from '@/lib/pg/ulid';
import { taipeiDateOf } from '@/lib/review-period';
import type { Signer } from '@/lib/signing-module/provider';
import { contractSubject, signing } from '@/lib/signing-module';
import { POST as postReceipt } from '../cases/[id]/receipts/route';
import { POST as advanceContract } from '../mock/advance/route';
import { POST as postPaymentAccount } from '../payment-accounts/route';
import { POST as createProperty } from '../properties/route';
import { PUT as putContract } from './[id]/route';
import { POST as send } from './[id]/send/route';
import { DELIVERED_LONG_AGO, deliverDraft } from './review-delivery-test-kit';
import { POST as createContract } from './route';

// #1793：升級。舊程式簽完的模擬合約沒有個別的簽署事件，套上 migration 0622 之後，有可靠依據的要能繼續登錄入帳，沒有的照樣擋下。
//
// 舊資料是真的舊程式建的，不是照推論放的：legacy-mock-signing.fixture.json 由移除這個功能以前的 commit 3381e906 執行這個檔的第一段匯出。
// 重做：在那個 commit 的 worktree 放這個檔，執行 LEGACY_SIGNING_OUT=<輸出檔> npm test -- <這個檔>。
// 匯出的是那次多出來的列，不含稽核鏈、案件紀錄的歷次版本與寄信紀錄（入帳與簽署都不讀）。

vi.mock('@/lib/db', async (importOriginal) => {
  const osMod = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'legacy-signing-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

const FIXTURE = new URL('./legacy-mock-signing.fixture.json', import.meta.url);
const OUT = process.env.LEGACY_SIGNING_OUT;
const SKIPPED = ['control.schema_migrations', 'audit.events', 'audit.chain_heads', 'org.case_record_versions', 'org.notification_emails'];

type Row = Record<string, unknown>;
interface Legacy {
  orgId: string;
  accountId: string;
  /** 全部簽署與既有押金的台北日期。 */
  signedOn: string;
  cases: Record<string, { id: string; caseId: string }>;
  tables: Record<string, Row[]>;
}

afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload: unknown) => new NextRequest('http://localhost/api/x', { method, body: JSON.stringify(payload) });
const ok = async (res: Response, status = 200) => {
  expect(res.status, await res.clone().text()).toBe(status);
  return json(res);
};
const advance = async (id: string, ...events: string[]) => {
  for (const event of events) {
    await ok(await advanceContract(req('POST', { contract_id: id, event })));
    // 事件時間精確到毫秒，隔開才分得出先後
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
const receive = (caseId: string, accountId: string, valueDate: string, purpose = 'security_deposit') =>
  postReceipt(req('POST', { idempotencyKey: `form-${newUlid()}`, purpose, amount: 1000, valueDate, paymentAccountId: accountId }), ctx(caseId));

describe.runIf(OUT)('匯出舊資料：只在舊程式的 worktree 執行', () => {
  it('每一種簽法各建一件，已開帳的各登錄一筆押金與一筆日期填錯的租金', async () => {
    const kit = await setupRouteDb();
    await kit.reset();
    actAs(kit.orgA);
    const draft = async () => {
      const property = await ok(await createProperty(req('POST', { name: '大安區溫馨兩房', address: '台北市大安區某路 1 號', default_rent: 20000, anchor: { key: nextAnchorKey() } })), 201);
      await verifyProperty(kit, property.data.id);
      const { id, case_id: caseId } = (await ok(await createContract(req('POST', { property_id: property.data.id, case_kind: 'lease' })), 201)).data;
      const fields = { landlordName: '林房東', landlordEmail: 'landlord@example.com', tenantName: '王租客', tenantEmail: 'tenant@example.com', startDate: '2027-01-15', endDate: '2028-01-14', rent: 20000, deposit: 40000, payDay: 5 };
      const signature_fields = ['party_a', 'party_b'].map((signer, i) => ({ id: signer, signer, page: 0, x: 0.1 + i / 2, y: 0.8, w: 0.2, h: 0.1 }));
      await ok(await putContract(req('PUT', { fields, signature_fields, signing_method: 'online' }), ctx(id)));
      await deliverDraft(id, DELIVERED_LONG_AGO);
      return { id, caseId };
    };
    const online = async () => {
      const contract = await draft();
      await ok(await send(req('POST', { method: 'online' }), ctx(contract.id)));
      return contract;
    };
    /** 畫面送不出來的席位，直接用簽署模組送簽。 */
    const seated = async (...signers: Signer[]) => {
      const contract = await draft();
      await signing.send(contractSubject(contract.id), { fileName: '租賃合約', pdf: new Uint8Array([37, 80, 68, 70]), pageSize: { width: 595.28, height: 841.89 } }, signers);
      return contract;
    };
    const landlord: Signer = { role: 'party_a', name: '林房東', email: 'landlord@example.com', signatureFields: [] };
    const tenant: Signer = { role: 'party_b', name: '王租客', email: 'tenant@example.com', signatureFields: [] };
    const both: Signer = { ...landlord, concurrentRoles: ['party_b'] };
    const cases: Legacy['cases'] = {
      eachSigned: await online(),
      onlyCompleted: await online(),
      oneSignedInProgress: await online(),
      oneSignedThenCompleted: await online(),
      lastSignedAtCompletion: await online(),
      signedWithoutTime: await online(),
      singleSigned: await seated(both),
      singleOnlyCompleted: await seated(both),
      practitionerNotSigned: await seated(landlord, tenant, { role: 'practitioner', name: '陳經紀', email: 'broker@example.com', signatureFields: [] }),
    };
    await advance(cases.eachSigned.id, 'signed', 'signed', 'completed');
    await advance(cases.onlyCompleted.id, 'completed');
    await advance(cases.oneSignedInProgress.id, 'signed');
    await advance(cases.oneSignedThenCompleted.id, 'signed', 'completed');
    await advance(cases.lastSignedAtCompletion.id, 'signed');
    const at = new Date();
    for (const event of ['signed', 'completed']) await kit.asSeed(() => signing.simulateEvent(contractSubject(cases.lastSignedAtCompletion.id), event, undefined, { at }));
    // 事件從 webhook 進來、沒有帶時間：舊程式填處理的時間
    const { rows: [{ ref }] } = await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query<{ ref: string }>('SELECT provider_task_ref AS ref FROM org.sign_tasks WHERE subject_id = $1', [cases.signedWithoutTime.id]));
    for (let i = 0; i < 2; i += 1) {
      const event_email = (await signing.getProgress(contractSubject(cases.signedWithoutTime.id)))!.currentSigner!.email;
      expect((await signing.ingestWebhook(JSON.stringify({ resource_id: ref, resource_type: 'task', action_name: 'signed', event_email }), new Headers())).body).toEqual({ ok: true });
    }
    await advance(cases.signedWithoutTime.id, 'completed');
    await advance(cases.singleSigned.id, 'signed', 'completed');
    await advance(cases.singleOnlyCompleted.id, 'completed');
    await advance(cases.practitionerNotSigned.id, 'signed', 'signed', 'completed');

    const accountId = (await ok(await postPaymentAccount(req('POST', { name: '收款帳戶', holderKind: 'lessor', holderName: '林房東', method: 'bank', bankCode: '812', accountLast4: '0123' })), 201)).data.id;
    const signedOn = taipeiDateOf(at);
    for (const { caseId } of Object.values(cases).filter((c) => c !== cases.oneSignedInProgress)) {
      await ok(await receive(caseId, accountId, signedOn), 201);
      await ok(await receive(caseId, accountId, '1900-01-01', 'rent'), 201);
    }

    const rowsOf = async (db: PGliteInterface) => {
      await db.exec('RESET ROLE');
      const { rows } = await db.query<{ t: string }>(`SELECT schemaname || '.' || tablename AS t FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1`);
      const all = new Map<string, string[]>();
      for (const { t } of rows.filter((r) => !SKIPPED.includes(r.t))) all.set(t, (await db.query<{ r: string }>(`SELECT to_jsonb(x)::text AS r FROM ${t} x`)).rows.map((x) => x.r));
      return all;
    };
    const empty = await rowsOf(await kit.testDb.fresh());
    const tables = [...(await kit.asOwner(rowsOf))].map(([t, rows]) => [t, rows.filter((r) => !empty.get(t)!.includes(r))] as const).filter(([, rows]) => rows.length > 0);
    // 一列一行，差異看得出來
    writeFileSync(OUT!, `{"orgId":"${kit.orgA}","accountId":"${accountId}","signedOn":"${signedOn}",\n"cases":${JSON.stringify(cases)},\n"tables":{\n${tables.map(([t, rows]) => `"${t}":[\n${rows.join(',\n')}]`).join(',\n')}}}\n`);
    await kit.close();
  }, 300_000);
});

describe.skipIf(OUT)('舊程式簽完的模擬合約，直接套 migration 0622（#1793）', () => {
  const legacy: Legacy = OUT ? ({} as Legacy) : JSON.parse(readFileSync(FIXTURE, 'utf8'));
  let db: PGlite;
  let before: Record<string, Row[]>;

  /** 帳、簽署紀錄與收到的事件，照編號排。用擁有者的身分讀，不受 RLS 影響。 */
  const snapshot = async () => {
    await db.exec('RESET ROLE');
    const tables = ['org.receipt_confirmations', 'org.receipt_allocations', 'org.ledger_journals', 'org.ledger_entries', 'org.deposit_ledgers', 'org.contracts', 'org.contract_events', 'org.sign_tasks', 'org.signers', 'control.inbox_messages'];
    const all: Record<string, Row[]> = {};
    for (const t of tables) all[t] = (await db.query<{ r: Row }>(`SELECT to_jsonb(x) - '{email_original,event_email_original}'::text[] AS r FROM ${t} x ORDER BY to_jsonb(x) ->> 'id'`)).rows.map((x) => x.r);
    await db.exec('SET ROLE app_rw');
    return all;
  };
  const inventory = () =>
    withTx({ kind: 'org', orgId: legacy.orgId }, async (tx) =>
      Object.fromEntries((await tx.query<{ category: string; n: number }>('SELECT category, n::int AS n FROM org.receipt_limit_violations() WHERE n > 0')).rows.map((r) => [r.category, r.n])),
    );
  const next = async (name: string, valueDate = legacy.signedOn) => {
    const res = await receive(legacy.cases[name].caseId, legacy.accountId, valueDate);
    return [res.status, (await json(res)).code ?? null];
  };

  beforeAll(async () => {
    const oldDir = mkdtempSync(path.join(os.tmpdir(), 'legacy-signing-migrate-'));
    // 舊資料是 0610 之前的程式寫的，所以放進當時的結構，再把 0610 起的檔依序套完（0611 會搬走帳戶上的持有人姓名）
    for (const name of readdirSync(MIGRATIONS_DIR)) if (name < '0610') cpSync(path.join(MIGRATIONS_DIR, name), path.join(oldDir, name));
    db = new PGlite();
    await db.waitReady;
    await migrate(db, { dir: oldDir, runAs: 'app_owner' });
    rmSync(oldDir, { recursive: true, force: true });
    // 照原樣放回舊程式寫的列，不觸發現在的規則
    await db.exec('SET session_replication_role = replica');
    const generated = (await db.query<{ c: string }>(`SELECT table_schema || '.' || table_name || '.' || column_name AS c FROM information_schema.columns WHERE is_generated = 'ALWAYS'`)).rows.map((r) => r.c);
    for (const [table, rows] of Object.entries(legacy.tables)) {
      const columns = Object.keys(rows[0]).filter((c) => !generated.includes(`${table}.${c}`)).map((c) => `"${c}"`).join(', ');
      await db.query(`INSERT INTO ${table} (${columns}) OVERRIDING SYSTEM VALUE SELECT ${columns} FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`, [JSON.stringify(rows)]);
    }
    await db.exec('SET session_replication_role = DEFAULT');
    before = await snapshot();
    await db.exec('RESET ROLE');
    await migrate(db, { dir: MIGRATIONS_DIR, runAs: 'app_owner' });
    await db.exec('SET ROLE app_rw');
    installTxDriver(pgliteDriver(db));
    actAs(legacy.orgId);
  }, 300_000);
  afterAll(async () => {
    installTxDriver(undefined);
    await db?.close();
  });

  it('既有的帳、合約、簽署時間與原始事件一筆不改；補的紀錄只給有依據的人，看得出是升級時補的', async () => {
    const { 'control.inbox_messages': events, ...rest } = await snapshot();
    const { 'control.inbox_messages': received, ...existing } = before;
    expect(rest).toEqual(existing);
    expect(events.filter((e) => received.some((r) => r.id === e.id))).toEqual(received);

    const added = events.filter((e) => !received.some((r) => r.id === e.id));
    const nameOf = new Map(before['org.sign_tasks'].map((t) => [t.provider_task_ref, Object.keys(legacy.cases).find((n) => legacy.cases[n].id === t.subject_id)]));
    expect(added.map((e) => `${nameOf.get(e.provider_task_ref)} ${e.event_email}`).sort()).toEqual([
      'eachSigned landlord@example.com',
      'eachSigned tenant@example.com',
      'lastSignedAtCompletion tenant@example.com',
      'oneSignedInProgress tenant@example.com',
      'oneSignedThenCompleted tenant@example.com',
      'practitionerNotSigned landlord@example.com',
      'practitionerNotSigned tenant@example.com',
      'singleSigned landlord@example.com',
    ]);
    for (const e of added) {
      expect(e).toMatchObject({ provider: 'mock', event_type: 'signed', status: 'done', last_error: '升級時由既有的簽署時間補記，不是當時收到的事件（migration 0622）' });
      expect(before['org.signers'].find((g) => g.id === e.id)).toMatchObject({ email: e.event_email, signed_at: e.occurred_at });
    }
  });

  it('盤點：有依據的 3 件不再列為缺簽約日，沒有依據的 5 件列為分不清', async () => {
    // 每件有兩筆既有的入帳。1900 年的租金在有簽約日的案件是確定不符，在沒有的案件分不清
    expect(await inventory()).toEqual({ case_signing_date_missing: 5, signing_date_missing: 10, value_date_before_lease: 3 });
  });

  it.each([
    ['逐人簽完', 'eachSigned'],
    ['只有一位簽署人，兩方由他兼任，自己簽過', 'singleSigned'],
    ['出租人與承租人都自己簽了，只有執業人員沒有：簽約日不看執業人員', 'practitionerNotSigned'],
  ])('登得了下一筆，簽約日的前一天仍擋下：%s', async (_label, name) => {
    expect(await next(name)).toEqual([201, null]);
    expect(await next(name, taipeiDateOf(new Date(Date.parse(`${legacy.signedOn}T00:00:00+08:00`) - 86_400_000)))).toEqual([400, 'value_date_before_lease']);
  });

  it.each([
    ['只收到全部完成', 'onlyCompleted'],
    ['簽了一位就收到全部完成', 'oneSignedThenCompleted'],
    ['只有一位簽署人，只收到全部完成', 'singleOnlyCompleted'],
    ['最後一位的時間剛好等於完成時間：和代填的分不出來', 'lastSignedAtCompletion'],
    ['個別事件沒有帶時間，填的是處理的時間', 'signedWithoutTime'],
  ])('沒有依據，照樣擋下：%s', async (_label, name) => {
    expect(await next(name)).toEqual([409, 'signing_date_missing']);
  });

  it('升級時簽了一位、還沒完成：之後簽完，登得了押金，盤點沒有多出案件', async () => {
    await advance(legacy.cases.oneSignedInProgress.id, 'signed', 'completed');
    expect(await next('oneSignedInProgress', taipeiDateOf(new Date()))).toEqual([201, null]);
    expect((await inventory()).case_signing_date_missing).toBe(5);
  });
});
