import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseListRows } from '@/lib/case-list/db-rows';
import { findOrCreateParty, insertCaseMember, replaceTenantMemberEmail } from '@/lib/case-store';
import { loadTenantInspectionTab } from '@/lib/tenant/inspection-tab';
import { setMemberDisplayName } from '@/lib/case-store/repository';
import { readPdfItems, squash } from '@/lib/pdf-text-kit';
import { enqueueSignTaskCreation } from '@/lib/signing-module/outbox';
import { DATA_DIR } from '@/lib/db';
import { seedCertificateCase, type CertificateCaseSeed, type CertificateSeedOptions } from '@/lib/inspection-certificates/test-kit';
import { certificateSubject, signing } from '@/lib/signing-module';
import { withTx } from '@/lib/pg/test-tx';
import { actAs, actAsContext, markCaseSourced, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { OrgRole } from '@/lib/request-context';
import { GET as getHolderOptions } from '../payment-accounts/holder-options/route';
import { POST as postMember } from './[id]/members/route';
import { PATCH as patchMember } from './[id]/members/[memberId]/route';
import { GET as getAccounts, POST as postAccount } from '../payment-accounts/route';
import { GET as getCases } from './route';
import { GET as getCase } from './[id]/route';
import { GET as getList, POST as postGenerate } from './[id]/inspections/[inspectionId]/certificates/route';
import { GET as getOne } from './[id]/inspections/[inspectionId]/certificates/[certId]/route';
import { GET as getOptions } from './[id]/inspections/[inspectionId]/certificates/[certId]/practitioner-options/route';
import { POST as postCheck } from './[id]/inspections/[inspectionId]/certificates/[certId]/check/route';
import { POST as postSend } from './[id]/inspections/[inspectionId]/certificates/[certId]/send/route';
import { POST as postVoid } from './[id]/inspections/[inspectionId]/certificates/[certId]/void/route';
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

// 產出 PDF 是在讀完送簽資料之後、進簽署模組之前：測試在這裡插入「別人剛好改了成員」
const sendHooks = vi.hoisted(() => ({ beforePdf: null as null | (() => Promise<void>) }));
vi.mock('@/lib/inspection-certificates/pdf', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/inspection-certificates/pdf')>();
  return {
    ...real,
    generateCertificatePdf: async (input: Parameters<typeof real.generateCertificatePdf>[0]) => {
      const hook = sendHooks.beforePdf;
      sendHooks.beforePdf = null;
      await hook?.();
      return real.generateCertificatePdf(input);
    },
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

/** 照已確認的點交紀錄，在同一件案件另外寫一筆已確認的退租點交。 */
async function copyRecordAsMoveOut(seed: Seeded): Promise<string> {
  const id = newUlid();
  await inA(async (tx) => {
    await tx.query(
      `INSERT INTO org.inspection_records (id, org_id, case_id, kind, inspected_on, electricity_reading, gas_reading, equipment_rows, note, created_by_party_id)
       VALUES ($1, $2, $3, 'move_out', '2026-12-20', 1300, 60, '[]'::jsonb, '退租', $4)`,
      [id, kit.orgA, seed.caseId, TEST_PARTY_ID],
    );
    await tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [id, TEST_PARTY_ID]);
    const { rows } = await tx.query<{ party_id: string; relation: string }>(
      `SELECT party_id, relation FROM org.case_members WHERE case_id = $1 AND relation IN ('lessee', 'co_lessee') AND upper_inf(valid_period)`,
      [seed.caseId],
    );
    for (const m of rows) {
      await tx.query(`SELECT set_config('app.party_id', $1, true)`, [m.party_id]);
      await tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, $6)`, [newUlid(), kit.orgA, seed.caseId, id, m.party_id, m.relation]);
    }
    await tx.query(`SELECT set_config('app.party_id', '', true)`);
    await tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]);
  });
  return id;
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

  it('有共同承租人還沒有填姓名（上線前就有的成員）：列出原因，不能送簽；主辦組織填了之後通過', async () => {
    const seed = await seedCase({ lessees: [{ email: 'tenant@example.com', name: '王大同' }, { email: 'co@example.com', name: '李共同' }] });
    const id = await generate(seed);
    const setName = (name: string | null) =>
      withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(`SELECT id FROM org.case_members WHERE case_id = $1 AND relation = 'co_lessee'`, [seed.caseId]);
        if (name === null) await tx.query(`DELETE FROM org.case_member_names WHERE id = $1`, [rows[0].id]);
        else await setMemberDisplayName(tx, seed.caseId, rows[0].id, name);
      });
    await setName(null);
    const blocked = (await json(await check(seed, id, { practitioner: CHEN }))).data;
    expect(blocked.ok).toBe(false);
    expect(blocked.reasons.map((r: { code: string }) => r.code)).toEqual(['lessee_name_missing']);
    expect((await send(seed, id, { practitioner: CHEN })).status).toBe(400);
    expect(await signing.getProgress(certificateSubject(id))).toBeNull();
    await setName('李共同');
    expect((await json(await check(seed, id, { practitioner: CHEN }))).data).toMatchObject({ ok: true, reasons: [] });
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

describe('上線前就有的資料：日常流程照常走得完（#1783）', () => {
  /**
   * 上線前的樣子：承租人的 Email 更正過，每一列成員都沒有姓名，合約留著原本的 Email 與姓名。
   * 更正照正式的寫入做（事件、舊列與新列都和當時相同），再把成員列的姓名清掉。
   */
  async function seedLegacy(corrections: readonly string[], lessees?: CertificateSeedOptions['lessees']) {
    const seed = await seedCase({ lessees });
    await inA(async (tx) => {
      for (const email of corrections) {
        const { rows } = await tx.query<{ id: string }>(`SELECT id FROM org.case_members WHERE case_id = $1 AND relation = 'lessee' AND upper_inf(valid_period)`, [seed.caseId]);
        expect(await replaceTenantMemberEmail(tx, seed.caseId, rows[0].id, { email })).toMatchObject({ ok: true });
      }
      await tx.query('DELETE FROM org.case_member_names WHERE case_id = $1', [seed.caseId]);
    });
    const tenant = await inA(async (tx) => (await tx.query<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessee' AND upper_inf(valid_period)`, [seed.caseId])).rows[0].party_id);
    return { seed, tenant };
  }

  for (const [label, corrections] of [
    ['沒有更正過', []],
    ['更正過一次', ['tenant-2@example.com']],
    ['更正過兩次', ['tenant-2@example.com', 'tenant-3@example.com']],
    ['更正之後又改回原本的', ['tenant-2@example.com', 'lessee1@example.com']],
  ] as const) {
    it(`承租人的 Email ${label}：找承租人、選收款帳戶持有人、點交送簽，看到的都是主辦組織在合約填的姓名`, async () => {
      const { seed, tenant } = await seedLegacy(corrections);

      // 找承租人：案件清單、案件列表的搜尋、案件詳情
      expect((await json(await getCases(jsonReq('GET')))).data[0].lesseeNames).toBe('王大同');
      const [row] = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => loadCaseListRows(tx, new Date()));
      expect(row.keywords).toContain('王大同');
      const members = (await json(await getCase(jsonReq('GET'), tenantCtx(seed.caseId)))).data.members as { relation: string; displayName: string }[];
      expect(members.filter((m) => m.relation === 'lessee').map((m) => m.displayName)).toEqual([...corrections, ''].map(() => '王大同'));

      // 選收款帳戶持有人：選單列得出這個人，送出後帳戶記的是他
      const options = (await json(await getHolderOptions())).data as { partyId: string; displayName: string }[];
      expect(options.filter((o) => o.partyId === tenant)).toEqual([{ partyId: tenant, displayName: '王大同' }]);
      const created = await postAccount(jsonReq('POST', { name: '承租人的帳戶', holderKind: 'lessor', holderPartyId: tenant, holderName: '王大同', method: 'bank', bankCode: '812', accountLast4: '0123' }));
      expect(created.status).toBe(201);
      const accountId = (await json(created)).data.id as string;
      expect(((await json(await getAccounts())).data as { id: string; holderPartyId: string }[]).find((a) => a.id === accountId)!.holderPartyId).toBe(tenant);

      // 點交送簽：檢查通過，簽署人是同一個姓名
      const certId = await generate(seed);
      const checked = (await json(await check(seed, certId, { practitioner: CHEN }))).data;
      expect(checked).toMatchObject({ ok: true, reasons: [] });
      expect(checked.signers[0]).toEqual({ role: 'party_b', title: '承租人', name: '王大同' });
      expect((await send(seed, certId, { practitioner: CHEN })).status).toBe(200);
      expect((await progress(certId)).signers[0]).toMatchObject({ name: '王大同' });
    });
  }

  it('同一個人是承租人也是共同承租人、兩段填了不同的姓名：送簽用承租人那一段的，持有人選單也是', async () => {
    const seed = await seedCase({ lessees: [{ email: 'both@example.com', name: '承租人的姓名' }] });
    const partyId = seed.lessees['both@example.com'];
    await inA(async (tx) => {
      const id = newUlid();
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'co_lessee')`, [id, kit.orgA, seed.caseId, partyId]);
      await setMemberDisplayName(tx, seed.caseId, id, '共同承租人的姓名');
    });
    const certId = await generate(seed);
    const checked = (await json(await check(seed, certId, { practitioner: CHEN }))).data;
    expect(checked.signers.filter((s: { role: string }) => s.role === 'party_b')).toEqual([{ role: 'party_b', title: '承租人', name: '承租人的姓名' }]);
    const options = (await json(await getHolderOptions())).data as { partyId: string; displayName: string }[];
    expect(options.find((o) => o.partyId === partyId)!.displayName).toBe('承租人的姓名');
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

  it('包租案件的一般流程：業者自己是承租人，主辦組織沒有替他填姓名，照常通過檢查並送簽', async () => {
    const seed = await seedCase({ variant: 'master_lease', tenant: WANG, lessees: [{ email: WANG.email, name: '' }] });
    expect(await inA(async (tx) => (await tx.query('SELECT 1 FROM org.case_member_names WHERE case_id = $1', [seed.caseId])).rows.length)).toBe(0);
    // 證明上的業者取自契約與登錄資料，不是成員的姓名：契約欄位寫公司名稱、負責人另外寫時也一樣
    const id = await generate(seed);
    expect((await json(await check(seed, id, { practitioner: WANG_AS_PARTY }))).data).toMatchObject({ ok: true, reasons: [] });
    expect((await send(seed, id, { practitioner: WANG_AS_PARTY })).status).toBe(200);
    expect((await progress(id)).signers.map((s) => s.name)).toEqual(['林屋主', '陳怡君', '王建國']);
  });

  it('包租案件另有共同承租人而且沒有姓名：那一席取用成員姓名，仍然擋下', async () => {
    const seed = await seedCase({ variant: 'master_lease', tenant: WANG, lessees: [{ email: WANG.email, name: '' }, { email: 'co@example.com', name: '' }] });
    const id = await generate(seed);
    const body = (await json(await check(seed, id, { practitioner: WANG_AS_PARTY }))).data;
    expect(body.reasons.map((r: { code: string }) => r.code)).toEqual(['lessee_name_missing']);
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

describe('已簽證明的下載：只給那一份的簽署人（#1783）', () => {
  const memberCtx = (id: string, memberId: string) => ({ params: Promise.resolve({ id, memberId }) });
  const partyOf = (email: string) => inA(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM control.parties WHERE email = $1`, [email])).rows[0].id);
  const memberIdOf = (caseId: string, partyId: string) =>
    inA(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM org.case_members WHERE case_id = $1 AND party_id = $2 AND upper_inf(valid_period)`, [caseId, partyId])).rows[0].id);
  /** 這位承租人的下載結果與清單上能不能下載。 */
  async function tenantSees(seed: Seeded, certId: string, partyId: string) {
    asTenant(partyId);
    const list = await tenantList(jsonReq('GET'), tenantCtx(seed.caseId));
    const row = list.status === 200 ? (await json(list)).data.find((c: { id: string }) => c.id === certId) : null;
    const page = list.status === 200 ? (await loadTenantInspectionTab({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' }, seed.caseId)).certificates.find((c) => c.id === certId) : null;
    const file = await tenantSigned(jsonReq('GET'), tenantCertCtx(seed.caseId, certId));
    actAs(kit.orgA);
    return { file: file.status, list: row?.canDownload ?? null, page: page?.canDownload ?? null };
  }
  async function signed(opts: CertificateSeedOptions, practitioner: unknown) {
    const seed = await seedCase(opts);
    const id = await generate(seed);
    expect((await send(seed, id, { practitioner })).status).toBe(200);
    await signAll(id);
    expect(await stateOf(seed, id)).toBe('completed');
    return { seed, id };
  }
  const TWO = [{ email: 'lessee1@example.com', name: '王大同' }, { email: 'co@example.com', name: '李共同' }];

  it('簽完之後才加入的共同承租人：看得到狀態，沒有下載，直接打網址是 404；簽署人與主辦組織照常', async () => {
    const { seed, id } = await signed({ lessees: TWO }, CHEN);
    expect((await postMember(jsonReq('POST', { name: '後來加入的', email: 'later@example.com' }), tenantCtx(seed.caseId))).status).toBe(201);
    expect(await tenantSees(seed, id, await partyOf('later@example.com'))).toEqual({ file: 404, list: false, page: false });
    for (const email of ['lessee1@example.com', 'co@example.com']) {
      expect(await tenantSees(seed, id, seed.lessees[email])).toEqual({ file: 200, list: true, page: true });
    }
    expect((await getSigned(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id))).status).toBe(200);
  });

  it('簽完之後更正過 Email（更正兩次也一樣）：新的 Email 是同一位簽署人，仍可下載；舊的讀不到案件', async () => {
    const { seed, id } = await signed({ lessees: TWO }, CHEN);
    const old = seed.lessees['co@example.com'];
    for (const [from, to] of [['co@example.com', 'co-new@example.com'], ['co-new@example.com', 'co-newer@example.com']]) {
      const memberId = await memberIdOf(seed.caseId, await partyOf(from));
      expect((await patchMember(jsonReq('PATCH', { email: to }), memberCtx(seed.caseId, memberId))).status).toBe(200);
    }
    expect(await tenantSees(seed, id, await partyOf('co-newer@example.com'))).toEqual({ file: 200, list: true, page: true });
    expect(await tenantSees(seed, id, old)).toEqual({ file: 404, list: null, page: null });
  });

  it('後加入的共同承租人更正 Email 之後仍然不是簽署人', async () => {
    const { seed, id } = await signed({ lessees: TWO }, CHEN);
    await postMember(jsonReq('POST', { name: '後來加入的', email: 'later@example.com' }), tenantCtx(seed.caseId));
    const memberId = await memberIdOf(seed.caseId, await partyOf('later@example.com'));
    expect((await patchMember(jsonReq('PATCH', { email: 'later-new@example.com' }), memberCtx(seed.caseId, memberId))).status).toBe(200);
    expect(await tenantSees(seed, id, await partyOf('later-new@example.com'))).toEqual({ file: 404, list: false, page: false });
  });

  it('重新產出的新證明由後加入的人一起簽：只能下載自己簽的那一份', async () => {
    const seed = await seedCase({ lessees: TWO });
    const first = await generate(seed);
    await send(seed, first, { practitioner: CHEN });
    await signAll(first);
    await postMember(jsonReq('POST', { name: '後來加入的', email: 'later@example.com' }), tenantCtx(seed.caseId));
    // 同一件案件的另一筆點交紀錄（退租）產出另一份證明，這一份才有後加入的人
    const second = await copyRecordAsMoveOut(seed);
    const next = await generate({ ...seed, recordId: second });
    expect((await send({ ...seed, recordId: second }, next, { practitioner: CHEN })).status).toBe(200);
    await signAll(next);
    const later = await partyOf('later@example.com');
    expect(await tenantSees(seed, first, later)).toEqual({ file: 404, list: false, page: false });
    expect(await tenantSees(seed, next, later)).toEqual({ file: 200, list: true, page: true });
  });

  it('別的組織的出租人：是簽署人的可下載，不是簽署人的看得到狀態、沒有下載', async () => {
    const { seed, id } = await signed({ variant: 'master_lease', tenant: WANG, lessees: [WANG] }, WANG_AS_PARTY);
    await markCaseSourced(kit, seed.caseId); // 來自申請的包租案件，出租人才是屋主本人（migration 0610）
    const owner = await inA(async (tx) => {
      const partyId = await findOrCreateParty(tx, 'owner@example.com');
      await insertCaseMember(tx, seed.caseId, { partyId, relation: 'lessor' }, new Date());
      return partyId;
    });
    const sees = async (partyId: string) => {
      asOrg(kit.orgB, partyId);
      const list = await json(await getList(jsonReq('GET'), listCtx(seed.caseId, seed.recordId)));
      const one = await json(await getOne(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id)));
      const file = await getSigned(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id));
      return { list: list.data[0].canDownload, one: one.data.canDownload, file: file.status };
    };
    expect(await sees(owner)).toEqual({ list: true, one: true, file: 200 });
    // 測試帳號也是這件案件的出租人，但合約的甲方是 owner@example.com，不是他簽的
    expect(await sees(TEST_PARTY_ID)).toEqual({ list: false, one: false, file: 404 });
  });
});

describe('點交證明上的姓名與送簽當下的資料（#1783）', () => {
  const memberCtx = (id: string, memberId: string) => ({ params: Promise.resolve({ id, memberId }) });
  const TWO = [{ email: 'lessee1@example.com', name: '王大同' }, { email: 'co@example.com', name: '共同承租人李四' }];
  const memberIdOf = (caseId: string, relation: string) =>
    inA(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM org.case_members WHERE case_id = $1 AND relation = $2 AND upper_inf(valid_period)`, [caseId, relation])).rows[0].id);
  const rename = async (caseId: string, relation: string, name: string) => patchMember(jsonReq('PATCH', { name }), memberCtx(caseId, await memberIdOf(caseId, relation)));
  /** 簽署服務實際收到的那一份 PDF 的文字（mock 簽署把送出的檔案存在資料夾裡）。 */
  async function sentPdfText(certId: string): Promise<string> {
    const ref = await inA(async (tx) => (await tx.query<{ provider_task_ref: string }>(`SELECT provider_task_ref FROM org.sign_tasks WHERE subject_type = 'handover_certificate' AND subject_id = $1`, [certId])).rows[0].provider_task_ref);
    const pages = await readPdfItems(new Uint8Array(fs.readFileSync(path.join(DATA_DIR, 'mock-signing', `${ref}.pdf`))));
    return squash(pages.flat().map((i) => i.str).join(''));
  }
  const taskCount = () => inA(async (tx) => (await tx.query(`SELECT 1 FROM org.sign_tasks WHERE subject_type = 'handover_certificate'`)).rows.length);

  it('有完成的合約用合約上的姓名，主辦組織另外填的不印；共同承租人用主辦組織填的。簽署人與送出的 PDF 一致', async () => {
    const seed = await seedCase({ lessees: TWO });
    expect((await rename(seed.caseId, 'lessee', '主辦另外填的承租人')).status).toBe(200);
    const certId = await generate(seed);
    const checked = (await json(await check(seed, certId, { practitioner: CHEN }))).data;
    expect(checked.signers.filter((s: { role: string }) => s.role === 'party_b').map((s: { name: string }) => s.name)).toEqual(['王大同', '共同承租人李四']);
    expect((await send(seed, certId, { practitioner: CHEN })).status).toBe(200);
    expect((await progress(certId)).signers.filter((s) => s.role === 'party_b').map((s) => s.name)).toEqual(['王大同', '共同承租人李四']);
    const text = await sentPdfText(certId);
    expect(text).toContain('承租人：王大同');
    expect(text).toContain('承租人：共同承租人李四');
    expect(text).not.toContain('主辦另外填的承租人');
  });

  it('共同承租人還沒填姓名：擋下送簽，原因附上到案件成員補填的連結；補填之後送得出去', async () => {
    const seed = await seedCase({ lessees: TWO });
    await inA((tx) => tx.query('DELETE FROM org.case_member_names WHERE case_id = $1', [seed.caseId]));
    const certId = await generate(seed);
    const blocked = await send(seed, certId, { practitioner: CHEN });
    expect(blocked.status).toBe(400);
    const reason = (await json(blocked)).reasons.find((r: { code: string }) => r.code === 'lessee_name_missing');
    expect(reason.action).toEqual({ label: '到案件成員填寫姓名', href: `/cases/${seed.caseId}#case-members` });
    expect(await taskCount()).toBe(0);
    expect((await rename(seed.caseId, 'co_lessee', '補填的李四')).status).toBe(200);
    expect((await send(seed, certId, { practitioner: CHEN })).status).toBe(200);
    expect(await sentPdfText(certId)).toContain('承租人：補填的李四');
  });

  it('讀完資料之後、送出之前，共同承租人的姓名被改了：不送，請人重新確認；重新送出的是改過的姓名', async () => {
    const seed = await seedCase({ lessees: TWO });
    const certId = await generate(seed);
    sendHooks.beforePdf = async () => {
      expect((await rename(seed.caseId, 'co_lessee', '改過的李四')).status).toBe(200);
    };
    const res = await send(seed, certId, { practitioner: CHEN });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'members_changed' });
    expect(await taskCount()).toBe(0);
    expect(await stateOf(seed, certId)).toBe('generated');
    expect((await send(seed, certId, { practitioner: CHEN })).status).toBe(200);
    const text = await sentPdfText(certId);
    expect(text).toContain('承租人：改過的李四');
    expect(text).not.toContain('共同承租人李四');
  });

  it('讀完資料之後、送出之前，承租人的 Email 被更正了：不送，請人重新確認', async () => {
    const seed = await seedCase({ lessees: TWO });
    const certId = await generate(seed);
    sendHooks.beforePdf = async () => {
      const res = await patchMember(jsonReq('PATCH', { email: 'co-new@example.com' }), memberCtx(seed.caseId, await memberIdOf(seed.caseId, 'co_lessee')));
      expect(res.status).toBe(200);
    };
    const res = await send(seed, certId, { practitioner: CHEN });
    expect(res.status).toBe(409);
    expect(await taskCount()).toBe(0);
  });

  it('點交證明送簽處理中：改姓名、更正 Email、加入共同承租人都擋下；處理完之後照常', async () => {
    const seed = await seedCase({ lessees: TWO });
    const certId = await generate(seed);
    // 送簽的第一個交易留下的就是這一列（簽署服務建立任務的期間）
    const outboxId = await inA((tx) => enqueueSignTaskCreation(tx, certificateSubject(certId)));
    const attempts = async () => [
      await rename(seed.caseId, 'co_lessee', '處理中改的'),
      await patchMember(jsonReq('PATCH', { email: 'co-new@example.com' }), memberCtx(seed.caseId, await memberIdOf(seed.caseId, 'co_lessee'))),
      await postMember(jsonReq('POST', { name: '新來的', email: 'another@example.com' }), tenantCtx(seed.caseId)),
    ];
    for (const res of await attempts()) {
      expect(res.status).toBe(409);
      expect(await json(res)).toMatchObject({ code: 'certificate_sending' });
    }
    await inA((tx) => tx.query(`UPDATE org.outbox SET status = 'failed' WHERE id = $1`, [outboxId]));
    expect((await attempts()).map((r) => r.status)).toEqual([200, 200, 201]);
  });
});
