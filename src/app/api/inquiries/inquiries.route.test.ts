import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getInquiry, INQUIRY_NOTICE_VERSION } from '@/lib/inquiries';
import { createLogMailer } from '@/lib/mailer/log-mailer';
import { setMailer } from '@/lib/mailer';
import { runScanTimers } from '@/lib/jobs/scan-timers';
import { inquiryContactPurgeTimer } from '@/lib/jobs/timers/inquiry-contact-purge';
import { createTimerRegistry } from '@/lib/jobs/timers/registry';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as createForProperty } from '../properties/[id]/listing/route';
import { POST as publish } from '../listings/[id]/publish/route';
import { POST as unlist } from '../listings/[id]/unlist/route';
import { POST as submit } from '../rent/listings/[id]/inquiries/route';
import { GET as frontGet } from '../rent/listings/[id]/route';
import { GET as getContract, POST as createContract } from '../contracts/route';
import { GET as getContractOne } from '../contracts/[id]/route';
import { GET as list } from './route';
import { GET as getOne, PATCH } from './[id]/route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 讀到詢問之後、寫入之前有人改了狀態（#1521）：個別測試換掉 getInquiry，預設照常讀
vi.mock('@/lib/inquiries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/inquiries')>();
  return { ...actual, getInquiry: vi.fn(actual.getInquiry) };
});

// #761：前台送出詢問、刊登者收到。PGlite，app_rw，RLS 生效。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Record<string, any>>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (payload?: unknown) => new NextRequest('http://localhost/x', { method: 'POST', body: payload === undefined ? undefined : JSON.stringify(payload) });
const get = () => new NextRequest('http://localhost/x');

const form = {
  name: '小林',
  phone: '0912-345-678',
  email: 'Lin@Example.com',
  viewing_note: '平日晚上',
  message: '可以養貓嗎',
  consent: true,
  notice_version: INQUIRY_NOTICE_VERSION,
};

let lastPropertyId = '';
async function publishedListing(): Promise<string> {
  const propertyId = await createVerifiedProperty(kit);
  lastPropertyId = propertyId;
  const res = await createForProperty(post({ title: '大安區套房', rent: 18000, deposit: 36000, marked_lat: 25.0337, marked_lng: 121.5434 }), ctx(propertyId));
  const id = (await json(res)).data.id;
  await publish(post(), ctx(id));
  return id;
}

const notifications = () =>
  withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => (await tx.query<{ kind: string; link_path: string }>("SELECT kind, link_path FROM org.notifications WHERE kind = 'listing.inquiry'")).rows);

describe('前台送出詢問', () => {
  it('送出後刊登者的「詢問」看得到，並收到站內通知', async () => {
    const listingId = await publishedListing();
    const res = await submit(post(form), ctx(listingId));
    expect(res.status).toBe(201);

    const rows = (await json(await list())).data;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ listing_id: listingId, listing_title: '大安區套房', name: '小林', email: 'lin@example.com', status: 'new' });
    const notes = await notifications();
    expect(notes).toEqual([{ kind: 'listing.inquiry', link_path: `/inquiries/${rows[0].id}` }]);
  });

  it('同一個 Email 24 小時內重送，回應相同，只留一筆、只通知一次', async () => {
    const listingId = await publishedListing();
    const first = await submit(post(form), ctx(listingId));
    const again = await submit(post({ ...form, email: 'lin@example.com' }), ctx(listingId));
    expect(await again.text()).toBe(await first.text());
    expect((await json(await list())).data).toHaveLength(1);
    expect(await notifications()).toHaveLength(1);
  });

  it('前一筆已被刊登者標成已結束時，24 小時內重送會新增一筆並通知', async () => {
    const listingId = await publishedListing();
    await submit(post(form), ctx(listingId));
    const firstId = (await json(await list())).data[0].id;
    const closed = await PATCH(new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ status: 'closed' }) }), ctx(firstId));
    expect(closed.status).toBe(200);

    expect((await submit(post(form), ctx(listingId))).status).toBe(201);
    const rows = (await json(await list())).data as { id: string; status: string }[];
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.status).sort()).toEqual(['closed', 'new']);
    expect(await notifications()).toHaveLength(2);
  });

  it('下架、不存在、格式錯誤的租屋，回應逐位元相同', async () => {
    const listingId = await publishedListing();
    await unlist(post(), ctx(listingId));
    const gone = await submit(post(form), ctx(listingId));
    const missing = await submit(post(form), ctx(newUlid()));
    const bad = await submit(post(form), ctx('bad'));
    expect(gone.status).toBe(404);
    const missingText = await missing.text();
    expect(await gone.text()).toBe(missingText);
    expect(await bad.text()).toBe(missingText);
  });

  it('沒同意告知、Email 或手機不對，回 400', async () => {
    const listingId = await publishedListing();
    expect((await submit(post({ ...form, consent: false }), ctx(listingId))).status).toBe(400);
    expect((await submit(post({ ...form, notice_version: 'old' }), ctx(listingId))).status).toBe(400);
    expect((await submit(post({ ...form, email: 'x' }), ctx(listingId))).status).toBe(400);
    expect((await submit(post({ ...form, phone: '12' }), ctx(listingId))).status).toBe(400);
  });
});

const receiptsTo = (email: string) =>
  withTx({ kind: 'org', orgId: kit.orgA }, async (tx) =>
    (
      await tx.query<{ subject: string; body_text: string; sent_at: Date | null }>(
        `SELECT subject, body_text, sent_at FROM org.notification_emails WHERE kind = 'inquiry.received' AND to_email = $1`,
        [email],
      )
    ).rows,
  );

describe('承租人的確認信（#867）', () => {
  afterEach(() => setMailer(undefined));

  it('新詢問寄一封給承租人，寫明哪一間租屋，不含送出者填的文字', async () => {
    const mailer = createLogMailer();
    setMailer(mailer);
    const listingId = await publishedListing();
    expect((await submit(post(form), ctx(listingId))).status).toBe(201);

    const mails = mailer.recent().filter((m) => m.to === 'lin@example.com');
    expect(mails).toHaveLength(1);
    const text = `${mails[0].subject}\n${mails[0].text}`;
    expect(text).toContain('大安區套房');
    expect(text).toContain('平台不帶看，也不收定金');
    expect(text).toContain('請忽略這封信');
    for (const typed of ['小林', '0912', '平日晚上', '養貓']) expect(text).not.toContain(typed);
  });

  it('24 小時內重送，不寄第二封', async () => {
    const listingId = await publishedListing();
    await submit(post(form), ctx(listingId));
    await submit(post(form), ctx(listingId));
    expect(await receiptsTo('lin@example.com')).toHaveLength(1);
  });

  it('寄信失敗時，詢問仍送出成功，刊登者仍收到通知', async () => {
    setMailer({ ...createLogMailer(), send: () => Promise.reject(new Error('寄信服務中斷')) });
    const listingId = await publishedListing();
    expect((await submit(post(form), ctx(listingId))).status).toBe(201);
    expect((await json(await list())).data).toHaveLength(1);
    expect(await notifications()).toHaveLength(1);
    expect((await receiptsTo('lin@example.com'))[0].sent_at).toBeNull();
  });
});

describe('刊登者處理詢問', () => {
  it('標記已聯絡；別的組織讀不到也改不了', async () => {
    const listingId = await publishedListing();
    await submit(post(form), ctx(listingId));
    const id = (await json(await list())).data[0].id;
    const res = await PATCH(new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ status: 'contacted' }) }), ctx(id));
    expect((await json(res)).data.status).toBe('contacted');
    expect((await json(await getOne(get(), ctx(id)))).data.status).toBe('contacted');

    actAs(kit.orgB);
    expect((await json(await list())).data).toEqual([]);
    expect((await getOne(get(), ctx(id))).status).toBe(404);
    expect((await PATCH(new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ status: 'closed' }) }), ctx(id))).status).toBe(404);
  });

  // #1521 第 1 項：不經畫面直接呼叫 API，伺服器自己擋。
  const patch = (id: string, status: string) => PATCH(new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ status }) }), ctx(id));
  const statusOf = async (id: string) => (await json(await getOne(get(), ctx(id)))).data.status;
  async function freshInquiry(): Promise<string> {
    const listingId = await publishedListing();
    await submit(post(form), ctx(listingId));
    return (await json(await list())).data[0].id;
  }

  it('已聯絡的詢問不能再標已聯絡，可以結束', async () => {
    const id = await freshInquiry();
    expect((await patch(id, 'contacted')).status).toBe(200);
    const again = await patch(id, 'contacted');
    expect(again.status).toBe(409);
    expect((await json(again)).code).toBe('inquiry_not_new');
    expect((await patch(id, 'closed')).status).toBe(200);
    expect(await statusOf(id)).toBe('closed');
  });

  it('已結束的詢問不能再改狀態', async () => {
    const id = await freshInquiry();
    expect((await patch(id, 'closed')).status).toBe(200);
    for (const status of ['contacted', 'closed']) {
      const res = await patch(id, status);
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe('inquiry_closed');
    }
    expect(await statusOf(id)).toBe('closed');
  });

  it('讀到詢問之後、寫入之前剛好有人把它結束：回 409 inquiry_status_changed，不會被改成已聯絡', async () => {
    const id = await freshInquiry();
    const actual = await vi.importActual<typeof import('@/lib/inquiries')>('@/lib/inquiries');
    vi.mocked(getInquiry).mockImplementationOnce(async (tx, inquiryId) => {
      const read = await actual.getInquiry(tx, inquiryId);
      // 檢查用的是讀到的「新」，寫入時資料庫已是「已結束」
      await tx.query(`UPDATE org.listing_inquiries SET status = 'closed' WHERE id = $1`, [inquiryId]);
      return read;
    });
    const res = await patch(id, 'contacted');
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'inquiry_status_changed' });
    // 「別人把它結束」是在這個請求自己的交易裡模擬的（PGlite 只有一條連線）。請求回 409，交易整個回滾（#1720），
    // 模擬的那一筆跟著收回，所以這裡只確認這個請求沒有把它改成已聯絡。真的並行時，別人的結束在自己的交易提交，不受影響
    expect(await statusOf(id)).toBe('new');
  });

  it('聯絡資料已刪除的詢問不能改狀態', async () => {
    const id = await freshInquiry();
    await kit.asSeed(() => withTx({ kind: 'org', orgId: kit.orgA }, (tx) =>
      tx.query(
        `UPDATE org.listing_inquiries SET contact_purged_at = now(), name = NULL, phone = NULL, email = NULL, message = NULL, viewing_note = NULL WHERE id = $1`,
        [id],
      ),
    ));
    for (const status of ['contacted', 'closed']) {
      const res = await patch(id, status);
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe('inquiry_contact_purged');
    }
    expect(await statusOf(id)).toBe('new');
  });
});

describe('從詢問擬約（#762）', () => {
  const draft = (payload: Record<string, unknown>) =>
    createContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(payload) }));

  it('帶入承租人姓名與 Email，詢問變成已擬約；送簽後刊登自動下架', async () => {
    const listingId = await publishedListing();
    await submit(post(form), ctx(listingId));
    const inquiryId = (await json(await list())).data[0].id;

    const res = await draft({ property_id: lastPropertyId, case_kind: 'lease', inquiry_id: inquiryId });
    expect(res.status).toBe(201);
    const contractId = (await json(res)).data.id;
    const contract = (await json(await getContractOne(get(), ctx(contractId)))).data;
    expect(contract.fields).toMatchObject({ tenantName: '小林', tenantEmail: 'lin@example.com', partyB: { phone: '0912-345-678' } });
    expect((await json(await getOne(get(), ctx(inquiryId)))).data).toMatchObject({ status: 'drafted', contract_id: contractId });
    const source = await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) =>
      (await tx.query<{ source_inquiry_id: string | null }>('SELECT k.source_inquiry_id FROM org.cases k JOIN org.contracts c ON c.case_id = k.id WHERE c.id = $1', [contractId])).rows[0],
    );
    expect(source.source_inquiry_id).toBe(inquiryId);

    // 同一筆詢問不能再擬約一次
    expect((await draft({ property_id: lastPropertyId, case_kind: 'lease', inquiry_id: inquiryId })).status).toBe(409);

    // 送簽：草稿進到簽署中，刊登自動下架，前台讀不到
    expect((await frontGet(get(), ctx(listingId))).status).toBe(200);
    await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query(`UPDATE org.cases SET state = 'signing' WHERE id = (SELECT case_id FROM org.contracts WHERE id = $1)`, [contractId]));
    expect((await frontGet(get(), ctx(listingId))).status).toBe(404);
    const listing = await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) =>
      (await tx.query<{ status: string; unlisted_reason: string }>('SELECT status, unlisted_reason FROM org.listings WHERE id = $1', [listingId])).rows[0],
    );
    expect(listing).toEqual({ status: 'unlisted', unlisted_reason: 'case_signing' });
  });

  it('詢問不屬於這個物件、別的組織的詢問、格式錯誤，回 409 且不建案件', async () => {
    const listingId = await publishedListing();
    await submit(post(form), ctx(listingId));
    const inquiryId = (await json(await list())).data[0].id;
    const otherProperty = await createVerifiedProperty(kit);
    const before = (await json(await getContract())).data.length;
    expect((await draft({ property_id: otherProperty, case_kind: 'lease', inquiry_id: inquiryId })).status).toBe(409);
    expect((await draft({ property_id: lastPropertyId, case_kind: 'lease', inquiry_id: 'bad' })).status).toBe(409);
    expect((await json(await getContract())).data.length).toBe(before);
  });
});

describe('未擬約詢問的聯絡資料刪除（#765）', () => {
  const scan = () => {
    const r = createTimerRegistry();
    r.register(inquiryContactPurgeTimer);
    return runScanTimers(r, { today: '2027-06-01', limit: 100 });
  };
  const ageUnlisted = (listingId: string, days: number) =>
    // 下架時間有資料庫的時間規則（#856）：把它改到過去要用種子的身分
    kit.asSeed(() => withTx({ kind: 'org', orgId: kit.orgA }, (tx) =>
      tx.query(`UPDATE org.listings SET unlisted_at = now() - make_interval(days => $2) WHERE id = $1`, [listingId, days]),
    ));

  it('下架滿 90 天才刪；已擬約的不刪；刪除後保留狀態與時間', async () => {
    const listingId = await publishedListing();
    await submit(post(form), ctx(listingId));
    await submit(post({ ...form, email: 'other@example.com' }), ctx(listingId));
    const rows: { id: string; email: string }[] = (await json(await list())).data;
    const a = rows.find((r) => r.email === 'lin@example.com')!.id;
    const b = rows.find((r) => r.email === 'other@example.com')!.id;
    const drafted = await createContract(
      new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: lastPropertyId, case_kind: 'lease', inquiry_id: b }) }),
    );
    expect(drafted.status).toBe(201);
    await unlist(post(), ctx(listingId));

    await ageUnlisted(listingId, 89);
    await scan();
    expect((await json(await getOne(get(), ctx(a)))).data.name).toBe('小林');

    await ageUnlisted(listingId, 91);
    await scan();
    const purged = (await json(await getOne(get(), ctx(a)))).data;
    expect(purged).toMatchObject({ name: null, phone: null, email: null, message: null, viewing_note: null, status: 'new' });
    expect(purged.contact_purged_at).not.toBeNull();
    expect((await json(await getOne(get(), ctx(b)))).data.email).toBe('other@example.com');
    expect(await receiptsTo('lin@example.com')).toEqual([]);
    expect(await receiptsTo('other@example.com')).toHaveLength(1);
  });

  it('同一個 Email 還有別間租屋的詢問時，確認信留到最後一筆刪除才刪', async () => {
    const first = await publishedListing();
    const second = await publishedListing();
    await submit(post(form), ctx(first));
    await submit(post(form), ctx(second));

    await unlist(post(), ctx(first));
    await ageUnlisted(first, 91);
    await scan();
    expect((await receiptsTo('lin@example.com')).length).toBeGreaterThan(0);

    await unlist(post(), ctx(second));
    await ageUnlisted(second, 91);
    await scan();
    expect(await receiptsTo('lin@example.com')).toEqual([]);
  });
});
