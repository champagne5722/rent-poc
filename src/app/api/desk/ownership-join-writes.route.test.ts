import { currentNoticeVersion } from '@/lib/consent';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as deskDecision } from '@/app/api/desk/ownership/[id]/decision/route';
import { POST as postAnchorKey } from '@/app/api/properties/[id]/anchor-key/route';
import { POST as postConsent } from '@/app/api/properties/[id]/ownership/consent/route';
import { POST as postOwnership } from '@/app/api/properties/[id]/ownership/route';
import { POST as postSublet } from '@/app/api/properties/[id]/sublet-units/route';
import { POST as postProperty } from '@/app/api/properties/route';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { twoHalves } from '@/lib/ownership/outcome-cases';
import { actAs, actAsContext } from '@/lib/pg/route-test-kit';
import { setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let kit: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => kit.store,
}));

// MIL-225 資料段一與資料段四：弟弟加入後的三個寫入動作，與規則 1 的屋主（只有自己一個人）比較。
// 資料段一釘住了差異（新增分租單位 400、修正建號 409），資料段四（0108）讓這兩個動作與一般屋主相同。
// 這份測試確認三個動作的回應都與規則 1 的屋主相同，而且使用者看得到的文字不提合併、已有或其他人。
// 動作：新增分租單位、再送一次謄本、送修正建號。

const KEY = { city: 'A', town: '02', section: '0021', buildingNo: '21600', subNo: '' };
const PDF = new TextEncoder().encode('%PDF-1.7\n謄本內容');
beforeAll(async () => {
  kit = await setupPracticeKit();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
});
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (body?: unknown) => new Request('http://localhost/x', body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) });
async function actAsOperator() {
  const op = await kit.operatorAccount();
  actAsContext(await resolveRequestContext(op.token, new Date(Date.now() + 120_000), 'test'));
}
async function submitted(orgId: string) {
  actAs(orgId);
  const res = await postProperty(new NextRequest('http://localhost/api/properties', { method: 'POST', body: JSON.stringify({ name: '大安區溫馨兩房', address: '台北市大安區和平東路二段 100 號 3 樓', equipment: [], anchor: { key: KEY } }) }));
  const id = (await res.json()).data.id as string;
  await postConsent(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ decision: 'agree', version: currentNoticeVersion('transcript_id_pii') }) }), ctx(id));
  const form = new FormData();
  form.set('claimed_owner', '王大明');
  form.set('acquired_at', '2026-11-01');
  form.set('file', new File([PDF as BlobPart], '謄本.pdf', { type: 'application/pdf' }));
  await postOwnership(new NextRequest('http://localhost/x', { method: 'POST', body: form }), ctx(id));
  const rows = await kit.kit.asOwner(async (db) => (await db.query<{ id: string; payload: Record<string, string> }>(`SELECT id, payload FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open'`)).rows);
  return { id, itemId: rows.find((r) => r.payload.claimant_org_id === orgId)!.id };
}
const decide = (itemId: string, applicant: number) => deskDecision(req({ key_match: true, holder_match: true, reason: '相符', roster: twoHalves(applicant) }), ctx(itemId));
async function writes(id: string) {
  actAs(kit.kit.orgB);
  const out: Record<string, { status: number; text: string }> = {};
  const rec = async (name: string, p: Promise<Response>) => {
    const r = await p;
    out[name] = { status: r.status, text: await r.text() };
  };
  await rec('sublet', postSublet(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ label: '一樓' }) }), ctx(id)));
  const form = new FormData();
  form.set('claimed_owner', '王大明');
  form.set('acquired_at', '2026-11-01');
  form.set('file', new File([PDF as BlobPart], '謄本.pdf', { type: 'application/pdf' }));
  await rec('resubmit', postOwnership(new NextRequest('http://localhost/x', { method: 'POST', body: form }), ctx(id)));
  await rec('rekey', postAnchorKey(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ ...KEY, buildingNo: '21699' }) }), ctx(id)));
  return out;
}
const LEAK = /合併|已有|其他|別人|別的|共有/;
const ULID = /[0-9A-HJKMNP-TV-Z]{26}/g;
/** 把 ID 換成固定樣本，留下形狀。同一個 ID 在同一份內容換成同一個樣本。 */
function normalizeIds(text: string): string {
  const seen = new Map<string, string>();
  return text.replace(ULID, (m) => {
    if (!seen.has(m)) seen.set(m, `<id${seen.size}>`);
    return seen.get(m)!;
  });
}

describe('弟弟加入後的寫入動作，與規則 1 的屋主比較', () => {
  async function bothSides() {
    const a = await submitted(kit.kit.orgA);
    await actAsOperator();
    await decide(a.itemId, 1);
    const b = await submitted(kit.kit.orgB);
    await actAsOperator();
    await decide(b.itemId, 2);
    const joined = await writes(b.id);
    await kit.reset();
    const c = await submitted(kit.kit.orgB);
    await actAsOperator();
    await decide(c.itemId, 2);
    const alone = await writes(c.id);
    return { joined, alone };
  }

  it('再送一次謄本：兩邊相同，409 already_verified', async () => {
    const { joined, alone } = await bothSides();
    expect(joined.resubmit).toEqual({ status: 409, text: '{"error":"物件已通過核對，不需要再送謄本","code":"already_verified"}' });
    expect(joined.resubmit).toEqual(alone.resubmit);
  });

  it('新增分租單位：弟弟與規則 1 的屋主都回 201，形狀相同，文字不提合併、已有或其他人', async () => {
    const { joined, alone } = await bothSides();
    expect(alone.sublet.status).toBe(201);
    expect(joined.sublet.status).toBe(201);
    expect(normalizeIds(joined.sublet.text)).toBe(normalizeIds(alone.sublet.text));
    expect(joined.sublet.text).not.toMatch(LEAK);
  });

  it('送修正建號：弟弟與規則 1 的屋主都回 200 與 change_requested，形狀相同，文字不提合併、已有或其他人', async () => {
    const { joined, alone } = await bothSides();
    expect(alone.rekey.status).toBe(200);
    expect(JSON.parse(alone.rekey.text).data.change_requested).toBe(true);
    expect(joined.rekey.status).toBe(200);
    expect(JSON.parse(joined.rekey.text).data.change_requested).toBe(true);
    expect(normalizeIds(joined.rekey.text)).toBe(normalizeIds(alone.rekey.text));
    expect(joined.rekey.text).not.toMatch(LEAK);
  });
});
