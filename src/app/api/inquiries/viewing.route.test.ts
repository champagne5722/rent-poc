import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { INQUIRY_NOTICE_VERSION } from '@/lib/inquiries';
import { runScanTimers } from '@/lib/jobs/scan-timers';
import { inquiryContactPurgeTimer } from '@/lib/jobs/timers/inquiry-contact-purge';
import { createTimerRegistry } from '@/lib/jobs/timers/registry';
import { setMailer } from '@/lib/mailer';
import { createLogMailer } from '@/lib/mailer/log-mailer';
import { drainNotificationEmails } from '@/lib/notifications';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as createContract } from '../contracts/route';
import { POST as publish } from '../listings/[id]/publish/route';
import { POST as unlist } from '../listings/[id]/unlist/route';
import { POST as createForProperty } from '../properties/[id]/listing/route';
import { POST as submit } from '../rent/listings/[id]/inquiries/route';
import { GET as list } from './route';
import { GET as getOne, PATCH } from './[id]/route';
import { DELETE as cancelViewing, PUT as setViewing } from './[id]/viewing/route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 看屋時間（#869）：刊登者記下、改期、取消，平台寄信給承租人。PGlite，app_rw，RLS 生效。

let kit: RouteDb;
let mailer: ReturnType<typeof createLogMailer>;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
  mailer = createLogMailer();
  setMailer(mailer);
});
afterEach(() => setMailer(undefined));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Record<string, any>>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

// 2030-12-20 是星期五
const FRIDAY = { viewing_at: '2030-12-20T14:00:00+08:00', viewing_place: '捷運大安站 2 號出口' };
const SATURDAY = { ...FRIDAY, viewing_at: '2030-12-21T10:30:00+08:00' };

const form = {
  name: '小林',
  phone: '0912-345-678',
  email: 'lin@example.com',
  viewing_note: '平日晚上',
  message: '可以養貓嗎',
  consent: true,
  notice_version: INQUIRY_NOTICE_VERSION,
};

let propertyId = '';
let listingId = '';
async function newInquiry(): Promise<string> {
  propertyId = await createVerifiedProperty(kit);
  const created = await createForProperty(
    req('POST', { title: '大安區套房', rent: 18000, deposit: 36000, marked_lat: 25.0337, marked_lng: 121.5434 }),
    ctx(propertyId),
  );
  listingId = (await json(created)).data.id;
  await publish(req('POST'), ctx(listingId));
  await submit(req('POST', form), ctx(listingId));
  return (await json(await list())).data[0].id;
}

const read = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data;
const put = (id: string, body: unknown) => setViewing(req('PUT', body), ctx(id));
const cancel = (id: string) => cancelViewing(req('DELETE'), ctx(id));
/** 寄給承租人的看屋信，舊的在前。不含詢問已送達的確認信。 */
const viewingMails = () =>
  mailer
    .recent()
    .filter((m) => m.to === 'lin@example.com' && m.kind.startsWith('inquiry.viewing_'))
    .reverse();
const mailRows = () =>
  withTx({ kind: 'org', orgId: kit.orgA }, async (tx) =>
    (await tx.query<{ kind: string }>(`SELECT kind FROM org.notification_emails WHERE to_email = 'lin@example.com' ORDER BY id`)).rows.map((r) => r.kind),
  );

describe('記下看屋時間', () => {
  it('新詢問變成已聯絡，列表與詳情看得到時間與地點，承租人收到一封信', async () => {
    const id = await newInquiry();
    const res = await put(id, FRIDAY);
    expect(res.status).toBe(200);
    expect((await json(res)).data).toMatchObject({ change: 'set', mail: 'sent' });

    const expected = { status: 'contacted', viewing_at: '2030-12-20T06:00:00.000Z', viewing_place: '捷運大安站 2 號出口' };
    expect(await read(id)).toMatchObject(expected);
    expect((await json(await list())).data[0]).toMatchObject(expected);

    const mails = viewingMails();
    expect(mails).toHaveLength(1);
    expect(mails[0].kind).toBe('inquiry.viewing_set');
    expect(mails[0].subject).toContain('已約定');
    for (const text of ['大安區套房', '2030 年 12 月 20 日（星期五）14:00', '捷運大安站 2 號出口', '時間不對或要改期，請直接聯絡刊登者']) {
      expect(mails[0].text).toContain(text);
    }
    // 信裡不放承租人填的文字
    for (const typed of ['小林', '0912', '平日晚上', '養貓']) expect(mails[0].text).not.toContain(typed);
  });

  it('重複送出相同的時間與地點，不寫入也不寄信', async () => {
    const id = await newInquiry();
    await put(id, FRIDAY);
    const again = await put(id, { viewing_at: '2030-12-20T06:00:00Z', viewing_place: ' 捷運大安站 2 號出口 ' });
    expect((await json(again)).data).toMatchObject({ change: 'none', mail: 'none' });
    expect(viewingMails()).toHaveLength(1);
  });

  it('時間過去、格式不對、地點空白或超過 200 字，回 400，不寫入也不寄信', async () => {
    const id = await newInquiry();
    const bad = [
      { ...FRIDAY, viewing_at: '2020-01-01T10:00:00+08:00' },
      { ...FRIDAY, viewing_at: '2030-02-30T10:00:00+08:00' },
      { ...FRIDAY, viewing_at: '2030-12-20T14:00' },
      { ...FRIDAY, viewing_at: undefined },
      { ...FRIDAY, viewing_place: '   ' },
      { ...FRIDAY, viewing_place: '站'.repeat(201) },
      undefined,
    ];
    for (const body of bad) expect((await put(id, body)).status, JSON.stringify(body)).toBe(400);
    expect(await read(id)).toMatchObject({ status: 'new', viewing_at: null, viewing_place: null });
    expect(viewingMails()).toEqual([]);
  });

  it('寄信失敗時紀錄仍在，回應寫明信沒有寄出，之後也不會自動補寄舊的時間', async () => {
    const id = await newInquiry();
    setMailer({ ...createLogMailer(), send: () => Promise.reject(new Error('寄信服務中斷')) });
    const res = await put(id, FRIDAY);
    expect(res.status).toBe(200);
    expect((await json(res)).data).toMatchObject({ change: 'set', mail: 'not_sent' });
    expect(await read(id)).toMatchObject({ status: 'contacted', viewing_place: FRIDAY.viewing_place });

    setMailer(mailer);
    await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query(`UPDATE org.outbox SET next_attempt_at = now() - interval '1 day' WHERE status = 'pending'`));
    await drainNotificationEmails(kit.orgA, 50);
    expect(viewingMails()).toEqual([]);
  });
});

describe('改期與取消', () => {
  it('改期寄出新的時間，並寫明先前的信不再適用', async () => {
    const id = await newInquiry();
    await put(id, FRIDAY);
    const res = await put(id, SATURDAY);
    expect((await json(res)).data).toMatchObject({ change: 'changed', mail: 'sent' });
    expect(await read(id)).toMatchObject({ viewing_at: '2030-12-21T02:30:00.000Z' });

    const mail = viewingMails()[1];
    expect(mail.kind).toBe('inquiry.viewing_changed');
    expect(mail.subject).toContain('已改期');
    expect(mail.text).toContain('2030 年 12 月 21 日（星期六）10:30');
    expect(mail.text).toContain('先前信裡的時間與地點不再適用');
    expect(mail.text).not.toContain('12 月 20 日');
  });

  it('舊的信還沒寄出就改期時，排程只補寄新的，不寄已經改掉的時間', async () => {
    const id = await newInquiry();
    await put(id, FRIDAY);
    // 模擬提交後、寄信前程序中斷：舊信留在待寄
    await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query(`UPDATE org.outbox SET status = 'pending', completed_at = NULL, next_attempt_at = now() - interval '1 day' WHERE action = 'send_email'`));
    await put(id, SATURDAY);
    await drainNotificationEmails(kit.orgA, 50);
    expect(viewingMails().map((m) => m.kind)).toEqual(['inquiry.viewing_set', 'inquiry.viewing_changed']);
  });

  it('只改地點也寄信', async () => {
    const id = await newInquiry();
    await put(id, FRIDAY);
    await put(id, { ...FRIDAY, viewing_place: '大安森林公園站 5 號出口' });
    expect(viewingMails()[1].text).toContain('大安森林公園站 5 號出口');
  });

  it('取消清掉時間與地點，寄信請承租人不必前往，狀態不變；再取消一次不寄信', async () => {
    const id = await newInquiry();
    await put(id, FRIDAY);
    const res = await cancel(id);
    expect((await json(res)).data).toMatchObject({ change: 'cancelled', mail: 'sent' });
    expect(await read(id)).toMatchObject({ status: 'contacted', viewing_at: null, viewing_place: null });

    const mail = viewingMails()[1];
    expect(mail.kind).toBe('inquiry.viewing_cancelled');
    expect(mail.subject).toContain('已取消');
    expect(mail.text).toContain('2030 年 12 月 20 日（星期五）14:00');
    expect(mail.text).toContain('不必前往');

    expect((await json(await cancel(id))).data).toMatchObject({ change: 'none', mail: 'none' });
    expect(viewingMails()).toHaveLength(2);
  });

  it('看屋時間已過時不能取消，不寄信', async () => {
    const id = await newInquiry();
    await put(id, FRIDAY);
    await withTx({ kind: 'org', orgId: kit.orgA }, (tx) =>
      tx.query(`UPDATE org.listing_inquiries SET viewing_at = now() - interval '1 hour' WHERE id = $1`, [id]),
    );
    const res = await cancel(id);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('viewing_passed');
    expect(viewingMails()).toHaveLength(1);
  });
});

describe('不能改看屋時間的詢問', () => {
  it('已結束：記下、改期與取消都回 409', async () => {
    const id = await newInquiry();
    await put(id, FRIDAY);
    await PATCH(req('PATCH', { status: 'closed' }), ctx(id));
    for (const res of [await put(id, SATURDAY), await cancel(id)]) {
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe('viewing_locked');
    }
    expect(await read(id)).toMatchObject({ viewing_at: '2030-12-20T06:00:00.000Z' });
    expect(viewingMails()).toHaveLength(1);
  });

  it('已擬約：回 409', async () => {
    const id = await newInquiry();
    expect((await createContract(req('POST', { property_id: propertyId, case_kind: 'lease', inquiry_id: id }))).status).toBe(201);
    expect((await put(id, FRIDAY)).status).toBe(409);
    expect((await cancel(id)).status).toBe(409);
  });

  it('別的組織、不存在、格式錯誤的詢問，回應逐位元相同，資料不變', async () => {
    const id = await newInquiry();
    await put(id, FRIDAY);
    actAs(kit.orgB);
    const missing = await (await put(newUlid(), SATURDAY)).text();
    for (const target of [id, 'bad']) {
      for (const res of [await put(target, SATURDAY), await cancel(target)]) {
        expect(res.status).toBe(404);
        expect(await res.text()).toBe(missing);
      }
    }
    actAs(kit.orgA);
    expect(await read(id)).toMatchObject({ viewing_at: '2030-12-20T06:00:00.000Z' });
  });
});

describe('聯絡資料刪除', () => {
  it('看屋時間、地點與三種信的寄件紀錄一起刪除，之後不能再記', async () => {
    const id = await newInquiry();
    await put(id, FRIDAY);
    await put(id, SATURDAY);
    await cancel(id);
    await put(id, FRIDAY);
    expect([...new Set(await mailRows())].sort()).toEqual([
      'inquiry.received',
      'inquiry.viewing_cancelled',
      'inquiry.viewing_changed',
      'inquiry.viewing_set',
    ]);

    await unlist(req('POST'), ctx(listingId));
    // 下架時間有資料庫的時間規則（#856）：把它改到過去要用種子的身分
    await kit.asSeed(() => withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query(`UPDATE org.listings SET unlisted_at = now() - interval '91 days' WHERE id = $1`, [listingId])));
    const registry = createTimerRegistry();
    registry.register(inquiryContactPurgeTimer);
    await runScanTimers(registry, { today: '2027-06-01', limit: 100 });

    const purged = await read(id);
    expect(purged.contact_purged_at).not.toBeNull();
    expect(purged).toMatchObject({ viewing_at: null, viewing_place: null });
    expect(await mailRows()).toEqual([]);
    expect((await put(id, FRIDAY)).status).toBe(409);
    expect((await cancel(id)).status).toBe(409);
  });

  it('資料庫擋下「聯絡資料已刪除卻還留著看屋時間」', async () => {
    const id = await newInquiry();
    await put(id, FRIDAY);
    await expect(
      withTx({ kind: 'org', orgId: kit.orgA }, (tx) =>
        tx.query(
          `UPDATE org.listing_inquiries SET contact_purged_at = now(), name = NULL, phone = NULL, email = NULL, viewing_note = NULL, message = NULL WHERE id = $1`,
          [id],
        ),
      ),
    ).rejects.toThrow(/listing_inquiries_contact/);
  });
});
