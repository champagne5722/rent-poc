import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createContractSubscriber } from '../contract-signing';
import { getContract, listContractEvents } from '../contracts';
import { deliverContractAs } from '../contracts/review-delivery-test-kit';
import { sha256Hex, type FileStore } from '../file-store';
import { createLocalFileStore } from '../file-store/local-file-store';
import { parseObjectKey } from '../file-store/object-key';
import { withTx } from '../pg/test-tx';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { ContractFields } from '../types';
import type { SigningDb } from './db';
import { createMockProvider } from './mock-adapter';
import { createSigningModule, SigningRefusal } from './module';
import { createPaperProvider } from './paper-adapter';
import type { SignableDocument, Signer, SigningProvider } from './provider';
import type { SigningSubscriber } from './subscriber';
import { unattendedOrg } from '../pg/with-tx';

// 簽署模組依任務的服務商分派，加入紙本服務商（MIL-247，spec MIL-207）。
// 走簽署模組介面，PGlite 加本機 FileStore。紙本任務收到完成事件後，下游必須與線上相同。

let kit: RouteDb;
let dataDir: string;
let files: FileStore;
// 紙本的掃描檔：任務編號對到位元組。紙本 adapter 的 readScan 從這裡讀
let scans: Map<string, Uint8Array>;

beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

beforeEach(async () => {
  await kit.reset();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'signing-paper-'));
  files = createLocalFileStore(dataDir);
  scans = new Map();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const inOrg = <T,>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId }, fn);
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => inOrg(kit.orgA, fn);

const dbFor = (orgId: string): SigningDb => ({
  requestOrg: async () => unattendedOrg(orgId),
  inOrg: (ctx, fn) => withTx(ctx, fn),
  inControl: (fn) => withTx({ kind: 'control' }, fn),
});

const bytesOf = (text: string) => new TextEncoder().encode(text);
const textOf = (data: Uint8Array | null) => (data ? new TextDecoder().decode(data) : null);

// 線上服務商：支援簽署連結與重寄，webhook 一送來就是全員完成
const onlineProvider = (overrides: Partial<SigningProvider> = {}): SigningProvider => ({
  id: 'dottedsign',
  mode: 'live',
  sendsVerification: false,
  unsupported: { simulate: 'live 模式下請走真實 webhook' },
  createTask: async () => ({ taskRef: `online-${newUlid()}` }),
  getSignLink: async () => 'https://sign.example/abc',
  resend: async () => {},
  voidTask: async () => {},
  downloadFile: async (ref, kind) => bytesOf(`${kind}-of-${ref}`),
  parseWebhook: (rawBody) => {
    const taskRef = JSON.parse(rawBody || '{}').taskRef as string | undefined;
    return taskRef ? { kind: 'event', taskRef, event: { type: 'completed' } } : { kind: 'ignored' };
  },
  ...overrides,
});

const paperProvider = () => createPaperProvider({ readScan: async (ref) => scans.get(ref) ?? null });

const subscriberWith = (overrides: Partial<SigningSubscriber> = {}): SigningSubscriber => ({
  ...createContractSubscriber(),
  ...overrides,
});

interface ModuleOptions {
  provider?: SigningProvider;
  withPaper?: boolean;
  subscriber?: SigningSubscriber;
  store?: FileStore;
}
const moduleWith = ({ provider = onlineProvider(), withPaper = true, subscriber, store = files }: ModuleOptions = {}) =>
  createSigningModule({
    provider,
    otherProviders: withPaper ? [paperProvider()] : [],
    subscribers: { contract: subscriber ?? createContractSubscriber() },
    files: store,
    db: dbFor(kit.orgA),
  });

const FIELDS = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
} as ContractFields;

async function newDraft() {
  const id = newUlid();
  await inA((tx) =>
    tx.query(`INSERT INTO org.contracts (id, org_id, fields) VALUES ($1, current_setting('app.org_id', true), $2::jsonb)`, [
      id,
      JSON.stringify(FIELDS),
    ]),
  );
  // 審閱期（MIL-242）：線上送簽要有交付日並滿三個曆日。紙本不經閘門，先交付不影響紙本的測試
  await deliverContractAs(kit.orgA, id);
  return { type: 'contract', id } as const;
}

const document: SignableDocument = {
  fileName: '租賃合約-測試物件',
  pdf: new Uint8Array([37, 80, 68, 70]),
  pageSize: { width: 595.28, height: 841.89 },
};
const signers: Signer[] = [
  { role: 'party_b', name: '王租客', email: 'tenant@example.com', signatureFields: [] },
  { role: 'party_a', name: '林房東', email: 'landlord@example.com', signatureFields: [] },
];

const statusOf = async (id: string) => (await inA((tx) => getContract(tx, id)))?.status;
const eventTypes = async (id: string) => (await inA((tx) => listContractEvents(tx, id))).map((e) => e.type);

interface TaskView {
  provider: string;
  provider_task_ref: string;
  status: string;
}
const taskOf = async (subjectId: string) =>
  inA(async (tx) => {
    const { rows } = await tx.query<TaskView>(
      'SELECT provider, provider_task_ref, status FROM org.sign_tasks WHERE subject_id = $1',
      [subjectId],
    );
    return rows[0];
  });
const routeRows = () =>
  withTx({ kind: 'control' }, async (tx) => {
    const { rows } = await tx.query<{ provider: string; provider_task_ref: string }>(
      'SELECT provider, provider_task_ref FROM control.sign_task_routes ORDER BY created_at',
    );
    return rows;
  });
const fileRows = () =>
  inA(async (tx) => {
    const { rows } = await tx.query<{ kind: string; status: string; object_key: string | null; sha256: string | null }>(
      'SELECT kind, status, object_key, sha256 FROM org.sign_task_files ORDER BY kind',
    );
    return rows;
  });

const refusal = (status: number, message: string) => expect.objectContaining({ name: 'SigningRefusal', status, message });

// 送出紙本簽署，並放好掃描檔
async function sentOnPaper(options: ModuleOptions = {}, scan = bytesOf('紙本掃描檔')) {
  const subject = await newDraft();
  const signing = moduleWith(options);
  await signing.send(subject, document, signers, { method: 'paper' });
  const task = await taskOf(subject.id);
  scans.set(task.provider_task_ref, scan);
  return { subject, signing, taskRef: task.provider_task_ref, scan };
}

const direct = (signing: ReturnType<typeof moduleWith>, taskRef: string, type: 'completed' | 'declined', extra = {}) =>
  signing.ingestDirectEvent({ provider: 'paper', taskRef, event: { type, ...extra }, dedupKey: `${taskRef}:${type}` });

describe('送簽的方式', () => {
  it('沒指定方式時是線上，任務與路由列記預設服務商', async () => {
    const subject = await newDraft();
    const signing = moduleWith();
    await expect(signing.send(subject, document, signers)).resolves.toMatchObject({ mode: 'live' });

    expect((await taskOf(subject.id)).provider).toBe('dottedsign');
    expect((await routeRows()).map((r) => r.provider)).toEqual(['dottedsign']);
  });

  it('指定紙本：任務、路由列都記 paper，任務編號是 ULID，合約進入簽署中', async () => {
    const subject = await newDraft();
    const signing = moduleWith();
    await signing.send(subject, document, signers, { method: 'paper' });

    const task = await taskOf(subject.id);
    expect(task).toMatchObject({ provider: 'paper', status: 'in_progress' });
    expect(task.provider_task_ref).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(await routeRows()).toEqual([{ provider: 'paper', provider_task_ref: task.provider_task_ref }]);
    expect(await statusOf(subject.id)).not.toBe('draft');
  });

  it('紙本送簽後的合約狀態與歷程，與線上送簽相同', async () => {
    const online = await newDraft();
    const paper = await newDraft();
    const signing = moduleWith();
    await signing.send(online, document, signers);
    await signing.send(paper, document, signers, { method: 'paper' });

    expect(await statusOf(paper.id)).toBe(await statusOf(online.id));
    expect(await eventTypes(paper.id)).toEqual(await eventTypes(online.id));
  });

  it('沒有啟用紙本時回 409，合約維持草稿，也沒有簽署任務', async () => {
    const subject = await newDraft();
    const signing = moduleWith({ withPaper: false });

    await expect(signing.send(subject, document, signers, { method: 'paper' })).rejects.toEqual(
      refusal(409, '尚未啟用紙本簽署'),
    );
    expect(await statusOf(subject.id)).toBe('draft');
    expect(await taskOf(subject.id)).toBeUndefined();
  });

  it('不認得的方式回 400，不當成線上處理', async () => {
    const subject = await newDraft();
    const signing = moduleWith();

    await expect(
      signing.send(subject, document, signers, { method: 'fax' as unknown as 'paper' }),
    ).rejects.toEqual(refusal(400, '不支援的簽署方式'));
    expect(await statusOf(subject.id)).toBe('draft');
  });

  it('送簽前的檢查收到這次的方式', async () => {
    const beforeSend = vi.fn(async () => {});
    const signing = moduleWith({ subscriber: subscriberWith({ beforeSend }) });
    await signing.send(await newDraft(), document, signers, { method: 'paper' });
    await signing.send(await newDraft(), document, signers);

    expect(beforeSend.mock.calls.map((c) => (c as unknown[])[2])).toEqual([
      { method: 'paper' },
      { method: 'online' },
    ]);
  });

  it('送簽前的檢查拒絕時，紙本也不會建立任務', async () => {
    const subject = await newDraft();
    const refuseSend = subscriberWith({
      beforeSend: async () => {
        throw new SigningRefusal(409, '尚不能送簽');
      },
    });
    const signing = moduleWith({ subscriber: refuseSend });

    await expect(signing.send(subject, document, signers, { method: 'paper' })).rejects.toEqual(refusal(409, '尚不能送簽'));
    expect(await taskOf(subject.id)).toBeUndefined();
    expect(await routeRows()).toEqual([]);
  });
});

describe('紙本不支援簽署連結與重寄', () => {
  it('取簽署連結回固定的訊息，線上任務仍然可以', async () => {
    const { subject, signing } = await sentOnPaper();
    const online = await newDraft();
    await signing.send(online, document, signers);

    await expect(signing.getSignLink(subject)).rejects.toEqual(
      refusal(409, '紙本簽署沒有簽署連結，請把確認連結交給對方'),
    );
    await expect(signing.getSignLink(online)).resolves.toMatchObject({ url: 'https://sign.example/abc' });
  });

  it('重寄回固定的訊息，不排 outbox', async () => {
    const { subject, signing } = await sentOnPaper();

    await expect(signing.resend(subject)).rejects.toEqual(refusal(409, '紙本簽署不寄信，請把確認連結交給對方'));
    const outbox = await inA((tx) =>
      tx.query("SELECT 1 FROM org.outbox WHERE action = 'resend_sign_task'").then((r) => r.rows),
    );
    expect(outbox).toEqual([]);
  });
});

describe('紙本任務不能模擬事件', () => {
  it('mock 模式下模擬紙本任務回 403，進度與合約不變', async () => {
    const { subject, signing } = await sentOnPaper({ provider: createMockProvider() });
    const before = await statusOf(subject.id);

    for (const event of ['signed', 'completed', 'declined']) {
      await expect(signing.simulateEvent(subject, event)).rejects.toEqual(
        refusal(403, '紙本簽署不能模擬事件，請由對方開啟確認連結確認'),
      );
    }
    expect(await statusOf(subject.id)).toBe(before);
    expect((await signing.getProgress(subject))?.status).toBe('in_progress');
  });

  it('mock 模式但沒有啟用紙本時，紙本任務也不能模擬', async () => {
    const { subject } = await sentOnPaper();
    const mockOnly = moduleWith({ provider: createMockProvider(), withPaper: false });

    await expect(mockOnly.simulateEvent(subject, 'completed')).rejects.toEqual(
      refusal(409, '這個簽署任務的簽署服務商目前未啟用'),
    );
    expect((await taskOf(subject.id)).status).toBe('in_progress');
  });

  it('mock 模式下線上任務仍然能模擬', async () => {
    const signing = moduleWith({ provider: createMockProvider() });
    const subject = await newDraft();
    await signing.send(subject, document, signers);
    await signing.simulateEvent(subject, 'completed');
    expect(await statusOf(subject.id)).toBe('completed');
  });
});

describe('直接送入的事件只收服務商宣告的種類', () => {
  it.each([
    ['線上服務商', { provider: 'dottedsign', event: { type: 'completed' } }],
    ['mock', { provider: 'mock', event: { type: 'completed' } }],
    ['紙本不收簽署人已簽', { provider: 'paper', event: { type: 'signed', email: 'tenant@example.com' } }],
    ['紙本不收撤回', { provider: 'paper', event: { type: 'voided' } }],
  ] as const)('%s回 400，什麼都不寫', async (_label, input) => {
    const { subject, signing, taskRef } = await sentOnPaper();
    const before = await statusOf(subject.id);

    await expect(
      signing.ingestDirectEvent({ ...input, event: { ...input.event }, taskRef, dedupKey: 'k1' }),
    ).rejects.toEqual(refusal(400, '這個服務商不接受直接送入的事件'));

    expect(await statusOf(subject.id)).toBe(before);
    const rows = await withTx({ kind: 'control' }, (tx) => tx.query('SELECT 1 FROM control.inbox_messages').then((r) => r.rows));
    expect(rows).toEqual([]);
  });

  it('沒有啟用紙本的模組不收紙本事件', async () => {
    const { subject, taskRef } = await sentOnPaper();
    const without = moduleWith({ withPaper: false });

    await expect(direct(without, taskRef, 'completed')).rejects.toEqual(
      refusal(400, '這個服務商不接受直接送入的事件'),
    );
    expect((await taskOf(subject.id)).status).toBe('in_progress');
  });

  it('缺去重鍵或任務編號回 400', async () => {
    const { signing, taskRef } = await sentOnPaper();
    await expect(
      signing.ingestDirectEvent({ provider: 'paper', taskRef, event: { type: 'completed' }, dedupKey: '' }),
    ).rejects.toEqual(refusal(400, '事件缺少任務編號或去重鍵'));
    await expect(
      signing.ingestDirectEvent({ provider: 'paper', taskRef: '', event: { type: 'completed' }, dedupKey: 'k' }),
    ).rejects.toEqual(refusal(400, '事件缺少任務編號或去重鍵'));
  });

  it('webhook 路徑收不到紙本任務的事件：任務編號在線上服務商下找不到', async () => {
    const { subject, signing, taskRef } = await sentOnPaper();

    const ack = await signing.ingestWebhook(JSON.stringify({ taskRef }), new Headers());

    expect(ack.status).toBe(200);
    expect((await taskOf(subject.id)).status).toBe('in_progress');
    expect(await statusOf(subject.id)).not.toBe('completed');
  });
});

describe('紙本任務收到完成事件後，下游與線上相同', () => {
  it('合約完成、歷程相同、完成後處理跑一次、已簽的 PDF 保存的是掃描檔', async () => {
    const afterCompleted = vi.fn(async () => {});
    const subscriber = subscriberWith({ afterCompleted });
    const signing = moduleWith({ subscriber });
    const online = await newDraft();
    await signing.send(online, document, signers);
    const onlineRef = (await taskOf(online.id)).provider_task_ref;
    await signing.ingestWebhook(JSON.stringify({ taskRef: onlineRef }), new Headers());
    expect(afterCompleted).toHaveBeenCalledTimes(1);

    const paper = await newDraft();
    await signing.send(paper, document, signers, { method: 'paper' });
    const task = await taskOf(paper.id);
    scans.set(task.provider_task_ref, bytesOf('紙本掃描檔'));
    await expect(direct(signing, task.provider_task_ref, 'completed')).resolves.toEqual({ kind: 'done' });

    expect(afterCompleted).toHaveBeenCalledTimes(2);
    expect(await statusOf(paper.id)).toBe(await statusOf(online.id));
    expect(await statusOf(paper.id)).toBe('completed');
    expect(await eventTypes(paper.id)).toEqual(await eventTypes(online.id));
    const progress = await signing.getProgress(paper);
    expect(progress?.status).toBe('completed');
    expect(progress?.signers.map((s) => s.status)).toEqual(['signed', 'signed']);

    const rows = (await fileRows()).filter((r) => r.object_key?.includes('/sign-tasks/'));
    // 線上有已簽的 PDF 與 簽署紀錄檔，紙本只有已簽的 PDF
    expect(rows.map((r) => r.kind).sort()).toEqual(['audit_trail', 'signed_pdf', 'signed_pdf']);
    const paperDownload = await signing.downloadFile(paper, 'signed_pdf');
    expect(textOf(paperDownload.bytes)).toBe('紙本掃描檔');
  });

  it('簽署時間用事件帶的確認時間', async () => {
    const { subject, signing, taskRef } = await sentOnPaper();
    // 服務商事件的時間不得早於簽署任務建立，也不得晚於資料庫時間 5 分鐘（#856）：取送簽之後的一分鐘
    const confirmedAt = new Date(Date.now() + 60_000).toISOString();

    await direct(signing, taskRef, 'completed', { occurredAt: confirmedAt });

    const progress = await signing.getProgress(subject);
    expect(progress?.signers.map((s) => s.signedAt)).toEqual([confirmedAt, confirmedAt]);
  });

  it('同一個去重鍵只處理一次', async () => {
    const afterCompleted = vi.fn(async () => {});
    const { subject, signing, taskRef } = await sentOnPaper({ subscriber: subscriberWith({ afterCompleted }) });

    await expect(direct(signing, taskRef, 'completed')).resolves.toEqual({ kind: 'done' });
    await expect(direct(signing, taskRef, 'completed')).resolves.toEqual({ kind: 'ignored', reason: '事件已收過' });

    expect(afterCompleted).toHaveBeenCalledTimes(1);
    expect(await statusOf(subject.id)).toBe('completed');
  });

  it('不同任務可以用相同的去重鍵', async () => {
    const first = await sentOnPaper();
    const second = await sentOnPaper({}, bytesOf('另一份'));

    const a = await first.signing.ingestDirectEvent({
      provider: 'paper',
      taskRef: first.taskRef,
      event: { type: 'completed' },
      dedupKey: 'same-key',
    });
    const b = await second.signing.ingestDirectEvent({
      provider: 'paper',
      taskRef: second.taskRef,
      event: { type: 'completed' },
      dedupKey: 'same-key',
    });

    expect(a).toEqual({ kind: 'done' });
    expect(b).toEqual({ kind: 'done' });
  });

  it('已結束的任務再收到事件不改狀態', async () => {
    const { subject, signing, taskRef } = await sentOnPaper();
    await direct(signing, taskRef, 'completed');

    const late = await signing.ingestDirectEvent({
      provider: 'paper',
      taskRef,
      event: { type: 'declined' },
      dedupKey: 'late-decline',
    });

    expect(late.kind).toBe('ignored');
    expect(await statusOf(subject.id)).toBe('completed');
  });
});

describe('對方否認', () => {
  it('任一位否認就是拒簽，狀態與歷程和線上拒簽相同，不保存已簽的 PDF', async () => {
    const declineOnline = onlineProvider({
      parseWebhook: (raw) => ({
        kind: 'event',
        taskRef: JSON.parse(raw).taskRef,
        event: { type: 'declined', reason: '不是我簽的' },
      }),
    });
    const online = await newDraft();
    const onlineModule = moduleWith({ provider: declineOnline });
    await onlineModule.send(online, document, signers);
    await onlineModule.ingestWebhook(JSON.stringify({ taskRef: (await taskOf(online.id)).provider_task_ref }), new Headers());

    const { subject, signing, taskRef } = await sentOnPaper();
    await expect(direct(signing, taskRef, 'declined', { reason: '我沒有簽這份契約' })).resolves.toEqual({
      kind: 'done',
    });

    expect((await taskOf(subject.id)).status).toBe('declined');
    expect(await statusOf(subject.id)).toBe(await statusOf(online.id));
    expect(await eventTypes(subject.id)).toEqual(await eventTypes(online.id));
    expect(await fileRows()).toEqual([]);
  });
});

describe('撤回依任務的服務商分派', () => {
  it('撤回紙本任務：不呼叫線上服務商，任務與合約都是已撤回', async () => {
    const online = onlineProvider();
    const voidOnline = vi.spyOn(online, 'voidTask');
    const { subject, signing } = await sentOnPaper({ provider: online });

    await signing.voidTask(subject);

    expect(voidOnline).not.toHaveBeenCalled();
    expect((await taskOf(subject.id)).status).toBe('voided');
    expect(await statusOf(subject.id)).toBe('voided');
  });

  it('撤回線上任務：只呼叫線上服務商', async () => {
    const online = onlineProvider();
    const voidOnline = vi.spyOn(online, 'voidTask');
    const signing = moduleWith({ provider: online });
    const subject = await newDraft();
    await signing.send(subject, document, signers);

    await signing.voidTask(subject);

    expect(voidOnline).toHaveBeenCalledTimes(1);
    expect((await taskOf(subject.id)).status).toBe('voided');
  });

  it('任務的服務商沒有啟用時，撤回失敗並排入重試，不會交給別的服務商', async () => {
    const online = onlineProvider();
    const voidOnline = vi.spyOn(online, 'voidTask');
    const { subject } = await sentOnPaper();
    const withoutPaper = moduleWith({ provider: online, withPaper: false });

    await expect(withoutPaper.voidTask(subject)).rejects.toMatchObject({ status: 502 });

    expect(voidOnline).not.toHaveBeenCalled();
    expect((await taskOf(subject.id)).status).toBe('in_progress');
  });

  it('任務的服務商沒有啟用時，取簽署連結回 409，不用別的服務商取', async () => {
    const online = onlineProvider();
    const getSignLink = vi.spyOn(online, 'getSignLink');
    const { subject } = await sentOnPaper();
    const withoutPaper = moduleWith({ provider: online, withPaper: false });

    await expect(withoutPaper.getSignLink(subject)).rejects.toEqual(
      refusal(409, '這個簽署任務的簽署服務商目前未啟用'),
    );
    expect(getSignLink).not.toHaveBeenCalled();
  });
});

describe('補抓與下載依任務的服務商分派', () => {
  it('補抓不會把已保存的掃描檔紀錄改成失敗，紀錄與 SHA-256 不變', async () => {
    const { subject, signing, taskRef, scan } = await sentOnPaper();
    await direct(signing, taskRef, 'completed');
    const before = await fileRows();
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ kind: 'signed_pdf', status: 'saved', sha256: sha256Hex(scan) });

    await expect(signing.saveFiles(subject, { force: true })).resolves.toEqual([{ kind: 'signed_pdf', ok: true }]);

    expect(await fileRows()).toEqual(before);
  });

  it('補抓要求兩種文件時，簽署紀錄檔 因紙本不支援而略過，不產生失敗紀錄', async () => {
    const { subject, signing, taskRef } = await sentOnPaper();
    await direct(signing, taskRef, 'completed');

    const results = await signing.saveFiles(subject, { kinds: ['signed_pdf', 'audit_trail'], force: true });

    expect(results).toEqual([{ kind: 'signed_pdf', ok: true }]);
    expect((await fileRows()).map((r) => r.status)).toEqual(['saved']);
  });

  it('FileStore 的副本不見時，下載讀回原掃描檔並維持已保存', async () => {
    const { subject, signing, taskRef, scan } = await sentOnPaper();
    await direct(signing, taskRef, 'completed');
    const [row] = await fileRows();
    await files.delete(parseObjectKey(row.object_key as string));
    fs.rmSync(path.join(dataDir, 'org'), { recursive: true, force: true });

    const downloaded = await signing.downloadFile(subject, 'signed_pdf');

    expect(Array.from(downloaded.bytes)).toEqual(Array.from(scan));
    expect((await fileRows())[0]).toMatchObject({ status: 'saved', sha256: sha256Hex(scan) });
  });

  it('下載 簽署紀錄檔 回 409 與固定訊息', async () => {
    const { subject, signing, taskRef } = await sentOnPaper();
    await direct(signing, taskRef, 'completed');

    await expect(signing.downloadFile(subject, 'audit_trail')).rejects.toEqual(
      refusal(409, expect.stringContaining('紙本簽署沒有') as unknown as string),
    );
  });

  it('掃描檔讀不到時回報失敗原因，不回空檔', async () => {
    const { subject, signing, taskRef } = await sentOnPaper();
    scans.delete(taskRef);
    await direct(signing, taskRef, 'completed');

    const rows = await fileRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('failed');
    await expect(signing.downloadFile(subject, 'signed_pdf')).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining('找不到紙本簽署的掃描檔'),
    });
  });
});

describe('收件匣的排程涵蓋全部服務商', () => {
  it('drainInbox 會撿起紙本的待處理事件', async () => {
    const signing = moduleWith();
    // 路由列還不存在的事件：第一次處理暫存，留在 pending
    const first = await signing.ingestDirectEvent({
      provider: 'paper',
      taskRef: newUlid(),
      event: { type: 'completed' },
      dedupKey: 'k',
    });
    expect(first.kind).toBe('deferred');

    const drained = await signing.drainInbox(10);

    expect(drained).toHaveLength(1);
    expect(drained[0].kind).toBe('deferred');
  });

  it('只列出啟用的服務商：沒有啟用紙本的模組不處理紙本的待處理事件', async () => {
    const withPaper = moduleWith();
    await withPaper.ingestDirectEvent({
      provider: 'paper',
      taskRef: newUlid(),
      event: { type: 'completed' },
      dedupKey: 'k',
    });

    expect(await moduleWith({ withPaper: false }).drainInbox(10)).toEqual([]);
  });
});

describe('模組設定', () => {
  it('服務商的 id 重複時啟動就失敗', () => {
    expect(() =>
      createSigningModule({
        provider: onlineProvider(),
        otherProviders: [onlineProvider()],
        subscribers: {},
        files,
        db: dbFor(kit.orgA),
      }),
    ).toThrow('簽署服務商 dottedsign 重複啟用');
  });
});
