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

// MIL-225 資料段一：弟弟加入後的三個寫入動作，與規則 1 的屋主（只有自己一個人）比較。
// 這些差異是已知的，不在這一段修，由資料段四處理。這份測試把現況釘住，並確認使用者看得到的文字不提合併、已有或其他人。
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
  await postConsent(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ decision: 'agree' }) }), ctx(id));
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

  it('新增分租單位：規則 1 回 201，弟弟回 400 與固定文字，文字不提合併、已有或其他人（資料段四處理）', async () => {
    const { joined, alone } = await bothSides();
    expect(alone.sublet.status).toBe(201);
    expect(joined.sublet).toEqual({ status: 400, text: '{"error":"目前不能新增分租單位"}' });
    expect(joined.sublet.text).not.toMatch(LEAK);
  });

  it('送修正建號：規則 1 回 200 與 change_requested，弟弟回 409 與固定文字，文字不提合併、已有或其他人（資料段四處理）', async () => {
    const { joined, alone } = await bothSides();
    expect(alone.rekey.status).toBe(200);
    expect(JSON.parse(alone.rekey.text).data.change_requested).toBe(true);
    expect(joined.rekey).toEqual({ status: 409, text: '{"error":"物件目前不能修正建號"}' });
    expect(joined.rekey.text).not.toMatch(LEAK);
  });
});
