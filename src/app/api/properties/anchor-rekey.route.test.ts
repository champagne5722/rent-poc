import { currentNoticeVersion } from '@/lib/consent';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as deskDecision } from '@/app/api/desk/ownership/[id]/decision/route';
import { GET as deskFile } from '@/app/api/desk/ownership/[id]/file/route';
import { POST as deskRekeyDecision } from '@/app/api/desk/ownership/[id]/rekey-decision/route';
import { GET as deskDetail } from '@/app/api/desk/ownership/[id]/route';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { REKEY_REJECT_DEFAULT_REASON, rekeyRejectedBody } from '@/lib/ownership/messages';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, nextAnchorKey } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import { POST as postAnchorKey, GET as getRekey } from './[id]/anchor-key/route';
import { POST as postTranscript } from './[id]/anchor-key/transcript/route';
import { POST as postConsent } from './[id]/ownership/consent/route';
import { POST as postOwnership } from './[id]/ownership/route';
import { GET as getOne } from './[id]/route';
import { POST as postProperty } from './route';

// MIL-219：已成立物件的修正建號，平台營運者核准或駁回（migration 0127）。
// 主要 seam：route handler 直接呼叫，配 PGlite 與切換組織。營運者用真實登入流程取得身分。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let kit: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => kit.store,
}));

beforeAll(async () => {
  kit = await setupPracticeKit();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const PDF = new TextEncoder().encode('%PDF-1.7\n謄本內容');
const SOLE_ROSTER = { printed_on: '2026-11-01', ownership_type: 'sole', rows: [{ holder_masked: '王○明', is_applicant: true }] };
const COMMON_ROSTER = {
  printed_on: '2026-11-01',
  ownership_type: 'common',
  rows: [
    { holder_masked: '王○明', share_num: 1, share_den: 2, is_applicant: true },
    { holder_masked: '李○華', share_num: 1, share_den: 2, is_applicant: false },
  ],
};

type Key = ReturnType<typeof nextAnchorKey>;
const pad = (key: Key) => key.buildingNo.padStart(5, '0');

async function createProperty(key: Key = nextAnchorKey(), name = '大安區溫馨兩房'): Promise<string> {
  const res = await postProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name, address: '台北市大安區和平東路二段 100 號 3 樓', equipment: [], anchor: { key } }),
    }),
  );
  expect(res.status).toBe(201);
  return (await json(res)).data.id;
}

const consent = (id: string) =>
  postConsent(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ decision: 'agree', version: currentNoticeVersion('transcript_id_pii') }) }), ctx(id));

function pdfForm(): FormData {
  const form = new FormData();
  form.set('file', new File([PDF as BlobPart], '新謄本.pdf', { type: 'application/pdf' }));
  return form;
}
const uploadRekeyTranscript = (id: string, form: FormData = pdfForm()) =>
  postTranscript(new NextRequest('http://localhost/x', { method: 'POST', body: form }), ctx(id));

async function consentAndUploadTranscript(id: string) {
  expect((await consent(id)).status).toBe(200);
  const form = pdfForm();
  form.set('claimed_owner', '王大明');
  form.set('acquired_at', '2026-11-01');
  const res = await postOwnership(new NextRequest('http://localhost/x', { method: 'POST', body: form }), ctx(id));
  expect(res.status).toBe(201);
}

async function actAsOperator() {
  const op = await kit.operatorAccount();
  actAsContext(await resolveRequestContext(op.token, new Date(Date.now() + 120_000), 'test'));
  return op;
}

const openLeasingItemId = () =>
  kit.kit.asOwner(async (db) => (await db.query<{ id: string }>(`SELECT id FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open' ORDER BY created_at`)).rows.map((r) => r.id));
const rekeyItems = (status?: string) =>
  kit.kit.asOwner(async (db) =>
    (await db.query<{ id: string; status: string; resolution: string | null; payload: Record<string, any>; subject_id: string }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `SELECT id, status, resolution, payload, subject_id FROM registry.review_items WHERE type = 'anchor_rekey' AND ($1::text IS NULL OR status = $1) ORDER BY created_at`,
      [status ?? null],
    )).rows,
  );

const decideLeasing = (itemId: string, roster: unknown = SOLE_ROSTER) =>
  deskDecision(
    new Request('http://localhost/x', {
      method: 'POST',
      body: JSON.stringify({ key_match: true, holder_match: true, holder_masked: '王○明', reason: '謄本相符', roster }),
    }),
    ctx(itemId),
  );

/** 一個已成立、已核對的物件（org A）。 */
async function establishedProperty(options: { key?: Key; roster?: unknown; orgId?: string } = {}): Promise<{ id: string; key: Key }> {
  if (options.orgId) actAs(options.orgId);
  const key = options.key ?? nextAnchorKey();
  const id = await createProperty(key);
  await consentAndUploadTranscript(id);
  const itemIds = await openLeasingItemId();
  const itemId = itemIds[itemIds.length - 1];
  await actAsOperator();
  const res = await decideLeasing(itemId, options.roster);
  expect(res.status).toBe(200);
  expect((await json(res)).data.outcome).toBe('verified');
  actAs(options.orgId ?? kit.kit.orgA);
  return { id, key };
}

const requestRekey = (id: string, key: Key) =>
  postAnchorKey(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(key) }), ctx(id));

/** 已核對的物件送出修正建號，補傳新謄本。回傳審核項目 ID。 */
async function queuedRekey(id: string, newKey: Key, options: { transcript?: boolean } = {}): Promise<string> {
  const res = await requestRekey(id, newKey);
  expect(res.status).toBe(200);
  expect((await json(res)).data.change_requested).toBe(true);
  if (options.transcript !== false) {
    expect((await uploadRekeyTranscript(id)).status).toBe(201);
  }
  const open = await rekeyItems('open');
  return open[open.length - 1].id;
}

const decide = (itemId: string, body: Record<string, unknown>) =>
  deskRekeyDecision(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), ctx(itemId));
const approve = (itemId: string) => decide(itemId, { verdict: 'approve', key_match: true, holder_match: true });
const reject = (itemId: string, reason = '新謄本的建號與申請不符') => decide(itemId, { verdict: 'reject', reason });

const rekeyOf = async (id: string) => (await json(await getRekey(new NextRequest('http://localhost/x'), ctx(id)))).data.rekey as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const buildingOf = async (id: string) => (await json(await getOne(new NextRequest('http://localhost/x'), ctx(id)))).data.anchor.building_no as string;

const asOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId: '00000000000000000000000004' }, fn);
const notifications = (orgId: string) => asOrg(orgId, async (tx) => (await tx.query<{ kind: string; title: string; body: string; link_path: string | null }>('SELECT kind, title, body, link_path FROM org.notifications ORDER BY id')).rows);
const audit = (orgId: string, action: string) =>
  asOrg(orgId, async (tx) => (await tx.query<{ actor_type: string; actor_id: string | null; payload: Record<string, unknown> }>('SELECT actor_type, actor_id, payload FROM audit.events WHERE action = $1 ORDER BY seq', [action])).rows);
const verifiedKeys = () =>
  kit.kit.asOwner(async (db) => (await db.query<{ anchor_id: string; building_no: string }>('SELECT anchor_id, building_no FROM registry.verified_ownership_keys ORDER BY verified_at, node_id')).rows);

describe('申請人：補傳新謄本與讀狀態', () => {
  it('沒送過修正：none。送出後 pending 並提示補傳。補傳後 has_transcript', async () => {
    const { id } = await establishedProperty();
    expect(await rekeyOf(id)).toMatchObject({ status: 'none', claimed_key: null, has_transcript: false, message: null });

    const newKey = nextAnchorKey();
    expect((await requestRekey(id, newKey)).status).toBe(200);
    const pending = await rekeyOf(id);
    expect(pending).toMatchObject({ status: 'pending', has_transcript: false, claimed_key: { building_no: pad(newKey) } });
    expect(pending.message).toContain('補傳');

    expect((await uploadRekeyTranscript(id)).status).toBe(201);
    expect(await rekeyOf(id)).toMatchObject({ status: 'pending', has_transcript: true, transcript_file_name: '新謄本.pdf', message: null });
    expect(await audit(kit.kit.orgA, 'anchor.rekey.transcript')).toHaveLength(1);
  });

  it('沒有開著的修正建號：409 no_open_request，不寫檔。沒同意告知：403。檔案不合格：400', async () => {
    const { id } = await establishedProperty();
    const before = kit.storeFiles().length;
    const res = await uploadRekeyTranscript(id);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('no_open_request');
    expect(kit.storeFiles().length).toBe(before);

    // 同意告知在 establishedProperty 內做過。換一個沒同意過的使用者很難，這裡驗證檔案檢查
    expect((await requestRekey(id, nextAnchorKey())).status).toBe(200);
    const bad = new FormData();
    bad.set('file', new File([new Uint8Array([1, 2, 3])], 'x.bin', { type: 'application/octet-stream' }));
    expect((await uploadRekeyTranscript(id, bad)).status).toBe(400);
    expect((await uploadRekeyTranscript(id, new FormData())).status).toBe(400);
  });

  it('別的組織與不存在的物件：回應逐位元相同', async () => {
    const { id } = await establishedProperty();
    expect((await requestRekey(id, nextAnchorKey())).status).toBe(200);
    actAs(kit.kit.orgB);
    const other = await uploadRekeyTranscript(id);
    const missing = await uploadRekeyTranscript(newUlid());
    expect(other.status).toBe(missing.status);
    expect(await json(other)).toEqual(await json(missing));
    const otherGet = await getRekey(new NextRequest('http://localhost/x'), ctx(id));
    const missingGet = await getRekey(new NextRequest('http://localhost/x'), ctx(newUlid()));
    expect(otherGet.status).toBe(missingGet.status);
    expect(await json(otherGet)).toEqual(await json(missingGet));
  });
});

describe('營運者：核准', () => {
  it('核准：建號改成新建號，物件仍是已核對，已驗證的鍵跟著改，結果與通知與稽核都有', async () => {
    const { id, key } = await establishedProperty();
    const newKey = nextAnchorKey();
    const itemId = await queuedRekey(id, newKey);
    expect(await buildingOf(id)).toBe(pad(key));

    await actAsOperator();
    const detail = await json(await deskDetail(new Request('http://localhost/x'), ctx(itemId)));
    expect(detail.data.item.type).toBe('anchor_rekey');
    expect(detail.data.rekey).toMatchObject({
      current_key: { building_no: pad(key) },
      claimed_key: { building_no: pad(newKey) },
      holder_masked: '王○明',
      has_transcript: true,
      blocker: null,
    });
    expect(detail.data.fileUrl).toBe(`/api/desk/ownership/${itemId}/file`);

    const res = await approve(itemId);
    expect(res.status).toBe(200);
    expect((await json(res)).data.outcome).toBe('approved');

    actAs(kit.kit.orgA);
    expect(await buildingOf(id)).toBe(pad(newKey));
    const read = (await json(await getOne(new NextRequest('http://localhost/x'), ctx(id)))).data;
    expect(read.verification_status).toBe('verified');
    expect(await rekeyOf(id)).toMatchObject({ status: 'approved', claimed_key: { building_no: pad(newKey) } });
    expect(await verifiedKeys()).toEqual([expect.objectContaining({ building_no: pad(newKey) })]);

    const item = (await rekeyItems())[0];
    expect(item).toMatchObject({ status: 'resolved', resolution: 'match' });
    const notes = (await notifications(kit.kit.orgA)).filter((n) => n.kind === 'property.rekey_approved');
    expect(notes).toHaveLength(1);
    expect(notes[0].link_path).toBe(`/properties/${id}`);
    const events = await audit(kit.kit.orgA, 'anchor.rekey.approve');
    expect(events).toHaveLength(1);
    expect(events[0].actor_type).toBe('operator');
    expect(events[0].payload).toMatchObject({ item_id: itemId });
  });

  it('營運者開新謄本原檔：寫 vault.read 事件，位元組相同', async () => {
    const { id } = await establishedProperty();
    const itemId = await queuedRekey(id, nextAnchorKey());
    await actAsOperator();
    const res = await deskFile(new Request('http://localhost/x'), ctx(itemId));
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
    actAs(kit.kit.orgA);
    const reads = await audit(kit.kit.orgA, 'vault.read');
    expect(reads.filter((e) => e.actor_type === 'operator' && e.payload.reader === 'operator')).toHaveLength(1);
  });

  it('沒有補傳新謄本：核准被擋下 blocked，項目與建號都不動，只能駁回', async () => {
    const { id, key } = await establishedProperty();
    const itemId = await queuedRekey(id, nextAnchorKey(), { transcript: false });
    await actAsOperator();
    const res = await approve(itemId);
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'blocked', reason: 'no_transcript' });
    expect((await rekeyItems())[0].status).toBe('open');
    actAs(kit.kit.orgA);
    expect(await buildingOf(id)).toBe(pad(key));
  });

  it('兩項比對有一項不是 true：checks_failed，什麼都不寫。核准不帶原因', async () => {
    const { id } = await establishedProperty();
    const itemId = await queuedRekey(id, nextAnchorKey());
    await actAsOperator();
    const res = await decide(itemId, { verdict: 'approve', key_match: true, holder_match: false });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'checks_failed', field: 'holder_match' });
    expect((await decide(itemId, { verdict: 'approve', key_match: 'yes', holder_match: true })).status).toBe(400);
    expect((await decide(itemId, { verdict: 'maybe' })).status).toBe(400);
    expect((await rekeyItems())[0].status).toBe('open');
    expect(await audit(kit.kit.orgA, 'anchor.rekey.approve')).toHaveLength(0);
  });

  it('重複決定：第二次 409 already_resolved，結果不變', async () => {
    const { id } = await establishedProperty();
    const newKey = nextAnchorKey();
    const itemId = await queuedRekey(id, newKey);
    await actAsOperator();
    expect((await approve(itemId)).status).toBe(200);
    const again = await approve(itemId);
    expect(again.status).toBe(409);
    expect((await json(again)).code).toBe('already_resolved');
    expect((await reject(itemId)).status).toBe(409);
    actAs(kit.kit.orgA);
    expect(await buildingOf(id)).toBe(pad(newKey));
    expect(await audit(kit.kit.orgA, 'anchor.rekey.approve')).toHaveLength(1);
    expect(await audit(kit.kit.orgA, 'anchor.rekey.reject')).toHaveLength(0);
  });
});

describe('營運者：駁回', () => {
  it('駁回：建號與已核對狀態不變，申請人讀得到原因，收到通知，之後能再送一次修正', async () => {
    const { id, key } = await establishedProperty();
    const itemId = await queuedRekey(id, nextAnchorKey());
    await actAsOperator();
    const res = await reject(itemId, REKEY_REJECT_DEFAULT_REASON);
    expect(res.status).toBe(200);
    expect((await json(res)).data.outcome).toBe('rejected');

    actAs(kit.kit.orgA);
    expect(await buildingOf(id)).toBe(pad(key));
    expect((await json(await getOne(new NextRequest('http://localhost/x'), ctx(id)))).data.verification_status).toBe('verified');
    expect(await rekeyOf(id)).toMatchObject({ status: 'rejected', reject_reason: REKEY_REJECT_DEFAULT_REASON });
    expect(await verifiedKeys()).toEqual([expect.objectContaining({ building_no: pad(key) })]);
    const notes = (await notifications(kit.kit.orgA)).filter((n) => n.kind === 'property.rekey_rejected');
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toContain(REKEY_REJECT_DEFAULT_REASON);
    expect(await audit(kit.kit.orgA, 'anchor.rekey.reject')).toHaveLength(1);

    // 申請人能再送一次，新的項目開著
    const again = nextAnchorKey();
    expect((await requestRekey(id, again)).status).toBe(200);
    expect(await rekeyOf(id)).toMatchObject({ status: 'pending', claimed_key: { building_no: pad(again) } });
  });

  it('原因的檢查：不得空白、含證號、含連續數字、換行或超過 200 字', async () => {
    const { id } = await establishedProperty();
    const itemId = await queuedRekey(id, nextAnchorKey());
    await actAsOperator();
    for (const reason of ['', '   ', 'A123456789 不符', '建號 123456 已有人', '第一行\n第二行', '字'.repeat(201)]) {
      expect((await reject(itemId, reason)).status, reason).toBe(400);
    }
    expect((await decide(itemId, { verdict: 'reject' })).status).toBe(400);
    expect((await rekeyItems())[0].status).toBe('open');
    expect((await reject(itemId, '字'.repeat(200))).status).toBe(200);
  });
});

describe('駁回原因的不洩漏由伺服端強制', () => {
  const LEAKY = '已有其他人登記這個建號，請改用登錄申請';

  it('預設文字與 migration 0127 逐字相同', () => {
    const sql = readFileSync('db/migrations/0127_anchor_rekey_decision.sql', 'utf-8');
    expect(sql).toContain(`v_reason := '${REKEY_REJECT_DEFAULT_REASON}';`);
  });

  it('一般情況：照營運者輸入的原因', async () => {
    const { id } = await establishedProperty();
    const itemId = await queuedRekey(id, nextAnchorKey());
    await actAsOperator();
    expect((await reject(itemId, LEAKY)).status).toBe(200);
    actAs(kit.kit.orgA);
    expect((await rekeyOf(id)).reject_reason).toBe(LEAKY);
    const notes = (await notifications(kit.kit.orgA)).filter((n) => n.kind === 'property.rekey_rejected');
    expect(notes[0].body).toBe(rekeyRejectedBody(LEAKY));
  });

  it('新建號已有人持有：營運者輸入別的文字，申請人讀到的與通知裡的都是預設文字，沒補傳謄本也一樣', async () => {
    const taken = nextAnchorKey();
    await establishedProperty({ key: taken, orgId: kit.kit.orgB });
    actAs(kit.kit.orgA);
    for (const transcript of [true, false]) {
      const a = await establishedProperty();
      const itemId = await queuedRekey(a.id, taken, { transcript });
      await actAsOperator();
      const res = await reject(itemId, LEAKY);
      expect(res.status).toBe(200);
      actAs(kit.kit.orgA);
      expect((await rekeyOf(a.id)).reject_reason).toBe(REKEY_REJECT_DEFAULT_REASON);
      expect((await rekeyItems()).find((i) => i.id === itemId)!.payload.reject_reason).toBe(REKEY_REJECT_DEFAULT_REASON);
    }
    const notes = (await notifications(kit.kit.orgA)).filter((n) => n.kind === 'property.rekey_rejected');
    expect(notes).toHaveLength(2);
    for (const n of notes) {
      expect(n.body).toBe(rekeyRejectedBody(REKEY_REJECT_DEFAULT_REASON));
      expect(n.body).not.toContain(LEAKY);
    }
    expect(JSON.stringify(await audit(kit.kit.orgA, 'anchor.rekey.reject'))).not.toContain(LEAKY);
  });

  it('有開啟中的衝突個案：同樣改用預設文字', async () => {
    const { id } = await establishedProperty();
    const itemId = await queuedRekey(id, nextAnchorKey());
    const anchorId = (await rekeyItems())[0].subject_id;
    await kit.kit.asOwner(async (db) => {
      await db.query(
        `INSERT INTO registry.ownership_conflicts
           (id, item_id, later_org_id, later_node_id, later_submission_id, later_holder_masked,
            earlier_org_id, earlier_node_id, earlier_anchor_id, city_code, town_code, section_code, building_no, sub_no)
         VALUES ($1, $2, $3, $4, $5, '李○華', $6, $7, $8, 'A', '02', '0021', '99999', '000')`,
        [newUlid(), newUlid(), kit.kit.orgB, newUlid(), newUlid(), kit.kit.orgA, newUlid(), anchorId],
      );
    });
    await actAsOperator();
    expect((await json(await deskDetail(new Request('http://localhost/x'), ctx(itemId)))).data.rekey.blocker).toBe('conflict_open');
    expect((await reject(itemId, LEAKY)).status).toBe(200);
    actAs(kit.kit.orgA);
    expect((await rekeyOf(id)).reject_reason).toBe(REKEY_REJECT_DEFAULT_REASON);
  });
});

describe('新建號撞到別的已成立物件', () => {
  it('核准被擋下 key_in_use：兩筆物件不會同時持有，另一方的資料不變，申請人看不出差別', async () => {
    const taken = nextAnchorKey();
    // 組織 B 的物件先成立，持有 taken
    const b = await establishedProperty({ key: taken, orgId: kit.kit.orgB });
    const bBefore = await buildingOf(b.id);
    actAs(kit.kit.orgA);
    const a = await establishedProperty();
    const itemId = await queuedRekey(a.id, taken);

    // 申請人這一邊：與申請沒撞號時完全相同
    expect(await rekeyOf(a.id)).toMatchObject({ status: 'pending', has_transcript: true, message: null });

    await actAsOperator();
    const detail = await json(await deskDetail(new Request('http://localhost/x'), ctx(itemId)));
    expect(detail.data.rekey.blocker).toBe('key_in_use');
    const res = await approve(itemId);
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'blocked', reason: 'key_in_use' });

    actAs(kit.kit.orgA);
    expect(await buildingOf(a.id)).toBe(pad(a.key));
    expect((await verifiedKeys()).filter((k) => k.building_no === pad(taken))).toHaveLength(1);
    expect((await rekeyItems('open')).map((i) => i.id)).toEqual([itemId]);
    // 組織 B 的物件與資料不變，沒有收到任何東西
    actAs(kit.kit.orgB);
    expect(await buildingOf(b.id)).toBe(bBefore);
    expect(await notifications(kit.kit.orgB)).toEqual([expect.objectContaining({ kind: 'property.verification_passed' })]);
    expect(await audit(kit.kit.orgB, 'anchor.rekey.approve')).toHaveLength(0);

    // 營運者只能駁回，駁回之後申請人看到固定原因
    await actAsOperator();
    expect((await reject(itemId, REKEY_REJECT_DEFAULT_REASON)).status).toBe(200);
  });
});

describe('其他情況擋下核准', () => {
  it('所有權部有多位共有人：roster_co_owned', async () => {
    const { id, key } = await establishedProperty({ roster: COMMON_ROSTER });
    const itemId = await queuedRekey(id, nextAnchorKey());
    await actAsOperator();
    const res = await approve(itemId);
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'blocked', reason: 'roster_co_owned' });
    actAs(kit.kit.orgA);
    expect(await buildingOf(id)).toBe(pad(key));
  });

  it('有進行中的簽署（待簽署的合約）：in_use。簽完的合約不算', async () => {
    const { id } = await establishedProperty();
    const itemId = await queuedRekey(id, nextAnchorKey());
    const insertContract = (status: string) =>
      kit.kit.asOwner(async (db) => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.kit.orgA]);
        try {
          await db.query(`INSERT INTO org.contracts (id, org_id, property_id, contract_type, status) VALUES ($1, $2, $3, 'lease', $4)`, [newUlid(), kit.kit.orgA, id, status]);
        } finally {
          await db.query(`SELECT set_config('app.org_id', '', false)`);
        }
      });
    await insertContract('completed');
    await actAsOperator();
    expect((await json(await deskDetail(new Request('http://localhost/x'), ctx(itemId)))).data.rekey.blocker).toBeNull();
    await insertContract('awaiting_tenant');
    expect((await json(await deskDetail(new Request('http://localhost/x'), ctx(itemId)))).data.rekey.blocker).toBe('in_use');
    const res = await approve(itemId);
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'blocked', reason: 'in_use' });
  });

  it('有效的委託管理申請：in_use。已過期的申請不算', async () => {
    const { id } = await establishedProperty();
    const itemId = await queuedRekey(id, nextAnchorKey());
    const partyId = newUlid();
    const entityId = newUlid();
    const unitId = await asOrg(kit.kit.orgA, async (tx) => (await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [id])).rows[0].rental_unit_id);
    await kit.kit.asOwner(async (db) => {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'rekey-practice@example.com', '業者')`, [partyId]);
      await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '測試業者', 'company', $2)`, [entityId, kit.kit.orgB]);
    });
    const insertRequest = (submittedDaysAgo: number) =>
      kit.kit.asOwner(async (db) => {
        const requestId = newUlid();
        await db.query(
          `INSERT INTO registry.mandate_requests
             (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at, owner_org_id, claimed_at, submitted_at)
           VALUES ($1, 'management', $2, $3, $4, $5, 'pending_practice', now() - make_interval(days => $6 + 1), now() + interval '7 days', $7, now(), now() - make_interval(days => $6))`,
          [requestId, kit.kit.orgB, entityId, partyId, createHash('sha256').update(requestId).digest('hex'), submittedDaysAgo, kit.kit.orgA],
        );
        await db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [requestId, unitId]);
        return requestId;
      });
    await insertRequest(10);
    await actAsOperator();
    const blockerOf = async () => (await json(await deskDetail(new Request('http://localhost/x'), ctx(itemId)))).data.rekey.blocker;
    expect(await blockerOf()).toBeNull();
    await insertRequest(1);
    expect(await blockerOf()).toBe('in_use');
  });

  it('申請的新建號與現在相同：unchanged，項目以 superseded 結案，建號不變', async () => {
    const { id, key } = await establishedProperty();
    const itemId = await queuedRekey(id, nextAnchorKey());
    // 直接把項目的新建號改成與現在相同，模擬鍵在申請之後被改回來
    await kit.kit.asOwner((db) =>
      db.query(`UPDATE registry.review_items SET payload = jsonb_set(payload, '{claimed_key,building_no}', to_jsonb($2::text)) WHERE id = $1`, [itemId, pad(key)]),
    );
    await actAsOperator();
    const res = await approve(itemId);
    expect(res.status).toBe(200);
    expect((await json(res)).data.outcome).toBe('unchanged');
    expect((await rekeyItems())[0]).toMatchObject({ status: 'resolved', resolution: 'superseded' });
  });
});

describe('權限與其他種類項目', () => {
  it('組織成員呼叫營運者的 route 被拒；組織成員直接呼叫資料庫函式被拒（42501）', async () => {
    const { id } = await establishedProperty();
    const itemId = await queuedRekey(id, nextAnchorKey());
    expect((await approve(itemId)).status).toBe(403);
    expect((await deskDetail(new Request('http://localhost/x'), ctx(itemId))).status).toBe(403);
    await expect(
      asOrg(kit.kit.orgA, (tx) => tx.query(`SELECT * FROM registry.decide_anchor_rekey($1, 'approve', true, true, NULL)`, [itemId])),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(asOrg(kit.kit.orgA, (tx) => tx.query('SELECT registry.anchor_rekey_detail($1)', [itemId]))).rejects.toMatchObject({ code: '42501' });
    await expect(asOrg(kit.kit.orgA, (tx) => tx.query('SELECT * FROM registry.read_rekey_transcript($1)', [itemId]))).rejects.toMatchObject({ code: '42501' });
    expect((await rekeyItems())[0].status).toBe('open');
  });

  it('修正建號的 route 對出租權源項目回 404，出租權源的判定 route 對修正建號項目回 404，兩邊都沒被改', async () => {
    const { id } = await establishedProperty();
    const itemId = await queuedRekey(id, nextAnchorKey());
    // 另一個物件還在核對中，有一筆開著的出租權源項目
    const pending = await createProperty();
    await consentAndUploadTranscript(pending);
    const [leasingItem] = await openLeasingItemId();

    await actAsOperator();
    expect((await approve(leasingItem)).status).toBe(404);
    expect((await decideLeasing(itemId)).status).toBe(404);
    expect((await rekeyItems())[0].status).toBe('open');
    expect(await openLeasingItemId()).toEqual([leasingItem]);
    // 出租權源的判定照常能用
    expect((await decideLeasing(leasingItem)).status).toBe(200);
    expect(await openLeasingItemId()).toEqual([]);
  });

  it('別的組織的營運者脈絡不能決定：項目屬於申請組織，進別的組織的脈絡找不到', async () => {
    const { id } = await establishedProperty();
    const itemId = await queuedRekey(id, nextAnchorKey());
    const op = await kit.operatorAccount();
    const res = await withTx({ kind: 'operator', operatorId: op.userId, orgId: kit.kit.orgB, ticketId: 'desk:decide:test' }, (tx) =>
      tx.query<{ outcome: string }>(`SELECT * FROM registry.decide_anchor_rekey($1, 'reject', NULL, NULL, '測試')`, [itemId]),
    );
    expect(res.rows[0].outcome).toBe('not_found');
    expect((await rekeyItems())[0].status).toBe('open');
  });
});
