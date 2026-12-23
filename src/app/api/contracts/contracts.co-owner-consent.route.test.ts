import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { CONSENT_STATUTE } from '@/lib/ownership/consent-threshold';
import { row, roster, threeThirds, twoHalves } from '@/lib/ownership/outcome-cases';
import type { RosterInput } from '@/lib/ownership/roster';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { actAs, nextAnchorKey, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import type { SignatureField } from '@/lib/types';
import { GET as getOne, PUT } from './[id]/route';
import { GET as getPractitioners } from './[id]/practitioners/route';
import { POST as send } from './[id]/send/route';
import { POST as createRoute } from './route';
import { deliverDraft } from './review-delivery-test-kit';
import { checkThenSend } from './send-check-test-kit';

// 簽署模組把文件寫在 DATA_DIR。換成暫存目錄，測試不碰 repo 的 data/
vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-co-owner-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// MIL-226 資料段：送簽前檢查共有人的同意門檻（民法第 820 條第 1 項）。
// 接縫是 POST /api/contracts/[id]/send 與 GET /api/contracts/[id]/practitioners（送簽預覽，原因必須一致）。
// 王先生是甲組織，弟弟是乙組織。資料庫函式本身的案例在 src/lib/pg/co-owner-consent.test.ts。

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
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string) => new NextRequest('http://localhost/api/contracts/x', { method });

const READY_FIELDS = {
  landlordName: '王大明',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
  rent: 21000,
};
const SIGNATURE_FIELDS: SignatureField[] = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];

/** 王先生（甲）在已核對、帶所有權部的物件上備一份欄位齊全的草稿。 */
async function draftOn(propertyId: string): Promise<string> {
  const created = await createRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  expect(created.status).toBe(201);
  const id = (await json(created)).data.id as string;
  const saved = await PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields: READY_FIELDS, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }) }), ctx(id));
  expect(saved.status).toBe(200);
  // 審閱期（MIL-242）：線上送簽要有交付日並滿三個曆日。本檔測的是共有人同意，所以先交付
  await deliverDraft(id);
  return id;
}

/** 王先生建立並核對通過一個帶所有權部的物件，回傳合約草稿的 ID。 */
async function wangDraft(input: RosterInput, anchorKey = nextAnchorKey()): Promise<{ id: string; anchorKey: ReturnType<typeof nextAnchorKey> }> {
  actAs(kit.orgA);
  const propertyId = await createPropertyAt(kit, 'verified', { roster: input, anchorKey });
  return { id: await draftOn(propertyId), anchorKey };
}

const statusOf = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data.status as string;
const reasonsOf = (reasons: Array<{ code: string }>) => reasons.map((r) => r.code);

describe('各 1/2 兩人，王先生一個人出面（民法第 820 條第 1 項）', () => {
  it('送簽被擋下：400，原因寫條號與差距，不寫契約無效，合約維持草稿', async () => {
    const { id } = await wangDraft(twoHalves(1));
    actAs(kit.orgA);
    // 送簽前檢查 API 與送簽一致（#1116）
    const { res } = await checkThenSend(id);
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(reasonsOf(body.reasons)).toEqual(['co_owner_consent_below_threshold']);
    const [reason] = body.reasons;
    expect(reason.message).toContain(CONSENT_STATUTE);
    expect(reason.message).toContain('人數還差 1 位。');
    expect(reason.message).toContain('需要你與王○華（1/2）同意。');
    expect(JSON.stringify(body)).not.toMatch(/無效|租約/);
    expect(reason.coOwnerConsent).toMatchObject({ met: false, total: 2, agreedCount: 1, countGap: 1, minimalMore: 1 });
    expect(reason.coOwnerConsent.candidates).toEqual([{ rowNo: 2, holderMasked: '王○華', shareNum: 1, shareDen: 2 }]);
    expect(body.error).toContain('無法送簽');
    expect(await statusOf(id)).toBe('draft');
  });

  it('送簽預覽列出的原因與送簽逐位元相同', async () => {
    const { id } = await wangDraft(twoHalves(1));
    const preview = await json(await getPractitioners(req('GET'), ctx(id)));
    expect(preview.data.evaluation.ok).toBe(false);
    const sent = await json(await send(req('POST'), ctx(id)));
    expect(JSON.stringify(sent.reasons)).toBe(JSON.stringify(preview.data.evaluation.reasons));
  });

  it('弟弟在不在平台上，王先生得到的回應逐位元相同（不洩漏）', async () => {
    // 物件 X：弟弟已加入。物件 Y：同樣的所有權部，弟弟不在平台上
    const x = await wangDraft(twoHalves(1));
    actAs(kit.orgB);
    await createPropertyAt(kit, 'verified', { roster: twoHalves(2), anchorKey: x.anchorKey });
    const y = await wangDraft(twoHalves(1));

    actAs(kit.orgA);
    const sentX = await json(await send(req('POST'), ctx(x.id)));
    const sentY = await json(await send(req('POST'), ctx(y.id)));
    expect(JSON.stringify(sentX.reasons)).toBe(JSON.stringify(sentY.reasons));
    const previewX = await json(await getPractitioners(req('GET'), ctx(x.id)));
    const previewY = await json(await getPractitioners(req('GET'), ctx(y.id)));
    expect(JSON.stringify(previewX.data.evaluation)).toBe(JSON.stringify(previewY.data.evaluation));
    // 兩份的 HTTP 狀態與錯誤文字也相同
    expect(sentX.error).toBe(sentY.error);
    // 弟弟也在平台上，王先生一個人出面仍然不過（P3：兩位都在平台上也不算同意）
    expect(reasonsOf(sentX.reasons)).toEqual(['co_owner_consent_below_threshold']);
  });
});

describe('其他所有權部', () => {
  it('各 1/3 三人，一人出面：擋下，列兩位候選', async () => {
    const { id } = await wangDraft(threeThirds(1));
    const body = await json(await send(req('POST'), ctx(id)));
    expect(reasonsOf(body.reasons)).toEqual(['co_owner_consent_below_threshold']);
    expect(body.reasons[0].coOwnerConsent.candidates.map((c: { rowNo: number }) => c.rowNo)).toEqual([2, 3]);
    expect(body.reasons[0].coOwnerConsent.minimalRows).toBeNull();
  });

  it('一人 3/4，另兩人各 1/8：王先生一個人出面就通過（逾三分之二，人數不計）', async () => {
    const { id } = await wangDraft(roster('common', [row('王○明', '0001', [3, 4], true), row('王○華', '0002', [1, 8]), row('王○珍', '0003', [1, 8])]));
    const preview = await json(await getPractitioners(req('GET'), ctx(id)));
    expect(preview.data.evaluation).toMatchObject({ ok: true, reasons: [] });
    const res = await send(req('POST'), ctx(id));
    expect(res.status).toBe(200);
    expect(await statusOf(id)).toBe('awaiting_tenant');
  });

  it('單獨所有：通過，預覽沒有任何提示', async () => {
    const { id } = await wangDraft(roster('sole', [row('王○明', '0001', [1, 1], true)]));
    const preview = await json(await getPractitioners(req('GET'), ctx(id)));
    expect(preview.data.evaluation).toMatchObject({ ok: true, reasons: [], notices: [] });
    expect((await send(req('POST'), ctx(id))).status).toBe(200);
  });

  it('沒有所有權部的舊物件：不擋，行為與 MIL-226 之前相同', async () => {
    actAs(kit.orgA);
    const propertyId = await createPropertyAt(kit, 'verified');
    const id = await draftOn(propertyId);
    expect((await send(req('POST'), ctx(id))).status).toBe(200);
  });
});

describe('契約的權利範圍（rightsScope，範本 v4）', () => {
  const fieldsOf = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data.fields as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const put = (id: string, fields: Record<string, unknown>) => PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields }) }), ctx(id));

  it('建立時由伺服器端帶入出面簽約人的應有部分，綁範本 v5', async () => {
    const { id } = await wangDraft(twoHalves(1));
    expect(await fieldsOf(id)).toMatchObject({ rightsScope: { kind: 'share', num: 1, den: 2 }, templateId: 'residential-lease', templateVersion: 6 });
  });

  it('弟弟出面：帶入他自己的應有部分，不是王先生的', async () => {
    const x = await wangDraft(roster('common', [row('王○明', '0001', [3, 4], true), row('王○華', '0002', [1, 4])]));
    actAs(kit.orgB);
    const brotherProperty = await createPropertyAt(kit, 'verified', {
      roster: roster('common', [row('王○明', '0001', [3, 4]), row('王○華', '0002', [1, 4], true)]),
      anchorKey: x.anchorKey,
    });
    const id = await draftOn(brotherProperty);
    expect((await fieldsOf(id)).rightsScope).toEqual({ kind: 'share', num: 1, den: 4 });
    actAs(kit.orgA);
    expect((await fieldsOf(x.id)).rightsScope).toEqual({ kind: 'share', num: 3, den: 4 });
  });

  it('單獨所有是「全部」', async () => {
    const { id } = await wangDraft(roster('sole', [row('王○明', '0001', [1, 1], true)]));
    expect((await fieldsOf(id)).rightsScope).toEqual({ kind: 'whole' });
  });

  it('沒有所有權部的舊物件：沒有這個欄位', async () => {
    const id = await draftOn(await createPropertyAt(kit, 'verified'));
    expect(await fieldsOf(id)).not.toHaveProperty('rightsScope');
  });

  it('使用者不能改：存檔時傳來的值一律丟掉，沒有欄位的合約也不能加', async () => {
    const { id } = await wangDraft(twoHalves(1));
    expect((await put(id, { rightsScope: { kind: 'whole' } })).status).toBe(200);
    expect((await fieldsOf(id)).rightsScope).toEqual({ kind: 'share', num: 1, den: 2 });
    expect((await put(id, { rightsScope: null, rent: 22000 })).status).toBe(200);
    expect(await fieldsOf(id)).toMatchObject({ rightsScope: { kind: 'share', num: 1, den: 2 }, rent: 22000 });

    const legacy = await draftOn(await createPropertyAt(kit, 'verified'));
    expect((await put(legacy, { rightsScope: { kind: 'whole' } })).status).toBe(200);
    expect(await fieldsOf(legacy)).not.toHaveProperty('rightsScope');
  });
});
