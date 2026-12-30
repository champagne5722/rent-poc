import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createContractSubscriber } from '../contract-signing';
import { getContract, listContractEvents } from '../contracts';
import { sha256Hex, type FileStore } from '../file-store';
import { createLocalFileStore } from '../file-store/local-file-store';
import { withTx } from '../pg/test-tx';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { ContractFields } from '../types';
import type { SigningDb } from '../signing-module/db';
import { createMockProvider } from '../signing-module/mock-adapter';
import { createSigningModule } from '../signing-module/module';
import { createPaperProvider } from '../signing-module/paper-adapter';
import type { SignableDocument, Signer } from '../signing-module/provider';
import { answerConfirmation, readScanLocation, viewConfirmation } from './public';
import { dispatchPaperEvent } from './route-support';
import { issueConfirmationLink, recordPaperSigning, revokeConfirmationLink, reissueConfirmationLink } from './repository';
import { paperScanKey } from './scan-key';
import { createPaperScanReader } from './scan-reader';
import { buildConfirmationSnapshot } from './snapshot';
import { inControl, inOrg } from './test-kit';
import { PAPER_NOTICE_VERSION, PAPER_STATEMENT_VERSION } from './texts';
import { unattendedOrg } from '../pg/with-tx';

// 紙本簽署從送簽到完成的整段流程（MIL-248）：簽署模組、紙本服務商、確認連結、公開入口、掃描檔讀取。
// 走簽署模組的真實介面，PGlite 加本機 FileStore。對方確認後送出的事件，必須讓合約完成，下游與線上相同。

let kit: RouteDb;
let dataDir: string;
let files: FileStore;

beforeAll(async () => {
  kit = await setupRouteDb();
}, 60_000);
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-flow-'));
  files = createLocalFileStore(dataDir);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const dbFor = (orgId: string): SigningDb => ({
  requestOrg: async () => unattendedOrg(orgId),
  inOrg: (ctx, fn) => withTx(ctx, fn),
  inControl: (fn) => withTx({ kind: 'control' }, fn),
});

const readScan = () => createPaperScanReader({ files, inControl: (fn) => withTx({ kind: 'control' }, fn), inOrg: (ctx, fn) => withTx(ctx, fn) });
const moduleA = () =>
  createSigningModule({
    provider: createMockProvider(),
    otherProviders: [createPaperProvider({ readScan: readScan() })],
    subscribers: { contract: createContractSubscriber() },
    files,
    db: dbFor(kit.orgA),
  });

const FIELDS = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  propertyAddress: '台北市大安區測試路 1 號',
} as ContractFields;
const document: SignableDocument = { fileName: '租賃合約-測試物件', pdf: new Uint8Array([37, 80, 68, 70]), pageSize: { width: 595.28, height: 841.89 } };
const signers: Signer[] = [
  { role: 'party_b', name: '王租客', email: 'tenant@example.com', signatureFields: [] },
  { role: 'party_a', name: '林房東', email: 'landlord@example.com', signatureFields: [] },
];
const SCAN = new TextEncoder().encode('%PDF-紙本掃描檔');

const statusOf = async (id: string) => (await inOrg(kit.orgA, (tx) => getContract(tx, id)))?.status;
const eventTypes = async (id: string) => (await inOrg(kit.orgA, (tx) => listContractEvents(tx, id))).map((e) => e.type);

// 紙本送簽，上傳掃描檔，替指定席位發連結。hostRole 是主辦方自己的席位
async function sentOnPaper(hostRole: 'party_a' | 'party_b' | null, seatRoles: Array<'party_a' | 'party_b'>) {
  const subject = { type: 'contract', id: newUlid() } as const;
  await inOrg(kit.orgA, (tx) =>
    tx.query(`INSERT INTO org.contracts (id, org_id, fields) VALUES ($1, current_setting('app.org_id', true), $2::jsonb)`, [subject.id, JSON.stringify(FIELDS)]),
  );
  const signing = moduleA();
  await signing.send(subject, document, signers, { method: 'paper' });
  const task = await inOrg(kit.orgA, async (tx) => {
    const { rows } = await tx.query<{ id: string; provider_task_ref: string }>('SELECT id, provider_task_ref FROM org.sign_tasks WHERE subject_id = $1', [subject.id]);
    return rows[0];
  });
  const signingId = newUlid();
  const key = paperScanKey(kit.orgA, signingId);
  await files.write(key, SCAN, { contentType: 'application/pdf' });
  const links: Record<string, { confirmationId: string; code: string }> = {};
  await inOrg(kit.orgA, async (tx) => {
    await recordPaperSigning(tx, {
      id: signingId,
      signTaskId: task.id,
      signedOn: '2026-11-01',
      declarations: { scanComplete: true, counterpartyInformed: true, authorized: true },
      declarationVersion: 'paper-declaration-v1',
      hostRole,
      scan: { key, sha256: sha256Hex(SCAN), byteSize: SCAN.length },
    });
    for (const role of seatRoles) {
      const { rows } = await tx.query<{ id: string }>('SELECT id FROM org.signers WHERE sign_task_id = $1 AND role = $2', [task.id, role]);
      const link = await issueConfirmationLink(tx, {
        paperSigningId: signingId,
        signerId: rows[0].id,
        snapshot: buildConfirmationSnapshot({ contractType: 'lease', fields: FIELDS, practiceName: '測試業者', seatRole: role }),
      });
      links[role] = { confirmationId: link.confirmationId, code: link.code };
    }
  });
  return { subject, signing, taskRef: task.provider_task_ref, taskId: task.id, signingId, links };
}

// 對方回答，再把事件送進簽署模組（與 route 的 handleAnswer 同一條路）
async function answer(
  signing: ReturnType<typeof moduleA>,
  code: string,
  kind: 'confirmed' | 'declined',
) {
  const result = await inControl((tx) =>
    answerConfirmation(tx, code, {
      answer: kind,
      noticeVersion: PAPER_NOTICE_VERSION,
      statementVersion: kind === 'confirmed' ? PAPER_STATEMENT_VERSION : undefined,
      userAgent: 'test',
    }),
  );
  if (result) await dispatchPaperEvent((input) => signing.ingestDirectEvent(input), result);
  return result;
}

describe('自管租賃：主辦方是出租人，對方是承租人一位', () => {
  it('對方確認後合約完成，已簽的 PDF 是業者上傳的掃描檔，簽署時間是確認的時間', async () => {
    const { subject, signing, links } = await sentOnPaper('party_a', ['party_b']);
    expect(await statusOf(subject.id)).not.toBe('completed');

    const result = await answer(signing, links.party_b.code, 'confirmed');

    expect(result).toMatchObject({ eventType: 'completed' });
    expect(await statusOf(subject.id)).toBe('completed');
    const progress = await signing.getProgress(subject);
    expect(progress?.signers.map((s) => s.status)).toEqual(['signed', 'signed']);
    expect(progress?.signers.map((s) => s.signedAt)).toEqual([result!.occurredAt.toISOString(), result!.occurredAt.toISOString()]);
    const download = await signing.downloadFile(subject, 'signed_pdf');
    expect(new TextDecoder().decode(download.bytes)).toBe('%PDF-紙本掃描檔');
    // 完成後連結作廢：頁面與掃描檔都讀不到
    expect(await inControl((tx) => viewConfirmation(tx, links.party_b.code))).toBeNull();
    expect(await inControl((tx) => readScanLocation(tx, links.party_b.code))).toBeNull();
  });

  it('對方否認後任務記為拒簽，合約拒簽，不再能確認', async () => {
    const { subject, signing, links } = await sentOnPaper('party_a', ['party_b']);
    await answer(signing, links.party_b.code, 'declined');

    expect((await signing.getProgress(subject))?.status).toBe('declined');
    expect(await statusOf(subject.id)).toBe('declined');
    expect(await eventTypes(subject.id)).toContain('declined');
    expect(await answer(signing, links.party_b.code, 'confirmed')).toBeNull();
  });

  it('逾期不視為確認：沒有回答就沒有任何事件，合約維持簽署中', async () => {
    const { subject, signing } = await sentOnPaper('party_a', ['party_b']);
    const inbox = await inControl((tx) => tx.query('SELECT 1 FROM control.inbox_messages'));
    expect(inbox.rows).toEqual([]);
    expect((await signing.getProgress(subject))?.status).toBe('in_progress');
  });
});

describe('代管租賃：兩位對方各自確認', () => {
  it('第一位確認時沒有事件，合約仍在簽署中。第二位確認後才完成', async () => {
    const { subject, signing, links } = await sentOnPaper(null, ['party_b', 'party_a']);

    const first = await answer(signing, links.party_b.code, 'confirmed');
    expect(first).toMatchObject({ eventType: null });
    expect(await statusOf(subject.id)).not.toBe('completed');
    expect((await inControl((tx) => tx.query('SELECT 1 FROM control.inbox_messages'))).rows).toEqual([]);

    const second = await answer(signing, links.party_a.code, 'confirmed');
    expect(second).toMatchObject({ eventType: 'completed' });
    expect(await statusOf(subject.id)).toBe('completed');
    expect((await inControl((tx) => tx.query('SELECT 1 FROM control.inbox_messages'))).rows).toHaveLength(1);
  });

  it('一位確認、一位否認：任務記為拒簽，合約不會完成', async () => {
    const { subject, signing, links } = await sentOnPaper(null, ['party_b', 'party_a']);
    await answer(signing, links.party_b.code, 'confirmed');
    await answer(signing, links.party_a.code, 'declined');

    expect(await statusOf(subject.id)).toBe('declined');
  });

  it('重送同一個確認：事件只處理一次（去重鍵相同）', async () => {
    const { subject, signing, links } = await sentOnPaper(null, ['party_b', 'party_a']);
    await answer(signing, links.party_b.code, 'confirmed');
    await answer(signing, links.party_a.code, 'confirmed');
    // 先確認的那位重送：資料庫回相同的事件與去重鍵，簽署模組回已收過
    const replay = await answer(signing, links.party_b.code, 'confirmed');
    expect(replay).toMatchObject({ eventType: 'completed' });
    expect((await inControl((tx) => tx.query('SELECT 1 FROM control.inbox_messages'))).rows).toHaveLength(1);
    expect(await statusOf(subject.id)).toBe('completed');
  });
});

describe('作廢與重發', () => {
  it('作廢後舊碼無效，重發的新碼可以確認並讓合約完成', async () => {
    const { subject, signing, signingId, links } = await sentOnPaper('party_a', ['party_b']);
    expect(await inOrg(kit.orgA, (tx) => revokeConfirmationLink(tx, links.party_b.confirmationId))).toBe(true);
    expect(await answer(signing, links.party_b.code, 'confirmed')).toBeNull();

    const reissued = await inOrg(kit.orgA, async (tx) => {
      const { rows } = await tx.query<{ signer_id: string }>('SELECT signer_id FROM org.paper_confirmations WHERE id = $1', [links.party_b.confirmationId]);
      return reissueConfirmationLink(tx, {
        paperSigningId: signingId,
        signerId: rows[0].signer_id,
        snapshot: buildConfirmationSnapshot({ contractType: 'lease', fields: FIELDS, practiceName: '測試業者', seatRole: 'party_b' }),
      });
    });
    await answer(signing, reissued.code, 'confirmed');
    expect(await statusOf(subject.id)).toBe('completed');
  });
});

describe('掃描檔讀取（紙本服務商的 readScan）', () => {
  it('讀回上傳的原檔', async () => {
    const { taskRef } = await sentOnPaper('party_a', ['party_b']);
    expect(new TextDecoder().decode((await readScan()(taskRef))!)).toBe('%PDF-紙本掃描檔');
  });

  it('找不到任務、沒有紙本簽署登記、檔案不在、雜湊不符，都回 null', async () => {
    expect(await readScan()('不存在的任務編號')).toBeNull();

    const missing = await sentOnPaper('party_a', ['party_b']);
    await files.delete(paperScanKey(kit.orgA, missing.signingId));
    expect(await readScan()(missing.taskRef)).toBeNull();

    const tampered = await sentOnPaper('party_a', ['party_b']);
    await files.write(paperScanKey(kit.orgA, tampered.signingId), new TextEncoder().encode('被換掉的檔案'), { contentType: 'application/pdf' });
    expect(await readScan()(tampered.taskRef)).toBeNull();

    // 送簽了但還沒有紙本簽署登記
    const subject = { type: 'contract', id: newUlid() } as const;
    await inOrg(kit.orgA, (tx) =>
      tx.query(`INSERT INTO org.contracts (id, org_id, fields) VALUES ($1, current_setting('app.org_id', true), $2::jsonb)`, [subject.id, JSON.stringify(FIELDS)]),
    );
    const signing = moduleA();
    await signing.send(subject, document, signers, { method: 'paper' });
    const ref = await inOrg(kit.orgA, async (tx) => (await tx.query<{ provider_task_ref: string }>('SELECT provider_task_ref FROM org.sign_tasks WHERE subject_id = $1', [subject.id])).rows[0].provider_task_ref);
    expect(await readScan()(ref)).toBeNull();
  });
});
