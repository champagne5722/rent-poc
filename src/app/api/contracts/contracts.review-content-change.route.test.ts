import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createContract, getContract, saveDraft, setDraftSigningMethod, setReviewDelivery } from '@/lib/contracts';
import { DATA_DIR } from '@/lib/db';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { setSeedClock } from '@/lib/pg/seed-clock';
import type { OrgTx } from '@/lib/pg/with-tx';
import { REVIEW_DELIVERY_BEFORE_CHANGE_CODE, reviewDeliveryBeforeChangeMessage, taipeiDateOf } from '@/lib/review-period';
import type { ContractType } from '@/lib/labels';
import type { ContractFields } from '@/lib/types';
import { POST as deliver } from './[id]/review-delivery/route';

// 交付日不得早於「交付之後的內容最後改動日」（#1312，消費者保護法第 11 條之 1：審閱的是全部條款內容）。
// 資料庫的觸發器 contracts_review_delivery_guard 與 POST /api/contracts/[id]/review-delivery 用同一條規則（【主控】留言的三條）：
// 1. 還沒記錄過交付日的草稿：填寫與修改內容都沒有下限，只是交付日不得晚於今天。
// 2. 記錄過交付日之後內容又改動：交付日清空，重新記錄不得早於最後一次改動的台北日期；之後每改一次，下限往後移。
// 3. 只改簽署方式、簽名框：不清空，也不設下限。
// 五種業務裡有審閱期的合約（租賃、轉租、委託管理、委託租賃的草稿，加上選填的包租）都在這裡測。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-content-change-')),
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
afterEach(() => {
  vi.useRealTimers();
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const deliverOn = (id: string, deliveredOn: string) =>
  deliver(new NextRequest('http://localhost/api/contracts/x/review-delivery', { method: 'POST', body: JSON.stringify({ delivered_on: deliveredOn }) }), ctx(id));
const asA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);

const today = () => taipeiDateOf(new Date());
const addDays = (date: string, n: number) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

const rowOf = (id: string) =>
  asA(
    async (tx) =>
      (
        await tx.query<{ on: string | null; changed: string | null }>(
          `SELECT to_char(review_delivered_on, 'YYYY-MM-DD') AS "on", to_char(changed_after_delivery_on, 'YYYY-MM-DD') AS changed FROM org.contracts WHERE id = $1`,
          [id],
        )
      ).rows[0],
  );

const TYPES: ContractType[] = ['lease', 'sublease', 'management', 'letting_mandate', 'master_lease'];
/** 包租的交付日是選填，不擋送簽；其餘四種受審閱期閘門管。規則對五種一樣。 */
const GATED: Record<string, boolean> = { lease: true, sublease: true, management: true, letting_mandate: true, master_lease: false };

/** 沒有案件、沒有物件的草稿。欄位只放一個，規則和欄位內容無關（觸發器只看 fields 的值有沒有變）。新建的草稿沒有被改動過。 */
async function newDraft(type: ContractType): Promise<string> {
  const fields = { landlordName: '林房東' } as unknown as ContractFields;
  return asA((tx) => createContract(tx, { property_id: null, contract_type: type, fields }));
}

/** 改動契約內容（改一個欄位），和草稿續編頁存檔的效果相同：fields 的值有變。 */
async function editContent(id: string, note: string): Promise<void> {
  await asA(async (tx) => {
    const contract = (await getContract(tx, id, 'update'))!;
    await saveDraft(tx, id, { fields: { ...contract.fields, extra: note } as ContractFields, signature_fields: contract.signature_fields });
  });
}

/** 種子的身分把資料庫的時鐘撥到 at，再改一次內容。台北日期由資料庫算。 */
async function editContentAt(id: string, at: Date, note: string): Promise<void> {
  await kit.asSeed(() =>
    withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      await setSeedClock(tx, at);
      await tx.query(`UPDATE org.contracts SET fields = fields || jsonb_build_object('extra', $2::text) WHERE id = $1`, [id, note]);
    }),
  );
}

describe.each(TYPES)('%s：交付日不得早於交付之後的內容最後改動日', (type) => {
  it('還沒記錄過：先填內容、再填平台外更早的交付日都可以（沒有下限），不得晚於今天', async () => {
    const id = await newDraft(type);
    await editContent(id, '第一次填內容');
    await editContent(id, '第二次');
    expect((await rowOf(id)).changed).toBeNull();
    expect((await deliverOn(id, '2026-01-01')).status).toBe(200);
    expect(await rowOf(id)).toEqual({ on: '2026-01-01', changed: null });
    const future = await deliverOn(id, addDays(today(), 1));
    expect(future.status).toBe(400);
    expect((await rowOf(id)).on).toBe('2026-01-01');
  });

  it('記錄過之後內容改動：交付日清空，填回舊日期被擋下並說明原因與最早能填的日期；填改動日當天通過', async () => {
    const id = await newDraft(type);
    await deliverOn(id, '2026-01-01');
    await editContent(id, '改過');
    expect(await rowOf(id)).toEqual({ on: null, changed: today() });

    const early = await deliverOn(id, '2026-01-01');
    expect(early.status).toBe(400);
    const body = await json(early);
    expect(body.code).toBe(REVIEW_DELIVERY_BEFORE_CHANGE_CODE);
    expect(body.error).toBe(reviewDeliveryBeforeChangeMessage(today()));
    expect(body.error).toContain(`最早能填 ${today()}`);
    expect((await deliverOn(id, addDays(today(), -1))).status).toBe(400);
    expect((await rowOf(id)).on).toBeNull();

    expect((await deliverOn(id, today())).status).toBe(200);
    expect(await rowOf(id)).toEqual({ on: today(), changed: today() });
  });

  it('清空之後、還沒重新記錄時再改內容：下限照樣往後移', async () => {
    const id = await newDraft(type);
    await deliverOn(id, '2026-01-01');
    await editContentAt(id, new Date('2026-12-20T12:00:00+08:00'), 'a');
    expect(await rowOf(id)).toEqual({ on: null, changed: '2026-12-20' });
    await editContent(id, 'b');
    expect(await rowOf(id)).toEqual({ on: null, changed: today() });
    expect((await deliverOn(id, '2026-12-20')).status).toBe(400);
  });

  it('資料庫自己也擋：不經 API 直接寫，早於下限是 23514；下限當天可以', async () => {
    const id = await newDraft(type);
    await deliverOn(id, '2026-01-01');
    await editContent(id, '改過');
    await expect(asA((tx) => setReviewDelivery(tx, id, '2026-01-01'))).rejects.toMatchObject({ code: '23514' });
    await expect(asA((tx) => setReviewDelivery(tx, id, addDays(today(), -1)))).rejects.toMatchObject({ code: '23514' });
    expect((await rowOf(id)).on).toBeNull();
    expect(await asA((tx) => setReviewDelivery(tx, id, today()))).toBe(true);
    expect((await rowOf(id)).on).toBe(today());
  });

  it('不改內容就把交付日清成空值：被擋下，不能當作繞過下限的方法', async () => {
    const id = await newDraft(type);
    await deliverOn(id, '2026-01-01');
    await expect(asA((tx) => tx.query(`UPDATE org.contracts SET review_delivered_on = NULL WHERE id = $1`, [id]))).rejects.toMatchObject({ code: '42501' });
    await expect(asA((tx) => setReviewDelivery(tx, id, null))).rejects.toMatchObject({ code: '42501' });
    expect(await rowOf(id)).toEqual({ on: '2026-01-01', changed: null });
    // 沒有記錄過的草稿，清空是空操作，不受影響
    const fresh = await newDraft(type);
    expect(await asA((tx) => setReviewDelivery(tx, fresh, null))).toBe(true);
  });

  it('只改簽署方式與簽名框：不算內容改動，不清交付日，也不設下限', async () => {
    const id = await newDraft(type);
    await deliverOn(id, '2026-01-01');
    await asA(async (tx) => {
      const contract = (await getContract(tx, id, 'update'))!;
      await setDraftSigningMethod(tx, id, 'paper');
      await saveDraft(tx, id, { fields: contract.fields, signature_fields: [{ id: 'f1', signer: 'party_a', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.1 }] });
    });
    expect(await rowOf(id)).toEqual({ on: '2026-01-01', changed: null });
  });

  it('內容沒變的存檔（值相同）不算改動', async () => {
    const id = await newDraft(type);
    await deliverOn(id, '2026-01-01');
    await editContent(id, '改過');
    const before = await rowOf(id);
    await editContent(id, '改過');
    expect(await rowOf(id)).toEqual(before);
  });
});

describe('包租：交付日選填，填了也不得早於內容最後改動日', () => {
  it('不填也能存檔與改內容；填了之後內容再改動，一樣要重新填，不能早於改動日', async () => {
    expect(GATED.master_lease).toBe(false);
    const id = await newDraft('master_lease');
    await editContent(id, '第一次');
    expect((await rowOf(id)).on).toBeNull();
    expect((await deliverOn(id, '2026-01-01')).status).toBe(200);
    await editContent(id, '第二次');
    expect(await rowOf(id)).toEqual({ on: null, changed: today() });
    expect((await deliverOn(id, addDays(today(), -3))).status).toBe(400);
  });
});

describe('改動日由資料庫寫，使用者傳的值一律丟掉', () => {
  it('直接 UPDATE 帶了 changed_after_delivery_on：沒改內容時被忽略，改內容時以資料庫算的台北日期為準', async () => {
    const id = await newDraft('lease');
    await deliverOn(id, '2026-01-01');
    await asA((tx) => tx.query(`UPDATE org.contracts SET changed_after_delivery_on = '2000-01-01' WHERE id = $1`, [id]));
    expect((await rowOf(id)).changed).toBeNull();
    await asA((tx) => tx.query(`UPDATE org.contracts SET changed_after_delivery_on = '2000-01-01', fields = fields || '{"extra":"x"}'::jsonb WHERE id = $1`, [id]));
    expect((await rowOf(id)).changed).toBe(today());
  });

  it('新增的列沒有改動日：就算 INSERT 帶了值也被清掉', async () => {
    const id = await asA(async (tx) => {
      const made = await createContract(tx, { property_id: null, contract_type: 'lease', fields: { landlordName: '林房東' } as unknown as ContractFields });
      await tx.query(`UPDATE org.contracts SET fields = fields WHERE id = $1`, [made]);
      return made;
    });
    expect((await rowOf(id)).changed).toBeNull();
    const direct = '00000000000000000000000099';
    await asA((tx) =>
      tx.query(`INSERT INTO org.contracts (id, org_id, changed_after_delivery_on) VALUES ($1, current_setting('app.org_id', true), '2026-01-01')`, [direct]),
    );
    expect((await rowOf(direct)).changed).toBeNull();
  });

  it('離開草稿之後，內容不會再改（送簽後欄位凍結），改動日也不動', async () => {
    const id = await newDraft('lease');
    await deliverOn(id, '2026-01-01');
    await editContent(id, '改過');
    const before = await rowOf(id);
    await asA((tx) => tx.query(`UPDATE org.contracts SET status = 'voided' WHERE id = $1`, [id]));
    expect(await rowOf(id)).toEqual(before);
  });
});

describe('日期一律以台北時間判斷，資料庫與伺服器用同一條規則', () => {
  it('台北 0 點之後、UTC 還在前一天：改動日是台北的那一天', async () => {
    const id = await newDraft('lease');
    await deliverOn(id, '2026-01-01');
    // 2026-12-22 16:30 UTC 是台北 2026-12-23 00:30
    await editContentAt(id, new Date('2026-12-22T16:30:00Z'), 'a');
    expect((await rowOf(id)).changed).toBe('2026-12-23');
    // 台北 12-23 的 00:30 之前的一刻（UTC 15:59）是台北 12-22 23:59
    await editContentAt(id, new Date('2026-12-22T15:59:00Z'), 'b');
    expect((await rowOf(id)).changed).toBe('2026-12-22');
  });

  it('資料庫的日期與伺服器的 taipeiDateOf 同一天', async () => {
    const id = await newDraft('lease');
    await deliverOn(id, '2026-01-01');
    for (const at of ['2026-12-22T15:59:59Z', '2026-12-22T16:00:00Z', '2026-12-23T03:00:00Z']) {
      await editContentAt(id, new Date(at), at);
      expect((await rowOf(id)).changed, at).toBe(taipeiDateOf(new Date(at)));
    }
  });

  it('改動日在台北的昨天：昨天的日期可以，前天不行（早於改動日）', async () => {
    const id = await newDraft('lease');
    await deliverOn(id, '2026-01-01');
    const now = new Date();
    const yesterdayNoon = new Date(`${addDays(taipeiDateOf(now), -1)}T12:00:00+08:00`);
    await editContentAt(id, yesterdayNoon, 'y');
    const changed = (await rowOf(id)).changed!;
    expect(changed).toBe(addDays(taipeiDateOf(now), -1));
    expect((await deliverOn(id, addDays(changed, -1))).status).toBe(400);
    expect((await deliverOn(id, changed)).status).toBe(200);
  });
});

describe('既有草稿沒有紀錄（這個欄位出現之前就存在的草稿）', () => {
  it('沒有紀錄不設下限：沒記錄過的舊草稿照舊能填平台外的舊日期，簽署方式與簽名框的存檔也不會補上下限', async () => {
    const id = await newDraft('lease');
    await asA((tx) => setDraftSigningMethod(tx, id, 'online'));
    expect((await rowOf(id)).changed).toBeNull();
    expect((await deliverOn(id, '2026-01-01')).status).toBe(200);
  });

  it('已有交付日、沒有紀錄的舊草稿：下一次內容改動才設下限', async () => {
    const id = await newDraft('lease');
    await deliverOn(id, '2026-01-01');
    expect((await rowOf(id)).changed).toBeNull();
    await editContent(id, '改過');
    expect(await rowOf(id)).toEqual({ on: null, changed: today() });
    expect((await deliverOn(id, '2026-01-01')).status).toBe(400);
  });
});
