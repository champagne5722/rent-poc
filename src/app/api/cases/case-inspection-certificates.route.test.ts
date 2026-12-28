import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { seedCertificateCase, type CertificateCaseSeed, type CertificateSeedOptions } from '@/lib/inspection-certificates/test-kit';
import { certificateSubject, signing } from '@/lib/signing-module';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { OrgRole } from '@/lib/request-context';
import { GET as getList, POST as postGenerate } from './[id]/inspections/[inspectionId]/certificates/route';
import { GET as getOne } from './[id]/inspections/[inspectionId]/certificates/[certId]/route';
import { GET as getOptions } from './[id]/inspections/[inspectionId]/certificates/[certId]/practitioner-options/route';
import { POST as postCheck } from './[id]/inspections/[inspectionId]/certificates/[certId]/check/route';
import { POST as postSend } from './[id]/inspections/[inspectionId]/certificates/[certId]/send/route';
import { POST as postVoid } from './[id]/inspections/[inspectionId]/certificates/[certId]/void/route';
import { POST as postStartMoveOut } from './[id]/move-out/route';
import { POST as postReevaluate } from './[id]/move-out/reevaluate/route';
import { GET as getPreview } from './[id]/inspections/[inspectionId]/certificates/[certId]/pdf/route';
import { GET as getSigned } from './[id]/inspections/[inspectionId]/certificates/[certId]/signed-pdf/route';
import { GET as tenantList } from '../tenant/cases/[id]/inspection-certificates/route';
import { GET as tenantSigned } from '../tenant/cases/[id]/inspection-certificates/[certId]/signed-pdf/route';

// 點交證明的 route 與簽署整合（MIL-138 段二）。接縫是 route handler 的 response body。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。簽署走 mock 模式，簽署事件用 signing.simulateEvent。
// 送簽前檢查用 seed 的登錄資料：北辰的陳怡君（專任管理人員，可簽章）、吳家豪（不是專任）、周大衛（證書已失效）。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-inspection-certificates-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });

const listCtx = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const certCtx = (id: string, inspectionId: string, certId: string) => ({ params: Promise.resolve({ id, inspectionId, certId }) });
const tenantCtx = (id: string) => ({ params: Promise.resolve({ id }) });
const tenantCertCtx = (id: string, certId: string) => ({ params: Promise.resolve({ id, certId }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });

// 預設的案件是轉租案件：租賃代管案件的業者路徑要等 MIL-212 載入委託事實，authorize() 現在回 no_mandate_link。
// 租賃代管的簽署序列由 certificate-lapse.integration.test.ts（不經 authorize）與規則表測試涵蓋。
// 轉租案件的包租業是甲方，合約上的甲方必須是登錄的當事人簽署人王建國
const CHEN = { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: 'ps-wang' };
const CHEN_AS_PARTY = { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: 'ps-chen' };
const WANG_AS_PARTY = { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: 'ps-wang' };

type Seeded = CertificateCaseSeed;
const WANG = { name: '王建國', email: 'wang.jianguo@beichen.example.com' };
const seedCase = (opts: CertificateSeedOptions = {}) => {
  const variant = opts.variant ?? 'sublease';
  return seedCertificateCase(kit, { variant, landlord: variant === 'sublease' ? WANG : undefined, ...opts });
};

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);

const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });
const asOrg = (orgId: string, partyId = TEST_PARTY_ID, role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId, role, requestId: 't' });

async function generate(seed: Seeded): Promise<string> {
  const res = await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId));
  expect(res.status).toBe(201);
  return (await json(res)).data.id as string;
}

const send = (seed: Seeded, certId: string, body?: unknown) => postSend(jsonReq('POST', body), certCtx(seed.caseId, seed.recordId, certId));
const check = (seed: Seeded, certId: string, body?: unknown) => postCheck(jsonReq('POST', body), certCtx(seed.caseId, seed.recordId, certId));
const stateOf = async (seed: Seeded, certId: string) => (await json(await getOne(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, certId)))).data.state as string;

const auditActions = () =>
  inA(async (tx) => (await tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE action LIKE 'inspection_certificate.%' ORDER BY seq`)).rows.map((r) => r.action));

/** 簽署模組給的簽署序列。 */
async function progress(certId: string) {
  return (await signing.getProgress(certificateSubject(certId)))!;
}

/** 讓簽署走到全員完成：每位簽署人各一次 signed，再一次 completed。 */
async function signAll(certId: string): Promise<void> {
  const subject = certificateSubject(certId);
  const total = (await progress(certId)).signers.length;
  for (let i = 0; i < total; i++) await signing.simulateEvent(subject, 'signed');
  await signing.simulateEvent(subject, 'completed');
}

describe('POST .../certificates：產出', () => {
  it('201：從已確認的入住點交產出一列證明，狀態 generated，內容是紀錄當下的快照，雜湊相符', async () => {
    const seed = await seedCase();
    const res = await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId));
    expect(res.status).toBe(201);
    const { data } = await json(res);
    expect(data).toMatchObject({ caseId: seed.caseId, inspectionId: seed.recordId, kind: 'move_in', state: 'generated', lapseReason: null, ruleId: null, ruleVersion: null, contentIntact: true });
    expect(data.content).toMatchObject({
      version: 1,
      caseKind: 'sublease',
      caseTitle: '信義路三段 3 樓',
      inspection: { id: seed.recordId, kind: 'move_in', state: 'confirmed', inspectedOn: '2026-12-01' },
      meters: { electricity: 1234.5, gas: 56, water: null },
    });
    expect(data.content.rows).toEqual([{ rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', condition: '正常', note: '' }]);
    expect(data.content.photos).toHaveLength(1);
    expect(data.content.photos[0]).toMatchObject({ rowNo: 0, caption: '冷氣外觀', fileName: 'ac.jpg', sha256: 'a'.repeat(64) });
    expect(await auditActions()).toEqual(['inspection_certificate.generate']);
  });

  it('退租點交也能產出（決定 3）', async () => {
    const seed = await seedCase({ recordKind: 'move_out', state: 'move_out' });
    const res = await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId));
    expect(res.status).toBe(201);
    expect((await json(res)).data.kind).toBe('move_out');
  });

  it('同一筆點交紀錄已有有效的證明：409 already_live，失效後可以重新產出新的一列', async () => {
    const seed = await seedCase();
    const first = await generate(seed);
    const again = await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId));
    expect(again.status).toBe(409);
    expect((await json(again)).code).toBe('already_live');
    // 送簽前作廢之後，重新產出新的一列
    expect((await postVoid(jsonReq('POST'), certCtx(seed.caseId, seed.recordId, first))).status).toBe(200);
    const second = await generate(seed);
    expect(second).not.toBe(first);
    const list = (await json(await getList(jsonReq('GET'), listCtx(seed.caseId, seed.recordId)))).data;
    expect(list.map((c: { id: string; state: string }) => [c.id, c.state])).toEqual([
      [second, 'generated'],
      [first, 'lapsed'],
    ]);
  });

  it('點交紀錄還在草稿或待承租人確認：409 not_certifiable', async () => {
    for (const record of ['draft', 'pending'] as const) {
      const seed = await seedCase({ record });
      const res = await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId));
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe('not_certifiable');
    }
  });

  it('租賃自管案件沒有點交證明（不送簽，由雙方確認）：409 not_applicable', async () => {
    const seed = await seedCase({ variant: 'self_managed' });
    const res = await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('not_applicable');
  });

  it('包租案件與轉租案件也能產出（業者主辦的案件，決定 3、4）', async () => {
    for (const variant of ['master_lease', 'sublease'] as const) {
      const seed = await seedCase({ variant });
      expect((await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId))).status).toBe(201);
    }
  });

  it('紀錄不存在、別的案件的紀錄：404 點交紀錄不存在', async () => {
    const seed = await seedCase();
    const other = await seedCase();
    const wrong = await postGenerate(jsonReq('POST'), listCtx(seed.caseId, other.recordId));
    expect(wrong.status).toBe(404);
    const missing = await postGenerate(jsonReq('POST'), listCtx(seed.caseId, newUlid()));
    expect(missing.status).toBe(404);
  });

  it('權限：別的組織、承租人、唯讀角色、格式錯誤的 ID 都是同一個 404 或 403', async () => {
    const seed = await seedCase();
    asOrg(kit.orgB);
    expect(await snap(await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId)))).toEqual(NOT_FOUND);
    asOrg(kit.orgA, TEST_PARTY_ID, 'viewer');
    expect((await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId))).status).toBe(404);
    asTenant(seed.lessees['lessee1@example.com']);
    expect((await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId))).status).toBe(403);
    actAs(kit.orgA);
    expect(await snap(await postGenerate(jsonReq('POST'), listCtx('not-a-ulid', seed.recordId)))).toEqual(NOT_FOUND);
  });

  it('案件不在 active 或 move_out：被動作表擋下（404）', async () => {
    const seed = await seedCase({ state: 'closed' });
    expect(await snap(await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId)))).toEqual(NOT_FOUND);
  });
});

describe('POST .../certificates/[certId]/check：送簽前檢查', () => {
  it('沒有專任管理人員：列出原因，不能送簽', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    const body = (await json(await check(seed, id))).data;
    expect(body.ok).toBe(false);
    expect(body.reasons.map((r: { code: string }) => r.code)).toEqual(['practitioner_not_assigned']);
    expect(body.reasons[0].message).toContain('尚未指派');
  });

  it('專任管理人員不是專任、證書已失效：原因一次列完，不建立簽署任務', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    const wu = await send(seed, id, { practitioner: { entityId: 'org-pe-beichen', practitionerId: 'pr-wu' } });
    expect(wu.status).toBe(400);
    expect((await json(wu)).reasons.map((r: { code: string }) => r.code)).toContain('not_full_time');
    const zhou = await send(seed, id, { practitioner: { entityId: 'org-pe-beichen', practitionerId: 'pr-zhou' } });
    expect(zhou.status).toBe(400);
    expect((await json(zhou)).reasons.map((r: { code: string }) => r.code)).toContain('credential_not_signable');
    expect(await signing.getProgress(certificateSubject(id))).toBeNull();
    expect(await stateOf(seed, id)).toBe('generated');
  });

  it('負責人沒有管理人員證書：原因是沒有證書', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    const res = await send(seed, id, { practitioner: { entityId: 'org-pe-beichen', practitionerId: 'pr-zhang' } });
    expect(res.status).toBe(400);
    expect((await json(res)).reasons.map((r: { code: string }) => r.code)).toContain('certificate_missing');
  });

  it('通過時列出簽署順序：承租人、專任管理人員、包租業，文件上用法定稱謂', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    const body = (await json(await check(seed, id, { practitioner: CHEN }))).data;
    expect(body).toMatchObject({ ok: true, sendable: true, reasons: [] });
    expect(body.signers).toEqual([
      { role: 'party_b', title: '承租人', name: '王大同' },
      { role: 'practitioner', title: '執業人員', name: '陳怡君' },
      { role: 'party_a', title: '包租業', name: '王建國' },
    ]);
  });

  it('body 的 practitioner 格式不對：400', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    expect((await check(seed, id, { practitioner: 'pr-chen' })).status).toBe(400);
    expect((await check(seed, id, { practitioner: { entityId: 'org-pe-beichen' } })).status).toBe(400);
    expect((await check(seed, id, { practitioner: { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: 5 } })).status).toBe(400);
  });

  it('查不到的人、別的執業主體的人：回報原因，不洩漏別人的資料', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    const res = await send(seed, id, { practitioner: { entityId: 'org-pe-beichen', practitionerId: 'pr-nobody' } });
    expect(res.status).toBe(400);
    expect((await json(res)).reasons.map((r: { code: string }) => r.code)).toContain('practitioner_not_found');
  });
});

describe('GET .../certificates/[certId]/practitioner-options：專任管理人員的候選清單（MIL-138 畫面段）', () => {
  const options = (seed: Seeded, certId: string) => getOptions(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, certId));

  it('轉租案件：席位的規則列與當事人簽署人，候選人只有可簽章的專任管理人員，沒有 email', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    const res = await options(seed, id);
    expect(res.status).toBe(200);
    const { data } = await json(res);
    expect(data).toMatchObject({ available: true, registryKind: 'seed' });
    expect(data.seats).toHaveLength(1);
    const seat = data.seats[0];
    expect(seat).toMatchObject({ ruleId: 'handover_certificate.master_lease.practitioner', partyRole: 'party_a', licenseKind: 'master_lease' });
    const beichen = seat.entities.find((e: { id: string }) => e.id === 'org-pe-beichen');
    expect(beichen.partySigners.map((p: { id: string }) => p.id)).toContain('ps-wang');
    const picks = beichen.practitioners.map((p: { id: string }) => p.id);
    expect(picks).toContain('pr-chen');
    // 不是專任與證書已失效的人不列
    expect(picks).not.toContain('pr-wu');
    expect(picks).not.toContain('pr-zhou');
    expect(JSON.stringify(data)).not.toContain('@');
  });

  it('包租案件：席位的當事人角色是乙方（包租業）', async () => {
    const seed = await seedCase({ variant: 'master_lease', tenant: WANG });
    const id = await generate(seed);
    const { data } = await json(await options(seed, id));
    expect(data.seats[0]).toMatchObject({ ruleId: 'handover_certificate.lessee_master_lessor.practitioner', partyRole: 'party_b' });
  });

  it('只有尚未送簽的證明：送簽後、失效後都是 409 wrong_state', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    expect((await send(seed, id, { practitioner: CHEN })).status).toBe(200);
    const signing = await options(seed, id);
    expect(signing.status).toBe(409);
    expect((await json(signing)).code).toBe('wrong_state');
    await postVoid(jsonReq('POST'), certCtx(seed.caseId, seed.recordId, id));
    expect((await options(seed, id)).status).toBe(409);
  });

  it('權限與送簽相同：別的組織、唯讀角色、格式錯誤的 ID 是 404，承租人是 403', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    asOrg(kit.orgB);
    expect(await snap(await options(seed, id))).toEqual(NOT_FOUND);
    asOrg(kit.orgA, TEST_PARTY_ID, 'viewer');
    expect((await options(seed, id)).status).toBe(404);
    asTenant(seed.lessees['lessee1@example.com']);
    expect((await options(seed, id)).status).toBe(403);
    actAs(kit.orgA);
    expect(await snap(await options(seed, 'not-a-ulid'))).toEqual(NOT_FOUND);
  });

  it('證明不存在、屬於別筆點交紀錄：404', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    expect((await options(seed, newUlid())).status).toBe(404);
    const other = await seedCase();
    expect((await getOptions(jsonReq('GET'), certCtx(seed.caseId, other.recordId, id))).status).toBe(404);
  });

  it('租賃自管案件沒有證明可選人：產出就是 409，查不到證明', async () => {
    const seed = await seedCase({ variant: 'self_managed' });
    expect((await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId))).status).toBe(409);
    expect((await options(seed, newUlid())).status).toBe(404);
  });
});

describe('轉租案件：送簽到完成', () => {
  it('送簽：簽署任務三位簽署人，簽章紀錄與規則列在同一個交易寫入，規則表版本是目前的版本', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    const res = await send(seed, id, { practitioner: CHEN });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: { id, mock: true, notices: [] } });

    const p = await progress(id);
    expect(p.signers.map((s) => [s.role, s.name])).toEqual([
      ['party_b', '王大同'],
      ['practitioner', '陳怡君'],
      ['party_a', '王建國'],
    ]);
    expect(p.currentSigner).toMatchObject({ role: 'party_b', email: 'lessee1@example.com' });
    const cert = (await json(await getOne(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id)))).data;
    expect(cert).toMatchObject({ state: 'signing', ruleId: 'handover_certificate.master_lease', ruleVersion: 4 });
    expect(cert.sentAt).toBeTruthy();

    const records = await inA((tx) =>
      tx.query(`SELECT subject_type, contract_id, other_subject_id, rule_id, rule_version, statute_ref, practitioner_id, snapshot_at_sign FROM org.signature_records`),
    );
    expect(records.rows).toEqual([
      {
        subject_type: 'handover_certificate',
        contract_id: null,
        other_subject_id: id,
        rule_id: 'handover_certificate.master_lease.practitioner',
        rule_version: 4,
        statute_ref: '§32 第 4 款',
        practitioner_id: 'pr-chen',
        snapshot_at_sign: null,
      },
    ]);
    expect(await auditActions()).toEqual(['inspection_certificate.generate', 'inspection_certificate.send']);
    // 送簽稽核事件記實際送出的驗證方式與簽署人數量，供對帳（#533）。簽署人驗證設定預設是空清單。只放這兩項，不放姓名、號碼與 email
    const { rows: sent } = await inA((tx) => tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM audit.events WHERE action = 'inspection_certificate.send'`));
    expect(sent[0].payload).toMatchObject({ verifyMethods: [], signerCount: (await progress(id)).signers.length });
    expect(JSON.stringify(sent[0].payload)).not.toMatch(/@|phone/);
  });

  it('送簽後不能再送、不能預覽（409）；重送的簽署任務不會建第二個', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    await send(seed, id, { practitioner: CHEN });
    const again = await send(seed, id, { practitioner: CHEN });
    expect(again.status).toBe(409);
    expect((await getPreview(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id))).status).toBe(409);
  });

  it('簽完：全員完成之後證明標成已完成，簽章紀錄補上簽署當下的判定，已簽 PDF 可下載', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    await send(seed, id, { practitioner: CHEN });
    await signAll(id);

    expect(await stateOf(seed, id)).toBe('completed');
    const cert = (await json(await getOne(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id)))).data;
    expect(cert.completedAt).toBeTruthy();
    const { rows } = await inA((tx) => tx.query<{ snapshot_at_sign: { result: { signable: boolean } } | null }>(`SELECT snapshot_at_sign FROM org.signature_records`));
    expect(rows[0].snapshot_at_sign?.result.signable).toBe(true);
    expect(await auditActions()).toEqual(['inspection_certificate.generate', 'inspection_certificate.send', 'inspection_certificate.complete']);

    const pdf = await getSigned(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id));
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('點交紀錄標示已有簽完的證明；完成之前沒有（退租點交的前提檢查用）', async () => {
    const { hasCompletedCertificate, listInspectionIdsWithCompletedCertificate } = await import('@/lib/inspection-certificates');
    const seed = await seedCase();
    const id = await generate(seed);
    await send(seed, id, { practitioner: CHEN });
    expect(await inA((tx) => hasCompletedCertificate(tx, seed.caseId, seed.recordId))).toBe(false);
    await signAll(id);
    expect(await inA((tx) => hasCompletedCertificate(tx, seed.caseId, seed.recordId))).toBe(true);
    expect(await inA((tx) => listInspectionIdsWithCompletedCertificate(tx, seed.caseId))).toEqual([seed.recordId]);
    // 已完成的證明不能撤回
    const voided = await postVoid(jsonReq('POST'), certCtx(seed.caseId, seed.recordId, id));
    expect(voided.status).toBe(409);
    // 完成之後同一筆紀錄不能再產出
    expect((await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId))).status).toBe(409);
  });

  it('退租點交的證明全員完成：案件由 move_out 進入 settling（MIL-136 的推進前提，轉租案件要等點交證明）', async () => {
    const seed = await seedCase({ recordKind: 'move_out', state: 'move_out' });
    const id = await generate(seed);
    await send(seed, id, { practitioner: CHEN });
    const caseState = async () => (await inA((tx) => tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [seed.caseId]))).rows[0].state;
    await signing.simulateEvent(certificateSubject(id), 'signed');
    expect(await caseState()).toBe('move_out'); // 簽到一半不推進
    const rest = (await progress(id)).signers.length - 1;
    for (let i = 0; i < rest; i++) await signing.simulateEvent(certificateSubject(id), 'signed');
    await signing.simulateEvent(certificateSubject(id), 'completed');
    expect(await stateOf(seed, id)).toBe('completed');
    expect(await caseState()).toBe('settling');
  });

  it('證明已全員完成、案件卻沒有推進（#1720，修正之前留下的資料）：重新檢查後進結算中；回到生效中的，再發起退租的當下進結算中', async () => {
    const seed = await seedCase({ recordKind: 'move_out', state: 'move_out' });
    const id = await generate(seed);
    await send(seed, id, { practitioner: CHEN });
    await signAll(id);
    const caseCtx = { params: Promise.resolve({ id: seed.caseId }) };
    const setState = (state: string) => inA((tx) => tx.query(`UPDATE org.cases SET state = $2 WHERE id = $1`, [seed.caseId, state]));
    const caseState = async () => (await inA((tx) => tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [seed.caseId]))).rows[0].state;
    expect(await caseState()).toBe('settling');

    // 證明完成的那一刻案件不在退租中，之後才進退租中：推進的前提從資料庫讀得到已完成的證明
    await setState('move_out');
    const again = await postReevaluate(jsonReq('POST'), caseCtx);
    expect({ status: again.status, body: await again.json() }).toEqual({ status: 200, body: { data: { state: 'settling', via: 'certificate_completed' } } });
    expect(await caseState()).toBe('settling');

    await setState('active');
    const started = await postStartMoveOut(jsonReq('POST'), caseCtx);
    expect(started.status).toBe(200);
    // 回應的 state 是發起退租這個動作造成的轉移；案件在同一個交易接著被推進，讀案件才看得到
    expect((await started.json()).data.state).toBe('move_out');
    expect(await caseState()).toBe('settling');
  });

  it('入住點交的證明完成不動案件狀態', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    await send(seed, id, { practitioner: CHEN });
    await signAll(id);
    expect((await inA((tx) => tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [seed.caseId]))).rows[0].state).toBe('active');
  });

  it('簽署未完成時下載已簽 PDF：409', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    await send(seed, id, { practitioner: CHEN });
    expect((await getSigned(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id))).status).toBe(409);
  });

  it('草稿預覽：已產出尚未送簽的證明回 PDF，專任管理人員留底線', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    const res = await getPreview(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('多位承租人全部是簽署人：承租人依序在出租人之前，簽章紀錄的位置跟著後移', async () => {
    const seed = await seedCase({
      lessees: [
        { email: 'lessee1@example.com', name: '王大同' },
        { email: 'lessee2@example.com', name: '李共同' },
      ],
    });
    const id = await generate(seed);
    expect((await send(seed, id, { practitioner: CHEN })).status).toBe(200);
    const p = await progress(id);
    expect(p.signers.map((s) => [s.role, s.name])).toEqual([
      ['party_b', '王大同'],
      ['party_b', '李共同'],
      ['practitioner', '陳怡君'],
      ['party_a', '王建國'],
    ]);
    // 簽章紀錄參照的簽署人是執業人員那一位（第 3 位）
    const { rows } = await inA((tx) =>
      tx.query<{ role: string; position: number }>(`SELECT s.role, s.position FROM org.signature_records r JOIN org.signers s ON s.id = r.signer_id`),
    );
    expect(rows).toEqual([{ role: 'practitioner', position: 2 }]);
    await signAll(id);
    expect(await stateOf(seed, id)).toBe('completed');
  });
});

describe('轉租案件與包租案件的其他情形', () => {
  it('轉租案件：包租業的當事人簽署人與合約上的甲方不同，擋下', async () => {
    const seed = await seedCase({ landlord: { name: '李淑芬', email: 'li.shufen@beichen.example.com' } });
    const id = await generate(seed);
    const res = await send(seed, id, { practitioner: WANG_AS_PARTY });
    expect(res.status).toBe(400);
    expect((await json(res)).reasons.map((r: { code: string }) => r.code)).toContain('party_signer_mismatch');
  });

  it('包租案件：出租人（屋主）、專任管理人員、包租業。專任管理人員取自乙方（規則表版本 3 的第 14 列）', async () => {
    const seed = await seedCase({
      variant: 'master_lease',
      tenant: { name: '王建國', email: 'wang.jianguo@beichen.example.com' },
      lessees: [{ email: 'wang.jianguo@beichen.example.com', name: '王建國' }],
    });
    const id = await generate(seed);
    const res = await send(seed, id, { practitioner: WANG_AS_PARTY });
    expect(res.status).toBe(200);
    const p = await progress(id);
    expect(p.signers.map((s) => [s.role, s.name])).toEqual([
      ['party_a', '林屋主'],
      ['practitioner', '陳怡君'],
      ['party_b', '王建國'],
    ]);
    const cert = (await json(await getOne(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id)))).data;
    expect(cert).toMatchObject({ state: 'signing', ruleId: 'handover_certificate.lessee_master_lessor', ruleVersion: 4 });
    const { rows } = await inA((tx) => tx.query<{ rule_id: string; statute_ref: string }>(`SELECT rule_id, statute_ref FROM org.signature_records`));
    expect(rows).toEqual([{ rule_id: 'handover_certificate.lessee_master_lessor.practitioner', statute_ref: '§32 第 4 款' }]);
    await signAll(id);
    expect(await stateOf(seed, id)).toBe('completed');
  });

  it('包租案件：專任管理人員同時是包租業的當事人簽署人時，合併成一位簽署人，簽一次', async () => {
    const seed = await seedCase({
      variant: 'master_lease',
      tenant: { name: '陳怡君', email: 'chen.yijun@beichen.example.com' },
      lessees: [{ email: 'chen.yijun@beichen.example.com', name: '陳怡君' }],
    });
    const id = await generate(seed);
    expect((await send(seed, id, { practitioner: CHEN_AS_PARTY })).status).toBe(200);
    const p = await progress(id);
    expect(p.signers.map((s) => [s.role, s.name])).toEqual([
      ['party_a', '林屋主'],
      ['practitioner', '陳怡君'],
    ]);
    const { rows } = await inA((tx) => tx.query<{ concurrent_roles: string[] | null }>(`SELECT s.concurrent_roles FROM org.signers s WHERE s.role = 'practitioner'`));
    expect(rows[0].concurrent_roles).toEqual(['party_b']);
    await signAll(id);
    expect(await stateOf(seed, id)).toBe('completed');
  });

  it('包租案件與轉租案件的點交證明都沒有專任管理人員時不得送簽：不再當自管不送簽', async () => {
    const seed = await seedCase({ variant: 'master_lease' });
    const id = await generate(seed);
    const body = (await json(await check(seed, id))).data;
    expect(body.ok).toBe(false);
    expect(body.reasons.map((r: { code: string }) => r.code)).toContain('practitioner_not_assigned');
  });
});

describe('拒簽、撤回與重新產出', () => {
  it('有人拒簽：證明失效（declined），之後得重新產出新的一列並送簽', async () => {
    const seed = await seedCase();
    const first = await generate(seed);
    await send(seed, first, { practitioner: CHEN });
    await signing.simulateEvent(certificateSubject(first), 'declined', '內容有誤');
    const cert = (await json(await getOne(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, first)))).data;
    expect(cert).toMatchObject({ state: 'lapsed', lapseReason: 'declined' });
    expect(cert.lapsedAt).toBeTruthy();

    const second = await generate(seed);
    expect(second).not.toBe(first);
    expect((await send(seed, second, { practitioner: CHEN })).status).toBe(200);
    await signAll(second);
    expect(await stateOf(seed, second)).toBe('completed');
    // 第一列的簽署任務與簽章紀錄不受影響
    expect(await stateOf(seed, first)).toBe('lapsed');
    const { rows } = await inA((tx) => tx.query<{ other_subject_id: string }>(`SELECT other_subject_id FROM org.signature_records ORDER BY id`));
    expect(rows.map((r) => r.other_subject_id).sort()).toEqual([first, second].sort());
    expect(await auditActions()).toContain('inspection_certificate.lapse');
  });

  it('撤回簽署中的證明：證明失效（voided），之後得重新產出', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    await send(seed, id, { practitioner: CHEN });
    const res = await postVoid(jsonReq('POST'), certCtx(seed.caseId, seed.recordId, id));
    expect(res.status).toBe(200);
    const cert = (await json(await getOne(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id)))).data;
    expect(cert).toMatchObject({ state: 'lapsed', lapseReason: 'voided' });
    expect((await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId))).status).toBe(201);
  });

  it('送簽前作廢：失效（discarded），沒有簽署任務', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    expect((await postVoid(jsonReq('POST'), certCtx(seed.caseId, seed.recordId, id))).status).toBe(200);
    const cert = (await json(await getOne(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id)))).data;
    expect(cert).toMatchObject({ state: 'lapsed', lapseReason: 'discarded', sentAt: null });
    expect(await signing.getProgress(certificateSubject(id))).toBeNull();
    expect(await auditActions()).toEqual(['inspection_certificate.generate', 'inspection_certificate.discard']);
    // 失效的證明不能再送簽，要重新產出新的一列
    expect((await send(seed, id, { practitioner: CHEN })).status).toBe(409);
  });

  it('案件進入下一個狀態後，簽署中的證明仍能撤回（不看案件狀態）', async () => {
    const seed = await seedCase({ state: 'move_out' });
    const id = await generate(seed);
    await send(seed, id, { practitioner: CHEN });
    await inA((tx) => tx.query(`UPDATE org.cases SET state = 'settling' WHERE id = $1`, [seed.caseId]));
    expect((await postVoid(jsonReq('POST'), certCtx(seed.caseId, seed.recordId, id))).status).toBe(200);
    expect(await stateOf(seed, id)).toBe('lapsed');
  });

  it('不是主辦組織、承租人、唯讀角色不能撤回', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    asOrg(kit.orgB);
    expect((await postVoid(jsonReq('POST'), certCtx(seed.caseId, seed.recordId, id))).status).toBe(404);
    asOrg(kit.orgA, TEST_PARTY_ID, 'viewer');
    expect((await postVoid(jsonReq('POST'), certCtx(seed.caseId, seed.recordId, id))).status).toBe(404);
    asTenant(seed.lessees['lessee1@example.com']);
    expect((await postVoid(jsonReq('POST'), certCtx(seed.caseId, seed.recordId, id))).status).toBe(403);
    actAs(kit.orgA);
    expect(await stateOf(seed, id)).toBe('generated');
  });
});

describe('讀取：承租人與別的組織', () => {
  it('承租人讀不到尚未送簽與送簽前作廢的證明，送簽之後讀得到，完成後可下載已簽 PDF', async () => {
    const seed = await seedCase();
    const tenant = seed.lessees['lessee1@example.com'];
    const id = await generate(seed);

    asTenant(tenant);
    expect((await json(await tenantList(jsonReq('GET'), tenantCtx(seed.caseId)))).data).toEqual([]);
    // 承租人（party 脈絡）走承租人端的路徑，出租人端的路徑不是組織身分，回 403
    expect((await getOne(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id))).status).toBe(403);
    expect((await tenantSigned(jsonReq('GET'), tenantCertCtx(seed.caseId, id))).status).toBe(404);

    actAs(kit.orgA);
    await send(seed, id, { practitioner: CHEN });

    asTenant(tenant);
    const list = (await json(await tenantList(jsonReq('GET'), tenantCtx(seed.caseId)))).data;
    expect(list.map((c: { id: string; state: string }) => [c.id, c.state])).toEqual([[id, 'signing']]);
    expect((await tenantSigned(jsonReq('GET'), tenantCertCtx(seed.caseId, id))).status).toBe(409);

    actAs(kit.orgA);
    await signAll(id);

    asTenant(tenant);
    const pdf = await tenantSigned(jsonReq('GET'), tenantCertCtx(seed.caseId, id));
    expect(pdf.status).toBe(200);
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('承租人不能寫：產出、送簽、撤回都是 403（party 脈絡不是組織身分）', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    asTenant(seed.lessees['lessee1@example.com']);
    expect((await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId))).status).toBe(403);
    expect((await send(seed, id, { practitioner: CHEN })).status).toBe(403);
    expect((await check(seed, id)).status).toBe(403);
    expect((await getPreview(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id))).status).toBe(403);
  });

  it('別案件的承租人讀不到：與不存在同一個 404', async () => {
    const seed = await seedCase();
    const other = await seedCase({ lessees: [{ email: 'other@example.com', name: '別人' }] });
    const id = await generate(seed);
    await send(seed, id, { practitioner: CHEN });
    asTenant(other.lessees['other@example.com']);
    expect(await snap(await tenantList(jsonReq('GET'), tenantCtx(seed.caseId)))).toEqual(NOT_FOUND);
    expect((await tenantSigned(jsonReq('GET'), tenantCertCtx(seed.caseId, id))).status).toBe(404);
  });

  it('別的組織讀不到案件的證明：與案件不存在同一個 404', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    // 別的組織的成員，而且不是這個案件的成員（TEST_PARTY_ID 是案件的出租人，別的組織的屋主讀得到是對的）
    asOrg(kit.orgB, newUlid());
    expect((await getList(jsonReq('GET'), listCtx(seed.caseId, seed.recordId))).status).toBe(404);
    expect((await getOne(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id))).status).toBe(404);
    expect((await getSigned(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id))).status).toBe(404);
  });

  it('證明的 ID 對不上點交紀錄：404', async () => {
    const seed = await seedCase();
    const id = await generate(seed);
    expect((await getOne(jsonReq('GET'), certCtx(seed.caseId, newUlid(), id))).status).toBe(404);
    expect((await send(seed, newUlid(), { practitioner: CHEN })).status).toBe(404);
  });
});
