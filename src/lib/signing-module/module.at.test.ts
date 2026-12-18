import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createContractSubscriber } from '../contract-signing';
import { getContract, listContractEvents } from '../contracts';
import { deliverContractAs } from '../contracts/review-delivery-test-kit';
import type { FileStore } from '../file-store';
import { createLocalFileStore } from '../file-store/local-file-store';
import { withTx } from '../pg/database';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { ContractFields } from '../types';
import type { SigningDb } from './db';
import { createMockProvider } from './mock-adapter';
import { createSigningModule } from './module';
import type { SignableDocument, Signer } from './provider';

// #856：送簽與簽署事件的時間由呼叫端注入（options.at），種子才能寫過去的送簽與簽署時間。
// 簽署時間有法律效果：這裡驗證注入的時間一路寫到合約歷程、合約的更新時間、簽署任務與簽署人，並驗證沒有注入時用模組的時鐘。
// 網站的請求不能傳這個時間：route 的測試在 contracts.send-time.route.test.ts 與 mock-advance 的測試。

let kit: RouteDb;
let dataDir: string;
let files: FileStore;

beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'signing-at-'));
  files = createLocalFileStore(dataDir);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const db: SigningDb = {
  requestOrg: async () => ({ kind: 'org', orgId: kit.orgA }),
  inOrg: (ctx, fn) => withTx(ctx, fn),
  inControl: (fn) => withTx({ kind: 'control' }, fn),
};

const CLOCK = new Date('2026-12-01T00:00:00Z');
const moduleWith = () =>
  createSigningModule({
    provider: createMockProvider({}),
    subscribers: { contract: createContractSubscriber({ now: () => CLOCK }) },
    files,
    db,
    now: () => CLOCK,
  });

const FIELDS = { landlordName: '林房東', landlordEmail: 'landlord@example.com', tenantName: '王租客', tenantEmail: 'tenant@example.com' } as ContractFields;
const document: SignableDocument = { fileName: '租賃合約-測試物件', pdf: new Uint8Array([37, 80, 68, 70]), pageSize: { width: 595.28, height: 841.89 } };
const signers: Signer[] = [
  { role: 'party_b', name: '王租客', email: 'tenant@example.com', signatureFields: [] },
  { role: 'party_a', name: '林房東', email: 'landlord@example.com', signatureFields: [] },
];

async function newDraft() {
  const id = newUlid();
  await inA((tx) => tx.query(`INSERT INTO org.contracts (id, org_id, fields) VALUES ($1, current_setting('app.org_id', true), $2::jsonb)`, [id, JSON.stringify(FIELDS)]));
  // 交付日很久以前：審閱期閘門用 at 判斷，at 比交付日晚三個曆日以上才放行
  await deliverContractAs(kit.orgA, id, '2026-01-01');
  return { type: 'contract', id } as const;
}

const iso = (d: Date) => d.toISOString();
const T_SENT = new Date('2026-10-05T01:00:00Z');
const T_TENANT = new Date('2026-10-06T02:30:00Z');
const T_DONE = new Date('2026-10-07T03:45:00Z');

const eventTimes = async (id: string) => (await inA((tx) => listContractEvents(tx, id))).map((e) => [e.type, e.created_at] as const);
const taskTimes = (subjectId: string) =>
  inA(async (tx) => {
    const { rows } = await tx.query<{ created_at: Date; updated_at: Date | null; status: string }>('SELECT created_at, updated_at, status FROM org.sign_tasks WHERE subject_id = $1', [subjectId]);
    return rows[0];
  });
const signerTimes = (subjectId: string) =>
  inA(async (tx) => {
    const { rows } = await tx.query<{ role: string; status: string; signed_at: Date | null }>(
      `SELECT s.role, s.status, s.signed_at FROM org.signers s JOIN org.sign_tasks t ON t.id = s.sign_task_id WHERE t.subject_id = $1 ORDER BY s.position`,
      [subjectId],
    );
    return rows;
  });

describe('送簽時間由呼叫端注入', () => {
  it('帶 at：合約的送簽歷程、更新時間與簽署任務的建立時間都是 at，不是模組的時鐘', async () => {
    const subject = await newDraft();
    await moduleWith().send(subject, document, signers, { at: T_SENT });

    const events = await eventTimes(subject.id);
    expect(events.find(([type]) => type === 'sent')?.[1]).toBe(iso(T_SENT));
    expect(new Date((await inA((tx) => getContract(tx, subject.id)))!.updated_at as string).toISOString()).toBe(iso(T_SENT));
    expect(iso((await taskTimes(subject.id)).created_at)).toBe(iso(T_SENT));
  });

  it('沒帶 at：用模組的時鐘', async () => {
    const subject = await newDraft();
    await moduleWith().send(subject, document, signers);
    expect((await eventTimes(subject.id)).find(([type]) => type === 'sent')?.[1]).toBe(iso(CLOCK));
    expect(iso((await taskTimes(subject.id)).created_at)).toBe(iso(CLOCK));
  });

  it('審閱期閘門用 at 判斷：交付日在 at 之前不滿三個曆日時擋下，滿了放行（at 是回溯的時間）', async () => {
    const early = await newDraft();
    await deliverContractAs(kit.orgA, early.id, '2026-10-04');
    await expect(moduleWith().send(early, document, signers, { at: T_SENT })).rejects.toMatchObject({ code: expect.any(String) });
    const ok = await newDraft();
    await deliverContractAs(kit.orgA, ok.id, '2026-10-01');
    await expect(moduleWith().send(ok, document, signers, { at: T_SENT })).resolves.toBeTruthy();
  });
});

describe('模擬簽署事件以指定的時間推進', () => {
  it('每一步的事件時間、合約更新時間、簽署人的簽署時間與任務的結束時間都是指定的時間', async () => {
    const subject = await newDraft();
    const signing = moduleWith();
    await signing.send(subject, document, signers, { at: T_SENT });
    await signing.simulateEvent(subject, 'signed', undefined, { at: T_TENANT });
    expect((await signerTimes(subject.id))[0]).toMatchObject({ role: 'party_b', status: 'signed' });
    expect(iso((await signerTimes(subject.id))[0].signed_at!)).toBe(iso(T_TENANT));
    await signing.simulateEvent(subject, 'completed', undefined, { at: T_DONE });

    const events = await eventTimes(subject.id);
    expect(events.map(([type]) => type)).toEqual(['sent', 'signer_signed', 'completed']);
    expect(Object.fromEntries(events)).toEqual({ sent: iso(T_SENT), signer_signed: iso(T_TENANT), completed: iso(T_DONE) });
    const task = await taskTimes(subject.id);
    expect(task.status).toBe('completed');
    expect(iso(task.updated_at!)).toBe(iso(T_DONE));
  });

  it('沒帶 at：事件時間用模組的時鐘', async () => {
    const subject = await newDraft();
    const signing = moduleWith();
    await signing.send(subject, document, signers);
    await signing.simulateEvent(subject, 'signed');
    const events = await eventTimes(subject.id);
    expect(events.find(([type]) => type === 'signer_signed')?.[1]).toBe(iso(CLOCK));
  });
});
