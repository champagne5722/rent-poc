import { currentNoticeVersion } from '@/lib/consent';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE as deleteContract } from './[id]/route';
import { GET as getConsentFile } from './[id]/co-owner-consents/[consentId]/file/route';
import { POST as withdrawConsent } from './[id]/co-owner-consents/[consentId]/withdraw/route';
import { POST as postNotice } from './[id]/co-owner-consents/notice/route';
import { GET as listConsents, POST as uploadConsent } from './[id]/co-owner-consents/route';
import { POST as createRoute } from './route';
import { CONSENT_FILE_MAX_BYTES, FORM_REQUIREMENTS_NOTE } from '@/lib/co-owner-consent';
import { NOTICE_CATALOG, currentNotice } from '@/lib/consent';
import { twoHalves } from '@/lib/ownership/outcome-cases';
import type { RosterInput } from '@/lib/ownership/roster';
import type { FileStore } from '@/lib/file-store';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { actAs, actAsContext, nextAnchorKey, TEST_PARTY_ID, TEST_USER_ID } from '@/lib/pg/route-test-kit';
import { setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import { withTx } from '@/lib/pg/database';
import { newUlid } from '@/lib/pg/ulid';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
// 有的模組在匯入時就取 FileStore，所以 kit 放在 vi.hoisted 建的容器裡，避免 let 的暫時性死區
const held = vi.hoisted(() => ({ kit: undefined as unknown as PracticeKit }));
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  // 簽署模組在匯入時就取 FileStore，所以回傳的是呼叫時才轉給 kit.store 的代理
  getFileStore: () => ({
    write: (...args: Parameters<FileStore['write']>) => held.kit.store.write(...args),
    read: (...args: Parameters<FileStore['read']>) => held.kit.store.read(...args),
    exists: (...args: Parameters<FileStore['exists']>) => held.kit.store.exists(...args),
    delete: (...args: Parameters<FileStore['delete']>) => held.kit.store.delete(...args),
  }),
}));
let kit: PracticeKit;

// MIL-227 資料段一：上傳共有人同意書。接縫是 /api/contracts/[id]/co-owner-consents 底下的四個 route。
// 王先生是甲組織，弟弟是乙組織，各持二分之一。資料庫函式本身的案例在 src/lib/pg/co-owner-consents.test.ts。

beforeAll(async () => {
  kit = await setupPracticeKit();
  held.kit = kit;
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  // actAs 的使用者必須是組織成員：資料庫函式自己查 control.org_memberships
  await kit.kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [TEST_USER_ID, TEST_PARTY_ID]);
    for (const orgId of [kit.kit.orgA, kit.kit.orgB]) {
      await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgId, TEST_USER_ID]);
    }
  });
  actAs(kit.kit.orgA);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const json = (res: Response) => res.json() as Promise<Json>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const ctx2 = (id: string, consentId: string) => ({ params: Promise.resolve({ id, consentId }) });
const PDF = new TextEncoder().encode('%PDF-1.7\n同意書內容：王○華同意出租');
const BROTHER = [{ row_no: 2, holder_masked: '王○華' }];

const list = (id: string) => listConsents(new NextRequest('http://localhost/x'), ctx(id));
const notice = (id: string, decision: unknown = 'agree') =>
  postNotice(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ decision, version: currentNoticeVersion('co_owner_consent_pii') }) }), ctx(id));

interface UploadOptions {
  kind?: string | null;
  covered?: unknown;
  file?: { bytes: Uint8Array; name: string; type: string } | null;
}
function uploadForm(options: UploadOptions = {}): FormData {
  const form = new FormData();
  const kind = options.kind === undefined ? 'consent_letter' : options.kind;
  const covered = options.covered === undefined ? BROTHER : options.covered;
  const file = options.file === undefined ? { bytes: PDF, name: '同意書.pdf', type: 'application/pdf' } : options.file;
  if (kind !== null) form.set('kind', kind);
  if (covered !== null) form.set('covered_rows', typeof covered === 'string' ? covered : JSON.stringify(covered));
  if (file) form.set('file', new File([file.bytes as BlobPart], file.name, { type: file.type }));
  return form;
}
const upload = (id: string, options: UploadOptions = {}) =>
  uploadConsent(new NextRequest('http://localhost/x', { method: 'POST', body: uploadForm(options) }), ctx(id));
const readFile = (id: string, consentId: string) => getConsentFile(new NextRequest('http://localhost/x'), ctx2(id, consentId));
const withdraw = (id: string, consentId: string) => withdrawConsent(new NextRequest('http://localhost/x', { method: 'POST' }), ctx2(id, consentId));

/** 王先生（甲）建立並核對通過一個帶所有權部的物件，備一份草稿合約。 */
async function wangDraft(input: RosterInput = twoHalves(1), anchorKey = nextAnchorKey()) {
  actAs(kit.kit.orgA);
  const propertyId = await createPropertyAt(kit.kit, 'verified', { roster: input, anchorKey });
  const created = await createRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  expect(created.status).toBe(201);
  return { contractId: (await json(created)).data.id as string, anchorKey };
}

/** 弟弟（乙）也核對通過同一個物件，第 2 列。 */
async function brotherJoins(anchorKey: ReturnType<typeof nextAnchorKey>) {
  actAs(kit.kit.orgB);
  const propertyId = await createPropertyAt(kit.kit, 'verified', { roster: twoHalves(2), anchorKey });
  const created = await createRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  expect(created.status).toBe(201);
  actAs(kit.kit.orgA);
  return (await json(created)).data.id as string;
}

const ready = async (input: RosterInput = twoHalves(1)) => {
  const d = await wangDraft(input);
  expect((await notice(d.contractId)).status).toBe(200);
  return d;
};

const consentFiles = () => kit.storeFiles().filter((f) => f.includes('co-owner-consents'));
const auditActions = (orgId: string) =>
  withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ action: string; object_id: string; payload: Json }>(`SELECT action, object_id, payload FROM audit.events ORDER BY seq`)).rows);

describe('列表與告知', () => {
  it('還沒同意告知：notice.agreed 是 false，帶上傳說明（書面、簽名、請勿上傳身分證影本）與大小上限', async () => {
    const { contractId } = await wangDraft();
    const res = await list(contractId);
    expect(res.status).toBe(200);
    const { data } = await json(res);
    expect(data).toMatchObject({ contract_id: contractId, consents: [], has_pending: false, requirements: FORM_REQUIREMENTS_NOTE, max_bytes: CONSENT_FILE_MAX_BYTES });
    expect(data.notice).toMatchObject({ notice_type: 'co_owner_consent_pii', version: currentNotice(NOTICE_CATALOG, 'co_owner_consent_pii').version, agreed: false });
    expect(data.notice.text).toContain('不提供給承租人與業者');
    expect(data.requirements).toContain('請勿上傳身分證影本');
  });

  it('同意告知之後 agreed 為 true；反對之後是 false。告知同意寫稽核事件，不放姓名', async () => {
    const { contractId } = await wangDraft();
    expect((await json(await notice(contractId))).data.notice.agreed).toBe(true);
    expect((await json(await notice(contractId, 'object'))).data.notice.agreed).toBe(false);
    expect((await notice(contractId, 'maybe')).status).toBe(400);
    const recorded = (await auditActions(kit.kit.orgA)).filter((e) => e.action === 'consent.record' && e.payload.notice_type === 'co_owner_consent_pii');
    expect(recorded.map((e) => e.payload.decision)).toEqual(['agree', 'object']);
    expect(JSON.stringify(recorded)).not.toMatch(/@|王/);
  });

  // MIL-262：同意紀錄記的版本必須等於使用者讀到的版本
  const noticeWith = (id: string, body: Json) => postNotice(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), ctx(id));
  const current = currentNoticeVersion('co_owner_consent_pii');
  const consentRows = (orgId: string) =>
    withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query("SELECT decision, notice_version FROM org.consent_records WHERE notice_type = 'co_owner_consent_pii' ORDER BY recorded_at")).rows);

  it('同意與反對都記錄請求帶的版本', async () => {
    const { contractId } = await wangDraft();
    expect((await noticeWith(contractId, { decision: 'agree', version: current })).status).toBe(200);
    expect((await noticeWith(contractId, { decision: 'object', version: current })).status).toBe(200);
    expect(await consentRows(kit.kit.orgA)).toEqual([
      { decision: 'agree', notice_version: current },
      { decision: 'object', notice_version: current },
    ]);
  });

  it.each([
    ['不帶版本', undefined],
    ['舊版', current - 1],
    ['比現行版新的版本', current + 1],
    ['字串', String(current)],
  ])('%s：409 notice_stale，不寫同意紀錄與稽核事件', async (_name, version) => {
    const { contractId } = await wangDraft();
    for (const decision of ['agree', 'object']) {
      const res = await noticeWith(contractId, { decision, version });
      expect(res.status).toBe(409);
      expect(await json(res)).toMatchObject({ code: 'notice_stale' });
    }
    expect(await consentRows(kit.kit.orgA)).toEqual([]);
    expect((await auditActions(kit.kit.orgA)).filter((e) => e.action === 'consent.record' && e.payload.notice_type === 'co_owner_consent_pii')).toEqual([]);
    expect((await json(await list(contractId))).data.notice.agreed).toBe(false);
  });
});

describe('上傳', () => {
  it('王先生選弟弟那一列：201，狀態待核對，檔案存在 FileStore，回應不含 key 與雜湊', async () => {
    const { contractId } = await ready();
    const res = await upload(contractId);
    expect(res.status).toBe(201);
    const { data } = await json(res);
    expect(data).toMatchObject({ seq: 1, kind: 'consent_letter', status: 'pending_review', covered_row_nos: [2], file_name: '同意書.pdf', content_type: 'application/pdf', byte_size: PDF.length });
    expect(Object.keys(data).sort()).toEqual(
      ['byte_size', 'content_type', 'covered_row_nos', 'ended_reason', 'file_name', 'id', 'kind', 'period_end', 'period_start', 'reject_reason', 'resolved_at', 'seq', 'status', 'uploaded_at'].sort(),
    );
    expect(data).toMatchObject({ reject_reason: null, ended_reason: null, resolved_at: null, period_start: null, period_end: null });
    expect(consentFiles()).toEqual([`org/${kit.kit.orgA}/co-owner-consents/${data.id}.pdf`]);
    const listed = (await json(await list(contractId))).data;
    expect(listed.has_pending).toBe(true);
    expect(listed.consents.map((c: Json) => c.id)).toEqual([data.id]);
    expect(JSON.stringify(listed)).not.toMatch(/object_key|sha256|王○華/);
  });

  it('沒有同意告知：403 consent_required，沒有寫檔', async () => {
    const { contractId } = await wangDraft();
    const res = await upload(contractId);
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('consent_required');
    expect(consentFiles()).toEqual([]);
  });

  it('再傳一份：409 pending_exists，沒有多寫檔。撤下後可以重傳', async () => {
    const { contractId } = await ready();
    const first = (await json(await upload(contractId))).data;
    const blocked = await upload(contractId);
    expect(blocked.status).toBe(409);
    expect((await json(blocked)).code).toBe('pending_exists');
    expect(consentFiles()).toHaveLength(1);
    expect((await withdraw(contractId, first.id)).status).toBe(200);
    const second = await upload(contractId);
    expect(second.status).toBe(201);
    expect((await json(second)).data.seq).toBe(2);
  });

  it.each([
    ['選自己的列', BROTHER.map(() => ({ row_no: 1, holder_masked: '王○明' })), 'signer_row'],
    ['選不存在的列', [{ row_no: 9, holder_masked: '王○華' }], 'row_not_on_roster'],
    ['姓名不符（所有權部已更新）', [{ row_no: 2, holder_masked: '李○美' }], 'name_mismatch'],
    ['同一列選兩次', [BROTHER[0], BROTHER[0]], 'duplicate_row'],
    ['格式不對', '{"row_no":2}', 'malformed'],
    ['沒有選', [], 'none_selected'],
  ])('涵蓋的列有問題：%s，400，檔案寫了又刪掉，不留孤兒檔', async (_name, covered, code) => {
    const { contractId } = await ready();
    const res = await upload(contractId, { covered });
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ field: 'covered_rows', code });
    expect(consentFiles()).toEqual([]);
    expect((await json(await list(contractId))).data.consents).toEqual([]);
  });

  it('檔案不合格：沒有檔案、不是 PDF 或圖片、超過上限。錯誤訊息寫明請勿上傳身分證影本', async () => {
    const { contractId } = await ready();
    const none = await upload(contractId, { file: null });
    expect(none.status).toBe(400);
    expect(await json(none)).toMatchObject({ field: 'file', code: 'file_empty' });
    const text = await upload(contractId, { file: { bytes: new TextEncoder().encode('hello'), name: 'a.pdf', type: 'application/pdf' } });
    expect(text.status).toBe(400);
    const body = await json(text);
    expect(body).toMatchObject({ field: 'file', code: 'file_bad_type' });
    expect(body.error).toContain('請勿上傳身分證影本');
    const big = new Uint8Array(CONSENT_FILE_MAX_BYTES + 1);
    big.set(PDF);
    const tooBig = await upload(contractId, { file: { bytes: big, name: 'big.pdf', type: 'application/pdf' } });
    expect(tooBig.status).toBe(400);
    expect(await json(tooBig)).toMatchObject({ field: 'file', code: 'file_too_large' });
    expect(consentFiles()).toEqual([]);
  });

  it('種類不認得，或缺 covered_rows：400', async () => {
    const { contractId } = await ready();
    expect((await upload(contractId, { kind: 'other' })).status).toBe(400);
    expect((await upload(contractId, { kind: null })).status).toBe(400);
    expect((await upload(contractId, { covered: null })).status).toBe(400);
    expect(consentFiles()).toEqual([]);
  });

  it('管理約定也能上傳', async () => {
    const { contractId } = await ready();
    const res = await upload(contractId, { kind: 'management_agreement' });
    expect(res.status).toBe(201);
    expect((await json(res)).data.kind).toBe('management_agreement');
  });

  it('合約已送簽：409 not_draft，沒有寫檔', async () => {
    const { contractId } = await ready();
    await kit.kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.kit.orgA]);
      try {
        await db.query(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [contractId]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    const res = await upload(contractId);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('not_draft');
    expect(consentFiles()).toEqual([]);
  });

  it('不是已核對的所有權人（物件還在核對中）：建不了合約，所以沒有可上傳的對象；不存在的合約 404', async () => {
    await ready();
    expect((await upload(newUlid())).status).toBe(404);
    expect((await upload('not-a-ulid')).status).toBe(404);
    expect(consentFiles()).toEqual([]);
  });

  it('上傳寫稽核事件，payload 只放 ID、種類與數量，不放姓名與檔名', async () => {
    const { contractId } = await ready();
    const { data } = await json(await upload(contractId));
    const events = (await auditActions(kit.kit.orgA)).filter((e) => e.action === 'co_owner_consent.upload');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ object_id: data.id, payload: { contract_id: contractId, kind: 'consent_letter', covered_count: 1, byte_size: PDF.length } });
    expect(JSON.stringify(events)).not.toMatch(/王○華|同意書\.pdf/);
  });
});

describe('讀原檔與撤下', () => {
  it('讀原檔：位元組一致，加 nosniff 與 no-store，每次讀取各寫一筆 vault.read', async () => {
    const { contractId } = await ready();
    const { data } = await json(await upload(contractId));
    const res = await readFile(contractId, data.id);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
    await readFile(contractId, data.id);
    const reads = (await auditActions(kit.kit.orgA)).filter((e) => e.action === 'vault.read');
    expect(reads).toHaveLength(2);
    expect(reads[0].payload).toEqual({ contract_id: contractId, reader: 'member' });
  });

  it('檔案內容被改過：409，不提供。檔案遺失：404', async () => {
    const { contractId } = await ready();
    const { data } = await json(await upload(contractId));
    const [stored] = consentFiles();
    const fs = await import('node:fs');
    const path = await import('node:path');
    const full = path.join(kit.storeRoot, stored);
    fs.writeFileSync(full, 'tampered');
    expect((await readFile(contractId, data.id)).status).toBe(409);
    fs.rmSync(full);
    expect((await readFile(contractId, data.id)).status).toBe(404);
  });

  it('撤下：200，檔案刪除，之後讀不到（與不存在相同的 404），不能再撤下', async () => {
    const { contractId } = await ready();
    const { data } = await json(await upload(contractId));
    const res = await withdraw(contractId, data.id);
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ id: data.id, status: 'withdrawn' });
    expect(consentFiles()).toEqual([]);
    const gone = await readFile(contractId, data.id);
    const missing = await readFile(contractId, newUlid());
    expect(gone.status).toBe(404);
    expect(await gone.text()).toBe(await missing.text());
    const again = await withdraw(contractId, data.id);
    expect(again.status).toBe(409);
    expect((await json(again)).code).toBe('not_pending');
    expect((await json(await list(contractId))).data.consents[0]).toMatchObject({ status: 'withdrawn', seq: 1 });
    expect((await auditActions(kit.kit.orgA)).filter((e) => e.action === 'co_owner_consent.withdraw')).toHaveLength(1);
  });
});

describe('存取控制：回應與「不存在」逐位元相同', () => {
  it('唯讀成員：四個 route 與告知都回 404', async () => {
    const { contractId } = await ready();
    const { data } = await json(await upload(contractId));
    actAsContext({ kind: 'org', orgId: kit.kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'viewer', requestId: 'test' });
    const missing = await (await list(newUlid())).text();
    for (const res of [await list(contractId), await upload(contractId), await readFile(contractId, data.id), await withdraw(contractId, data.id), await notice(contractId)]) {
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(missing);
    }
  });

  it('承租人（party 脈絡）：403 此操作需要組織身分，不碰檔案', async () => {
    const { contractId } = await ready();
    const { data } = await json(await upload(contractId));
    actAsContext({ kind: 'party', userId: newUlid(), partyId: newUlid(), requestId: 'test' });
    expect((await upload(contractId)).status).toBe(403);
    expect((await readFile(contractId, data.id)).status).toBe(403);
    expect((await withdraw(contractId, data.id)).status).toBe(403);
    expect((await list(contractId)).status).toBe(403);
  });

  it('同物件的另一位共有人（乙組織）：看不到、讀不到、撤不掉，也不知道有沒有上傳，回應與猜錯 ID 相同', async () => {
    const { contractId, anchorKey } = await ready();
    const brotherContract = await brotherJoins(anchorKey);
    const { data } = await json(await upload(contractId));
    actAs(kit.kit.orgB);
    const missingContract = newUlid();
    const missingConsent = newUlid();
    const expected = await (await list(missingContract)).text();
    for (const res of [await list(contractId), await upload(contractId), await notice(contractId)]) {
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(expected);
    }
    // 弟弟用王先生的合約 ID 加上真實的同意書 ID，與用不存在的 ID，回應相同
    for (const call of [readFile, withdraw]) {
      const real = await call(contractId, data.id);
      const fake = await call(missingContract, missingConsent);
      expect(real.status).toBe(404);
      expect(await real.text()).toBe(await fake.text());
    }
    // 弟弟自己的合約：用王先生的同意書 ID 讀，得到 404（同意書不是他的組織的）
    const crossRead = await readFile(brotherContract, data.id);
    const crossWithdraw = await withdraw(brotherContract, data.id);
    expect(crossRead.status).toBe(404);
    expect(crossWithdraw.status).toBe(404);
    expect(consentFiles()).toHaveLength(1);
    expect((await auditActions(kit.kit.orgB)).filter((e) => e.action.startsWith('co_owner_consent.') || e.action === 'vault.read')).toEqual([]);
  });

  it('弟弟自己的讀取回應，在王先生上傳、撤下前後逐位元相同', async () => {
    const { contractId, anchorKey } = await ready();
    const brotherContract = await brotherJoins(anchorKey);
    const brotherSees = async () => {
      actAs(kit.kit.orgB);
      const out = JSON.stringify([await (await list(brotherContract)).json(), await (await list(contractId)).text()]);
      actAs(kit.kit.orgA);
      return out;
    };
    const before = await brotherSees();
    const { data } = await json(await upload(contractId));
    expect(await brotherSees()).toBe(before);
    await readFile(contractId, data.id);
    await withdraw(contractId, data.id);
    expect(await brotherSees()).toBe(before);
  });

  it('弟弟在不在平台上，王先生得到的上傳與列表回應一字不差（只有 ID 與時間不同）', async () => {
    const x = await ready();
    await brotherJoins(x.anchorKey);
    const y = await ready();
    const norm = (v: unknown) => JSON.stringify(v).replace(/[0-9A-HJKMNP-TV-Z]{26}/g, '<ID>').replace(/"uploaded_at":"[^"]*"/g, '"uploaded_at":"<T>"');
    const run = async (contractId: string) => {
      const first = await upload(contractId);
      const firstBody = await json(first);
      const blocked = await upload(contractId);
      const bad = await upload(contractId, { covered: [{ row_no: 1, holder_masked: '王○明' }] });
      const listed = await list(contractId);
      const withdrawn = await withdraw(contractId, firstBody.data.id);
      return { s: [first.status, blocked.status, bad.status, listed.status, withdrawn.status], bodies: [firstBody, await json(blocked), await json(bad), await json(listed), await json(withdrawn)] };
    };
    expect(norm(await run(x.contractId))).toBe(norm(await run(y.contractId)));
  });

  it('未登入：401', async () => {
    const { contractId } = await ready();
    const { actAsError } = await import('@/lib/pg/route-test-kit');
    const { Unauthenticated } = await import('@/lib/request-context');
    actAsError(new Unauthenticated());
    expect((await upload(contractId)).status).toBe(401);
    expect((await readFile(contractId, newUlid())).status).toBe(401);
    expect((await withdraw(contractId, newUlid())).status).toBe(401);
  });
});

describe('其他合約的行為不變', () => {
  it('上傳過同意書的草稿不能刪（同意書只增不改，外鍵擋下）：409，合約還在', async () => {
    const { contractId } = await ready();
    await upload(contractId);
    const res = await deleteContract(new NextRequest('http://localhost/x', { method: 'DELETE' }), ctx(contractId));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('has_co_owner_consent');
    // 撤下之後也一樣：資料只增不改
    const { data } = await json(await list(contractId));
    await withdraw(contractId, data.consents[0].id);
    expect((await deleteContract(new NextRequest('http://localhost/x', { method: 'DELETE' }), ctx(contractId))).status).toBe(409);
  });

  it('沒有上傳過同意書的草稿照常刪除', async () => {
    const { contractId } = await wangDraft();
    expect((await deleteContract(new NextRequest('http://localhost/x', { method: 'DELETE' }), ctx(contractId))).status).toBe(200);
  });
});
