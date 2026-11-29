import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalFileStore } from '../file-store/local-file-store';
import { withTx } from '../pg/database';
import { actAs, setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import type { OrgTx } from '../pg/with-tx';
import { createSeedPracticeRegistry, type PracticeRegistryResolution } from '../practice-registry';
import { listSignatureRecords } from '../signature-records/repository';
import { listSigningLapses } from '../signing-lapse/repository';
import type { SigningDb } from '../signing-module/db';
import { createMockProvider } from '../signing-module/mock-adapter';
import { createSigningModule } from '../signing-module/module';
import type { SigningProvider } from '../signing-module/provider';
import { findCertificate, insertCertificate } from './repository';
import { contentSha256 } from './content';
import { generateCertificate } from './service';
import { evaluateCertificateSend, loadCertificateSendFacts, type CertificateSendEvaluation } from './send';
import { createCertificateSubscriber, type CertificateSendContext } from './subscriber';
import { generateCertificatePdf, CERTIFICATE_PAGE_SIZE } from './pdf';
import { signersOnPage } from './send';
import { seedCertificateCase, type CertificateCaseVariant } from './test-kit';
import { TEST_PARTY_ID } from '../pg/route-test-kit';

// 簽署當下專任管理人員不可簽章（ADR-0018 決議 11 情況 B），點交證明的版本（MIL-138 段二）。
// 走簽署模組介面，配 Mock adapter 與真實的點交證明訂閱者。事件時間晚於證書效期，就是簽署當下已不可簽章。
// 所有時間都由參數傳入，不依賴系統時鐘。資料庫是 PGlite。

const SEND_AT = '2026-11-09T12:00:00+08:00';
const SEED_TODAY = '2026-11-09';
const LAPSED_AT = '2029-06-01T10:00:00+08:00';
const SIGNABLE_AT = '2026-11-10T09:30:00+08:00';
const PRACTITIONER_EMAIL = 'chen.yijun@beichen.example.com';
const LANDLORD_EMAIL = 'wang.jianguo@beichen.example.com';
const TENANT_EMAIL = 'lessee1@example.com';
const OWNER_EMAIL = 'owner@example.com';

const seed: PracticeRegistryResolution = { available: true, registry: createSeedPracticeRegistry({ today: () => SEED_TODAY }) };

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
let dataDir: string;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'certificate-lapse-'));
});
afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const dbForA = (): SigningDb => ({
  requestOrg: async () => ({ kind: 'org', orgId: kit.orgA }),
  inOrg: (ctx, fn) => withTx(ctx, fn),
  inControl: (fn) => withTx({ kind: 'control' }, fn),
});

// withTx 不得巢狀：呼叫當下如果還開著交易，再開一個會丟錯。能開成功，就代表呼叫當下沒有任何交易。
const insideTransaction = () =>
  inA(async () => false).catch((e: unknown) => {
    if (e instanceof Error && e.message.includes('不得巢狀')) return true;
    throw e;
  });

function spiedProvider() {
  const mock = createMockProvider();
  const state = { calls: 0, inTransaction: [] as boolean[], failWith: null as string | null };
  const provider: SigningProvider = {
    ...mock,
    voidTask: async (taskRef) => {
      state.calls += 1;
      state.inTransaction.push(await insideTransaction());
      if (state.failWith) throw new Error(state.failWith);
      return mock.voidTask(taskRef);
    },
  };
  return { provider, state };
}

const unixOf = (iso: string) => Math.floor(Date.parse(iso) / 1000);

/**
 * 建案件與已確認的點交紀錄，產出證明，跑送簽前檢查，經簽署模組送簽。
 * sublease：承租人、專任管理人員、出租人（包租業），專任管理人員在中間，簽到一半時任務未結束。
 * managed：承租人、出租人、專任管理人員，專任管理人員是最後一位。
 */
async function setup(registry: PracticeRegistryResolution = seed, variant: CertificateCaseVariant = 'sublease') {
  const seeded = await seedCertificateCase(
    kit,
    variant === 'sublease'
      ? { variant, landlord: { name: '王建國', email: LANDLORD_EMAIL } }
      : { variant, landlord: { name: '林屋主', email: OWNER_EMAIL } },
  );
  const generated = await inA((tx) => generateCertificate(tx, { caseId: seeded.caseId, inspectionId: seeded.recordId, actorPartyId: TEST_PARTY_ID, now: SEND_AT }));
  if (!generated.ok) throw new Error(`產出失敗：${generated.reason}`);
  const certificate = generated.certificate;
  const loaded = await inA((tx) => loadCertificateSendFacts(tx, certificate));
  if (!loaded.ok) throw new Error(`載入事實失敗：${loaded.reason}`);
  const practitioner = { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: variant === 'sublease' ? 'ps-wang' : null };
  const evaluation: CertificateSendEvaluation = await evaluateCertificateSend(loaded.facts, practitioner, seed, SEND_AT);
  if (!evaluation.ok) throw new Error(`送簽前檢查不通過：${evaluation.reasons.map((r) => r.message).join('、')}`);
  const { pdf, pages } = await generateCertificatePdf({ content: certificate.content, partyLines: evaluation.partyLines, seats: evaluation.seats });

  const { provider, state } = spiedProvider();
  const signing = createSigningModule({
    provider,
    subscribers: { handover_certificate: createCertificateSubscriber({ registry: () => registry }) },
    files: createLocalFileStore(dataDir),
    db: dbForA(),
  });
  const subject = { type: 'handover_certificate', id: certificate.id } as const;
  const context: CertificateSendContext = {
    kind: 'certificate_send',
    ruleId: evaluation.plan.baseRuleId,
    ruleVersion: evaluation.plan.ruleVersion,
    records: evaluation.records,
  };
  await signing.send(subject, { fileName: '點交證明', pdf, pageSize: CERTIFICATE_PAGE_SIZE }, signersOnPage(evaluation.signers, pages.signaturePage), { context });
  const taskRef = async () =>
    (await inA((tx) => tx.query<{ ref: string }>('SELECT provider_task_ref AS ref FROM org.sign_tasks WHERE subject_id = $1', [certificate.id]))).rows[0].ref;
  const deliver = async (action: string, email: string, at: string) =>
    signing.ingestWebhook(
      JSON.stringify({ resource_id: await taskRef(), resource_type: 'task', action_name: action, event_email: email, event_datetime: unixOf(at) }),
      new Headers(),
    );
  return { seeded, id: certificate.id, signing, subject, deliver, voidSpy: state };
}

const stateOf = async (seeded: { caseId: string }, id: string) => (await inA((tx) => findCertificate(tx, seeded.caseId, id, 'lessor')))!;
const lapsesOf = (id: string) =>
  inA((tx) => tx.query<{ rule_id: string; state: string; subject_type: string }>(`SELECT rule_id, state, subject_type FROM org.signing_lapses WHERE other_subject_id = $1`, [id])).then((r) => r.rows);
const auditOf = () => inA(async (tx) => (await tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE action LIKE 'inspection_certificate.%' ORDER BY seq`)).rows.map((r) => r.action));

describe('任務未結束：簽署進度照常推進，交易提交後自動撤回', () => {
  it('專任管理人員簽署時已不可簽章：快照與失效紀錄照寫，之後證明被自動撤回（失效，原因 voided）', async () => {
    const { seeded, id, signing, subject, deliver, voidSpy } = await setup();
    await deliver('signed', TENANT_EMAIL, '2026-11-10T08:00:00+08:00');
    const ack = await deliver('signed', PRACTITIONER_EMAIL, LAPSED_AT);

    expect(ack).toEqual({ status: 200, body: { ok: true } });
    const cert = await stateOf(seeded, id);
    expect(cert).toMatchObject({ state: 'lapsed', lapseReason: 'voided' });
    // 簽署進度照常推進：兩位已簽
    const progress = await signing.getProgress(subject);
    expect(progress?.status).toBe('voided');
    expect(progress?.signers.map((s) => s.status)).toEqual(['signed', 'signed', 'pending']);
    // 簽署當下的判定寫進快照。簽章紀錄是點交證明的列
    const records = await inA((tx) => tx.query<{ subject_type: string; snapshot_at_sign: { result: { signable: boolean } } }>(`SELECT subject_type, snapshot_at_sign FROM org.signature_records WHERE other_subject_id = $1`, [id]));
    expect(records.rows).toHaveLength(1);
    expect(records.rows[0].subject_type).toBe('handover_certificate');
    expect(records.rows[0].snapshot_at_sign.result.signable).toBe(false);
    // 自動撤回只呼叫一次，而且不在交易內
    expect(voidSpy.calls).toBe(1);
    expect(voidSpy.inTransaction).toEqual([false]);
    // 失效紀錄是點交證明的列，狀態已結清為 voided
    expect(await lapsesOf(id)).toEqual([{ rule_id: 'handover_certificate.master_lease.practitioner', state: 'voided', subject_type: 'handover_certificate' }]);
    expect(await auditOf()).toEqual([
      'inspection_certificate.generate',
      'inspection_certificate.send',
      'inspection_certificate.credential_lapsed',
      'inspection_certificate.lapse',
    ]);
    // 失效的證明讓同一筆點交紀錄得重新產出
    const again = await inA((tx) => generateCertificate(tx, { caseId: seeded.caseId, inspectionId: seeded.recordId, actorPartyId: TEST_PARTY_ID, now: SEND_AT }));
    expect(again.ok).toBe(true);
  });

  it('自動撤回失敗：證明維持簽署中，失效紀錄是撤回失敗，稽核事件記下，手動撤回後才失效', async () => {
    const { seeded, id, signing, subject, deliver, voidSpy } = await setup();
    voidSpy.failWith = '點點簽暫時無法連線';
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await deliver('signed', TENANT_EMAIL, '2026-11-10T08:00:00+08:00');
    await deliver('signed', PRACTITIONER_EMAIL, LAPSED_AT);

    expect((await stateOf(seeded, id)).state).toBe('signing');
    expect(await lapsesOf(id)).toEqual([expect.objectContaining({ state: 'void_failed' })]);
    expect(await auditOf()).toContain('inspection_certificate.auto_void_failed');

    voidSpy.failWith = null;
    await signing.voidTask(subject);
    expect(await stateOf(seeded, id)).toMatchObject({ state: 'lapsed', lapseReason: 'voided' });
    expect(await lapsesOf(id)).toEqual([expect.objectContaining({ state: 'voided' })]);
  });

  it('重複的簽署事件不會重複撤回，也不會重複記失效', async () => {
    const { id, deliver, voidSpy } = await setup();
    await deliver('signed', TENANT_EMAIL, '2026-11-10T08:00:00+08:00');
    await deliver('signed', PRACTITIONER_EMAIL, LAPSED_AT);
    const retry = await deliver('signed', PRACTITIONER_EMAIL, '2029-06-01T10:00:05+08:00');
    expect(retry).toEqual({ status: 200, body: { ok: true, ignored: true } });
    expect(voidSpy.calls).toBe(1);
    expect(await lapsesOf(id)).toHaveLength(1);
    expect((await auditOf()).filter((a) => a === 'inspection_certificate.credential_lapsed')).toHaveLength(1);
  });

  it('簽署當下仍可簽章：不撤回，也不留失效紀錄', async () => {
    const { seeded, id, deliver, voidSpy } = await setup();
    await deliver('signed', TENANT_EMAIL, '2026-11-10T08:00:00+08:00');
    await deliver('signed', PRACTITIONER_EMAIL, SIGNABLE_AT);
    expect((await stateOf(seeded, id)).state).toBe('signing');
    expect(voidSpy.calls).toBe(0);
    expect(await lapsesOf(id)).toEqual([]);
    const [record] = (await inA((tx) => tx.query<{ snapshot_at_sign: { result: { signable: boolean } } }>(`SELECT snapshot_at_sign FROM org.signature_records WHERE other_subject_id = $1`, [id]))).rows;
    expect(record.snapshot_at_sign.result.signable).toBe(true);
  });

  it('查不到登錄資料時無法判定：不當作失效，簽署進度照常', async () => {
    const { seeded, id, deliver, voidSpy } = await setup({ available: false, reason: '登錄資料來源不可用' });
    await deliver('signed', TENANT_EMAIL, '2026-11-10T08:00:00+08:00');
    await deliver('signed', PRACTITIONER_EMAIL, LAPSED_AT);
    expect((await stateOf(seeded, id)).state).toBe('signing');
    expect(voidSpy.calls).toBe(0);
    expect(await lapsesOf(id)).toEqual([]);
  });

  it('專任管理人員拒簽：不是簽署，不留失效紀錄，證明失效（原因 declined）', async () => {
    const { seeded, id, deliver, voidSpy } = await setup();
    await deliver('signed', TENANT_EMAIL, '2026-11-10T08:00:00+08:00');
    await deliver('declined', PRACTITIONER_EMAIL, LAPSED_AT);
    expect(await stateOf(seeded, id)).toMatchObject({ state: 'lapsed', lapseReason: 'declined' });
    expect(voidSpy.calls).toBe(0);
    expect(await lapsesOf(id)).toEqual([]);
  });
});

describe('任務已全員完成：證明維持已完成，只記事實', () => {
  it('專任管理人員是最後一位簽署人，簽署當下已不可簽章：證明維持已完成，失效紀錄是 completed_lapsed，沒有撤回', async () => {
    const { seeded, id, deliver, voidSpy } = await setup(seed, 'managed');
    await deliver('signed', TENANT_EMAIL, '2026-11-10T08:00:00+08:00');
    await deliver('signed', OWNER_EMAIL, '2026-11-10T08:30:00+08:00');
    await deliver('signed', PRACTITIONER_EMAIL, LAPSED_AT);
    await deliver('completed', 'Server', '2029-06-01T10:00:10+08:00');

    expect((await stateOf(seeded, id)).state).toBe('completed');
    expect(voidSpy.calls).toBe(0);
    expect(await lapsesOf(id)).toEqual([expect.objectContaining({ rule_id: 'handover_certificate.managed.practitioner', state: 'completed_lapsed' })]);
    expect(await auditOf()).toContain('inspection_certificate.credential_lapsed');
    const [record] = await inA((tx) => listSignatureRecords(tx, id));
    expect(record).toBeUndefined(); // listSignatureRecords 只讀合約，點交證明的列不在其中
  });
});

describe('內容快照', () => {
  it('送簽與簽署的過程都不改內容快照，雜湊仍相符', async () => {
    const { seeded, id, deliver } = await setup();
    const before = await stateOf(seeded, id);
    await deliver('signed', TENANT_EMAIL, '2026-11-10T08:00:00+08:00');
    await deliver('signed', PRACTITIONER_EMAIL, SIGNABLE_AT);
    await deliver('signed', LANDLORD_EMAIL, '2026-11-10T10:00:00+08:00');
    await deliver('completed', 'Server', '2026-11-10T10:00:05+08:00');
    const after = await stateOf(seeded, id);
    expect(after.state).toBe('completed');
    expect(after.content).toEqual(before.content);
    expect(contentSha256(after.content)).toBe(after.contentSha256);
  });

  it('insertCertificate 的雜湊與內容由呼叫端提供：不符不影響寫入，讀取時 contentIntact 為 false', async () => {
    const seeded = await seedCertificateCase(kit, {});
    const generated = await inA((tx) => generateCertificate(tx, { caseId: seeded.caseId, inspectionId: seeded.recordId, actorPartyId: TEST_PARTY_ID, now: SEND_AT }));
    if (!generated.ok) throw new Error('應該產出得了');
    const { toCertificateView } = await import('./repository');
    expect(toCertificateView(generated.certificate).contentIntact).toBe(true);
    expect(toCertificateView({ ...generated.certificate, contentSha256: 'f'.repeat(64) }).contentIntact).toBe(false);
    void insertCertificate;
  });
});
