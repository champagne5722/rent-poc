import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalFileStore } from '../file-store/local-file-store';
import { createContractSubscriber } from '../contract-signing';
import { deliverContractAs } from '../contracts/review-delivery-test-kit';
import { getContract } from '../contracts';
import { withTx } from '../pg/test-tx';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { ContractFields } from '../types';
import type { SigningDb } from './db';
import { createSigningModule } from './module';
import type { SignableDocument, Signer, SigningEvent, SigningProvider } from './provider';
import { unattendedOrg } from '../pg/with-tx';

// 簽完到生效的主動查詢補償（#1126）。網站上所有簽署人都已簽、超過一段時間還沒完成的任務，
// 向服務商查狀態，終局狀態經 inbox 套用。簽署模組用真的（PGlite），服務商用替身。

let kit: RouteDb;
let dataDir: string;

beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'signing-reconcile-'));
  signing = createSigningModule({ provider, subscribers: { contract: createContractSubscriber() }, files: createLocalFileStore(dataDir), db: dbA });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const dbA: SigningDb = {
  requestOrg: async () => unattendedOrg(kit.orgA),
  inOrg: (ctx, fn) => withTx(ctx, fn),
  inControl: (fn) => withTx({ kind: 'control' }, fn),
};

const remote = new Map<string, SigningEvent | null>();
const queried: string[] = [];

const provider: SigningProvider = {
  id: 'dottedsign',
  mode: 'live',
  sendsVerification: false,
  unsupported: { simulate: 'live 模式下請走真實 webhook' },
  createTask: async () => ({ taskRef: newUlid() }),
  getSignLink: async () => 'https://sign.example/abc',
  resend: async () => {},
  voidTask: async () => {},
  downloadFile: async (taskRef, kind) => new TextEncoder().encode(`${kind}-of-${taskRef}`),
  parseWebhook: (raw) => {
    const { taskRef, ...event } = JSON.parse(raw) as { taskRef: string } & SigningEvent;
    return { kind: 'event', taskRef, event };
  },
  fetchTerminalEvent: async (taskRef) => {
    queried.push(taskRef);
    const found = remote.get(taskRef);
    if (found instanceof Error) throw found;
    return found ?? null;
  },
};
let signing: ReturnType<typeof createSigningModule>;

const FIELDS = { landlordName: '林房東', landlordEmail: 'landlord@example.com', tenantName: '王租客', tenantEmail: 'tenant@example.com' } as ContractFields;
const document: SignableDocument = { fileName: '合約', pdf: new Uint8Array([37, 80, 68, 70]), pageSize: { width: 595, height: 842 } };
const signers: Signer[] = [
  { role: 'party_b', name: '王租客', email: 'tenant@example.com', signatureFields: [] },
  { role: 'party_a', name: '林房東', email: 'landlord@example.com', signatureFields: [] },
];

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

/** 把這個任務的個別事件改成 minutes 分鐘前處理的。處理時間由資料庫寫，測試用擁有者的身分改。 */
const processedMinutesAgo = (taskRef: string, minutes: number) =>
  kit.asOwner((pg) => pg.query(`UPDATE control.inbox_messages SET received_at = now() - $2 * interval '1 minute', processed_at = now() - $2 * interval '1 minute' WHERE provider_task_ref = $1`, [taskRef, minutes]));

/** 送簽，並讓前 signedCount 位簽署人在 signedMinutesAgo 分鐘前簽完，事件當時就處理了。sentMinutesAgo 沒給時是簽署的 5 分鐘前。 */
async function sentTask(taskRef: string, signedCount: number, signedMinutesAgo: number, sentMinutesAgo = signedMinutesAgo + 5) {
  // 服務商事件的時間不得早於簽署任務建立，合約再早一天（種子的身分才能寫過去的時間）
  const sentAt = new Date(Date.now() - sentMinutesAgo * 60_000);
  const id = newUlid();
  await kit.asSeed(() =>
    inA((tx) =>
      tx.query(`INSERT INTO org.contracts (id, org_id, fields, created_at) VALUES ($1, current_setting('app.org_id', true), $2::jsonb, $3)`, [id, JSON.stringify(FIELDS), new Date(sentAt.getTime() - 86_400_000)]),
    ),
  );
  await deliverContractAs(kit.orgA, id, '2026-01-01');
  const subject = { type: 'contract', id } as const;
  const sender = createSigningModule({ provider: { ...provider, createTask: async () => ({ taskRef }) }, subscribers: { contract: createContractSubscriber() }, files: createLocalFileStore(dataDir), db: dbA });
  await kit.asSeed(() => sender.send(subject, document, signers, { at: sentAt }));
  for (const s of signers.slice(0, signedCount)) {
    await signing.ingestWebhook(JSON.stringify({ taskRef, type: 'signed', email: s.email, occurredAt: minutesAgo(signedMinutesAgo) }), new Headers());
  }
  await processedMinutesAgo(taskRef, signedMinutesAgo);
  return subject;
}
const statusOf = async (id: string) => (await inA((tx) => getContract(tx, id)))?.status;
const inboxCount = () => withTx({ kind: 'control' }, async (tx) => Number((await tx.query<{ n: string }>('SELECT count(*) AS n FROM control.inbox_messages')).rows[0].n));

describe('reconcileStalled', () => {
  it('completed 的 webhook 沒有送達：查到 completed，經 inbox 套用，合約完成', async () => {
    const subject = await sentTask('t-lost', 2, 30);
    remote.set('t-lost', { type: 'completed', occurredAt: minutesAgo(25) });
    expect(await statusOf(subject.id)).not.toBe('completed');
    const before = await inboxCount();

    const results = await signing.reconcileStalled(kit.orgA, 20);

    expect(results).toEqual([{ kind: 'applied', event: 'completed', result: { kind: 'done' } }]);
    expect(await statusOf(subject.id)).toBe('completed');
    expect(await inboxCount()).toBe(before + 1);
  });

  it('已簽的事件沒有帶時間：沒有簽署時間，仍然會去查服務商（#1793）', async () => {
    const subject = await sentTask('t-no-time', 0, 30);
    for (const s of signers) await signing.ingestWebhook(JSON.stringify({ taskRef: 't-no-time', type: 'signed', email: s.email }), new Headers());
    await processedMinutesAgo('t-no-time', 30);
    expect((await signing.getProgress(subject))!.signers.map((s) => [s.status, s.signedAt])).toEqual([['signed', null], ['signed', null]]);
    remote.set('t-no-time', { type: 'completed', occurredAt: minutesAgo(25) });
    expect(await signing.reconcileStalled(kit.orgA, 20)).toHaveLength(1);
    expect(await statusOf(subject.id)).toBe('completed');
  });

  // #1793 第五次盲審：窗口看系統最近一次處理到簽署進度的時間（送簽、個別事件），不看服務商給的簽署時間
  const DAY = 24 * 60;
  const signedWithoutTime = (taskRef: string, email: string) => signing.ingestWebhook(JSON.stringify({ taskRef, type: 'signed', email }), new Headers());

  it.each([
    ['兩位的事件都沒有帶時間', 0],
    ['前一位有很早的時間、最後一位沒有帶時間', 1],
  ])('15 天前送簽，20 分鐘前才收到最後的個別事件，%s：會去查並套用完成', async (_label, early) => {
    const subject = await sentTask('t-long', early, 14.5 * DAY, 15 * DAY);
    for (const s of signers.slice(early)) await signedWithoutTime('t-long', s.email);
    await processedMinutesAgo('t-long', 20);
    remote.set('t-long', { type: 'completed', occurredAt: minutesAgo(15) });
    expect(await signing.reconcileStalled(kit.orgA, 20)).toEqual([{ kind: 'applied', event: 'completed', result: { kind: 'done' } }]);
    expect(await statusOf(subject.id)).toBe('completed');
  });

  it('簽署時間是兩小時前，但事件剛剛才處理：還不到 10 分鐘，先不查', async () => {
    await sentTask('t-just-now', 2, 120);
    await processedMinutesAgo('t-just-now', 2);
    expect(await signing.reconcileStalled(kit.orgA, 20)).toEqual([]);
  });

  it('最近一次處理超過 14 天：不再查', async () => {
    await sentTask('t-stuck', 2, 14 * DAY + 5);
    expect(await signing.reconcileStalled(kit.orgA, 20)).toEqual([]);
    expect(queried).toEqual([]);
  });

  it('webhook 後到：任務已完成，不重複套用，也不再查服務商', async () => {
    const subject = await sentTask('t-late', 2, 30);
    remote.set('t-late', { type: 'completed' });
    await signing.reconcileStalled(kit.orgA, 20);
    queried.length = 0;

    const ack = await signing.ingestWebhook(JSON.stringify({ taskRef: 't-late', type: 'completed' }), new Headers());

    expect(ack.body).toEqual({ ok: true, ignored: true });
    expect(await signing.reconcileStalled(kit.orgA, 20)).toEqual([]);
    expect(queried).toEqual([]);
    expect(await statusOf(subject.id)).toBe('completed');
  });

  it('服務商回 waiting（沒有終局事件）：什麼都不改，也不寫 inbox', async () => {
    const subject = await sentTask('t-wait', 2, 30);
    const status = await statusOf(subject.id);
    const before = await inboxCount();

    const results = await signing.reconcileStalled(kit.orgA, 20);

    expect(results).toEqual([{ kind: 'waiting' }]);
    expect(await statusOf(subject.id)).toBe(status);
    expect(await inboxCount()).toBe(before);
  });

  it('不查：還有人沒簽、或最後一位剛簽完不到 10 分鐘', async () => {
    await sentTask('t-partial', 1, 60);
    await sentTask('t-fresh', 2, 2);
    expect(await signing.reconcileStalled(kit.orgA, 20)).toEqual([]);
    expect(queried).toEqual([]);
  });

  it('一次最多查 limit 筆，最久沒動靜的先查', async () => {
    await sentTask('t-new', 2, 20);
    await sentTask('t-old', 2, 90);
    await sentTask('t-mid', 2, 40);

    const results = await signing.reconcileStalled(kit.orgA, 2);

    expect(results).toHaveLength(2);
    expect(queried).toEqual(['t-old', 't-mid']);
  });

  it('一筆查詢失敗不影響其他筆', async () => {
    await sentTask('t-bad', 2, 90);
    const good = await sentTask('t-good', 2, 40);
    remote.set('t-bad', new Error('點點簽 429') as unknown as SigningEvent);
    remote.set('t-good', { type: 'completed' });

    const results = await signing.reconcileStalled(kit.orgA, 20);

    expect(results[0]).toMatchObject({ kind: 'failed' });
    expect(results[1]).toMatchObject({ kind: 'applied' });
    expect(await statusOf(good.id)).toBe('completed');
  });

  it('服務商沒有主動查詢能力時略過', async () => {
    await sentTask('t-nofetch', 2, 30);
    const plain: SigningProvider = { ...provider, fetchTerminalEvent: undefined };
    const other = createSigningModule({ provider: plain, subscribers: { contract: createContractSubscriber() }, files: createLocalFileStore(dataDir), db: dbA });
    expect(await other.reconcileStalled(kit.orgA, 20)).toEqual([]);
  });
});

beforeEach(() => {
  remote.clear();
  queried.length = 0;
});
