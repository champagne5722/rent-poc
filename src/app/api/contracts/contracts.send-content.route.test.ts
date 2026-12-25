import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { pageText, readPdfItems } from '@/lib/pdf-text-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import type { SignableDocument, SigningProvider } from '@/lib/signing-module/provider';
import type { Contract, SignatureField } from '@/lib/types';
import { POST as recordDelivery } from './[id]/review-delivery/route';
import { DELETE as removeContract, GET as getOne, PUT } from './[id]/route';
import { POST as send } from './[id]/send/route';
import { deliverDraft } from './review-delivery-test-kit';
import { POST as createRoute } from './route';

// #1589：簽下的內容和系統留存的契約一定相同。
// 走真正的送簽路徑（route → sendContractForSigning → 簽署模組），服務商用替身，在它建立任務的期間改草稿。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-send-content-')),
  };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

/** 產生 PDF 之後、建立簽署任務之前執行 afterRender。 */
const renderer = vi.hoisted(() => ({ afterRender: null as null | (() => Promise<void>) }));
vi.mock('@/lib/contract-pdf', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/contract-pdf')>();
  return {
    ...real,
    contractPdfRenderer: (...args: Parameters<typeof real.contractPdfRenderer>) => {
      const found = real.contractPdfRenderer(...args);
      if (!found) return found;
      const renderWithPages: typeof found.renderWithPages = async (...input) => {
        const rendered = await found.renderWithPages(...input);
        const hook = renderer.afterRender;
        renderer.afterRender = null;
        await hook?.();
        return rendered;
      };
      return { ...found, renderWithPages };
    },
  };
});

/** 替身服務商：記下收到的 PDF 與撤回的任務，建立任務的期間執行 duringCreate。 */
const provider = vi.hoisted(() => ({
  duringCreate: null as null | (() => Promise<void>),
  documents: [] as { method: string; document: unknown }[],
  created: [] as string[],
  voided: [] as string[],
  voidError: null as Error | null,
}));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>();
  return { ...real, createMockProvider: (...args: Parameters<typeof real.createMockProvider>) => watched('online', real.createMockProvider(...args)) };
});
vi.mock('@/lib/signing-module/paper-adapter', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/signing-module/paper-adapter')>();
  return { ...real, createPaperProvider: (...args: Parameters<typeof real.createPaperProvider>) => watched('paper', real.createPaperProvider(...args)) };
});
function watched(method: string, real: SigningProvider): SigningProvider {
  return {
    ...real,
    createTask: async (input) => {
      const created = await real.createTask(input);
      provider.documents.push({ method, document: input.document });
      provider.created.push(created.taskRef);
      await provider.duringCreate?.();
      return created;
    },
    voidTask: async (taskRef) => {
      if (provider.voidError) throw provider.voidError;
      provider.voided.push(taskRef);
      await real.voidTask(taskRef);
    },
  };
}

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
}, 60_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
  renderer.afterRender = null;
  provider.duringCreate = null;
  provider.documents = [];
  provider.created = [];
  provider.voided = [];
  provider.voidError = null;
});
afterEach(() => vi.restoreAllMocks());

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/contracts/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

const FIELDS = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
  rent: 21000,
};
const BOXES: SignatureField[] = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];
type Method = 'online' | 'paper';

async function readyDraft(method: Method): Promise<string> {
  const res = await createRoute(req('POST', { property_id: await createVerifiedProperty(kit), case_kind: 'lease' }));
  expect(res.status).toBe(201);
  const id = (await json(res)).data.id as string;
  const saved = await PUT(req('PUT', { fields: FIELDS, signature_fields: BOXES, signing_method: method }), ctx(id));
  expect(saved.status, await saved.clone().text()).toBe(200);
  await deliverDraft(id);
  return id;
}
const read = async (id: string): Promise<Contract> => (await json(await getOne(req('GET'), ctx(id)))).data;
const sentText = async (index: number) => (await readPdfItems((provider.documents[index].document as SignableDocument).pdf)).map(pageText).join('');
const changeRent = (id: string, rent: number) => PUT(req('PUT', { fields: { rent } }), ctx(id));
const outboxRows = () =>
  withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => (await tx.query<{ status: string; last_error: string | null; provider_task_ref: string | null }>('SELECT status, last_error, provider_task_ref FROM org.outbox WHERE action = $1 ORDER BY id', ['create_sign_task'])).rows);
const signTaskCount = () => withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.sign_tasks')).rows[0].n);
/** 送簽處理中的列當成中斷：過了 10 分鐘，資料庫不再擋草稿。 */
const interruptSending = () =>
  withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
    const { rows } = await tx.query(`UPDATE org.outbox SET updated_at = now() - interval '11 minutes' WHERE status = 'sending' RETURNING id`);
    expect(rows).toHaveLength(1);
  });
/**
 * 使用者改過內容之後再送一次。契約欄位改過時交付日已清空，而且不能填改動之前的日期（審閱期），
 * 當天只有紙本能送，所以先改成紙本。只改簽名框時交付日還在，照原本的方式送。
 */
async function sendAgain(id: string): Promise<Response> {
  if ((await read(id)).review_delivered_on === null) expect((await PUT(req('PUT', { signing_method: 'paper' }), ctx(id))).status).toBe(200);
  return send(req('POST'), ctx(id));
}

const SENDING = { status: 409, body: { error: '這份合約正在送簽，暫時不能修改或刪除，請稍後重新整理再試', code: 'contract_sending' } };
const CHANGED = { status: 409, body: { error: '契約內容剛被改過，這次沒有送出。請確認內容後重新送簽', code: 'content_changed' } };
const outcome = async (res: Response) => ({ status: res.status, body: await json(res) });

describe.each<Method>(['online', 'paper'])('建立簽署任務的期間改草稿（%s）', (method) => {
  it('送給服務商的 PDF 和合約送出後記下的內容相同', async () => {
    const id = await readyDraft(method);
    provider.duringCreate = async () => void (await changeRent(id, 88000));

    const res = await send(req('POST'), ctx(id));
    expect(res.status, await res.clone().text()).toBe(200);

    expect(provider.documents.map((d) => d.method)).toEqual([method]);
    const text = await sentText(0);
    const recorded = await read(id);
    expect(recorded.status).toBe('awaiting_tenant');
    // 簽署人看到的租金，和系統留存的契約的租金
    const printedRent = ['21,000', '88,000'].filter((amount) => text.includes(amount));
    expect({ printedRent }).toEqual({ printedRent: [(recorded.fields as { rent: number }).rent.toLocaleString('en-US')] });
  });

  it('改的人看到「正在送簽」，草稿不變，送簽照常成立', async () => {
    const id = await readyDraft(method);
    const before = await read(id);
    const attempts: Record<string, unknown> = {};
    provider.duringCreate = async () => {
      attempts.rent = await outcome(await changeRent(id, 88000));
      attempts.boxes = await outcome(await PUT(req('PUT', { signature_fields: [{ ...BOXES[0], x: 0.3 }, BOXES[1]] }), ctx(id)));
      attempts.method = await outcome(await PUT(req('PUT', { signing_method: method === 'online' ? 'paper' : 'online' }), ctx(id)));
      attempts.account = await outcome(await PUT(req('PUT', { fields: { paymentTerms: { transferAccount: '123-456-7890' } } }), ctx(id)));
      attempts.delivery = await outcome(await recordDelivery(req('POST', { delivered_on: '2026-01-05' }), ctx(id)));
      attempts.remove = await outcome(await removeContract(req('DELETE'), ctx(id)));
    };
    expect((await send(req('POST'), ctx(id))).status).toBe(200);
    expect(attempts).toEqual({ rent: SENDING, boxes: SENDING, method: SENDING, account: SENDING, delivery: SENDING, remove: SENDING });
    const after = await read(id);
    expect(after).toMatchObject({ status: 'awaiting_tenant', fields: before.fields, signature_fields: before.signature_fields, signing_method: method });
    expect(provider.voided).toEqual([]);
  });

  it('值相同的存檔不算改內容，不擋', async () => {
    const id = await readyDraft(method);
    let saved: Response | undefined;
    provider.duringCreate = async () => void (saved = await changeRent(id, FIELDS.rent));
    expect((await send(req('POST'), ctx(id))).status).toBe(200);
    expect(saved?.status).toBe(200);
  });

  it('資料庫不再擋的時候改了內容：這次送簽不成立，任務撤回，之後能再送一次', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const id = await readyDraft(method);
    provider.duringCreate = async () => {
      await interruptSending();
      expect((await changeRent(id, 88000)).status).toBe(200);
    };
    expect(await outcome(await send(req('POST'), ctx(id)))).toEqual(CHANGED);
    expect(await read(id)).toMatchObject({ status: 'draft', fields: { rent: 88000 } });
    expect(await signTaskCount()).toBe(0);
    expect(provider.voided).toEqual(provider.created);
    expect(await outboxRows()).toEqual([{ status: 'failed', provider_task_ref: provider.created[0], last_error: expect.stringContaining('服務商任務已撤回') }]);

    provider.duringCreate = null;
    expect((await sendAgain(id)).status).toBe(200);
    expect(await sentText(1)).toContain('88,000');
    expect(await read(id)).toMatchObject({ status: 'awaiting_tenant', fields: { rent: 88000 } });
  });

  it('撤回失敗：留下任務編號與原因，進人工處理清單，仍然能再送一次', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const id = await readyDraft(method);
    provider.voidError = new Error('服務商沒有回應');
    provider.duringCreate = async () => {
      await interruptSending();
      await changeRent(id, 88000);
    };
    expect(await outcome(await send(req('POST'), ctx(id)))).toEqual(CHANGED);
    expect(await outboxRows()).toEqual([{ status: 'dead', provider_task_ref: provider.created[0], last_error: expect.stringContaining('服務商沒有回應') }]);

    provider.duringCreate = null;
    expect((await sendAgain(id)).status).toBe(200);
  });
});

describe.each<Method>(['online', 'paper'])('產生 PDF 之後、建立簽署任務之前改草稿（%s）', (method) => {
  const PAYMENT = { paymentTerms: { transferAccount: '123-456-7890' } };
  it.each<[string, Record<string, unknown>]>([
    ['契約欄位', { fields: { rent: 88000 } }],
    ['簽名框', { signature_fields: [{ ...BOXES[0], x: 0.3 }, BOXES[1]] }],
    ['收款帳號', { fields: PAYMENT }],
  ])('改了%s：不建立任務，請使用者重新送簽，之後能再送一次', async (_, change) => {
    const id = await readyDraft(method);
    renderer.afterRender = async () => {
      const saved = await PUT(req('PUT', change), ctx(id));
      expect(saved.status, await saved.clone().text()).toBe(200);
    };
    expect(await outcome(await send(req('POST'), ctx(id)))).toEqual(CHANGED);
    expect(provider.created).toEqual([]);
    expect(await outboxRows()).toEqual([]);
    expect((await read(id)).status).toBe('draft');

    expect((await sendAgain(id)).status).toBe(200);
  });

  it('草稿被刪除：不建立任務', async () => {
    const id = await readyDraft(method);
    renderer.afterRender = async () => void (await removeContract(req('DELETE'), ctx(id)));
    expect((await send(req('POST'), ctx(id))).status).toBe(404);
    expect(provider.created).toEqual([]);
  });
});
