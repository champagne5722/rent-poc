import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM_ORG_ID } from '@/lib/auth/config';
import { currentNotice, NOTICE_CATALOG, textSha256 } from '@/lib/consent';
import { completeLogin, requestLoginCode } from '@/lib/auth/login-flow';
import { proxyAccountEmail } from '@/lib/auth/reserved-email';
import { dispatchNotificationEmail, drainNotificationEmails } from '@/lib/notifications/dispatch';
import { getReviewHeader } from '@/lib/ownership/desk';
import { notify } from '@/lib/notifications/notify';
import { parseObjectKey } from '@/lib/file-store';
import { withTx } from '@/lib/pg/database';
import { generateProxyCode } from '@/lib/proxy-requests/code';
import { findProxyNoticeParagraphs, PROXY_NOTICE_VERSION, PROXY_STATEMENT_VERSION, proxyNoticeParagraphsFor } from '@/lib/proxy-requests/texts';
import {
  auditActionsOf,
  codeCtx,
  confirmBody,
  createProxy,
  idCtx,
  ownerSideCounts,
  requestRow,
  shape,
  uploadTranscript,
} from '@/lib/proxy-requests/test-kit';
import {
  actAsAccount,
  cookieOf,
  jsonRequest,
  json,
  ownerAccount,
  sampleDraft,
  setupPracticeKit,
  verifiedPractice,
  type Account,
  type PracticeKit,
} from '@/lib/mandate-requests/test-kit';
import { POST as postNormalCreate } from '../mandate-requests/route';
import { GET as getNormalLink } from '../mandate-requests/link/[code]/route';
import { POST as postNormalClaim } from '../mandate-requests/link/[code]/claim/route';
import { DELETE as deleteLink, POST as postReissue } from '../proxy-requests/[id]/link/route';
import { GET as getList } from '../proxy-requests/route';
import { GET as getView } from './[code]/route';
import { POST as postConfirm } from './[code]/confirm/route';
import { POST as postDecline } from './[code]/decline/route';

// 代辦申請的公開確認入口（MIL-258）：不需要登入。route handler 直接呼叫，配 PGlite 的 app_rw 連線。
// 業者端的建立、連結與階段在 src/app/api/proxy-requests 的測試。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let pk: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => pk.store,
}));

beforeAll(async () => {
  pk = await setupPracticeKit();
}, 60_000);
afterAll(() => pk.close());

let practice: Account;
beforeEach(async () => {
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-a@example.com');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const UA = 'proxy-route-test';
const CONFIRM_BODY = confirmBody();
const get = (code: string) => getView(new Request(`http://localhost/api/proxy-confirm/${code}`) as never, codeCtx(code));
const post = (handler: typeof postConfirm, code: string, body: unknown = CONFIRM_BODY, headers: Record<string, string> = {}) =>
  handler(
    new Request(`http://localhost/api/proxy-confirm/${code}/x`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': UA, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }) as never,
    codeCtx(code),
  );
const confirm = (code: string, body?: unknown) => post(postConfirm, code, body);
const decline = (code: string) => post(postDecline, code, {});
const listAsPractice = async (account: Account = practice) => {
  actAsAccount(account, 'practice');
  return (await json(await getList())).data as Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
};

interface ProxySide {
  org_id: string;
  party_id: string;
  user_id: string;
  request_id: string;
  org_name: string;
  org_is_platform: boolean;
  email: string;
  display_name: string;
  role: string;
}
const proxySide = async (): Promise<ProxySide[]> =>
  pk.registry<ProxySide>(
    `SELECT po.org_id, po.party_id, po.user_id, po.request_id, o.name AS org_name, o.is_platform AS org_is_platform, p.email, p.display_name, m.role
       FROM registry.proxy_owners po
       JOIN control.orgs o ON o.id = po.org_id
       JOIN control.parties p ON p.id = po.party_id
       JOIN control.users u ON u.id = po.user_id AND u.party_id = p.id
       JOIN control.org_memberships m ON m.org_id = po.org_id AND m.user_id = u.id`,
  );
const inProxyOrg = <T>(side: ProxySide, fn: (tx: Parameters<Parameters<typeof withTx>[1]>[0]) => Promise<T>) =>
  withTx({ kind: 'org', orgId: side.org_id, partyId: side.party_id }, fn as never) as Promise<T>;

/** 所有無效情況共用的基準：格式錯誤的碼。其他無效情況的回應必須與它逐位元相同。 */
async function invalidBaseline() {
  return {
    view: await shape(await get('short')),
    confirm: await shape(await confirm('short')),
    decline: await shape(await decline('short')),
  };
}

describe('讀確認頁資料', () => {
  it('有效的連結回 200：固定的鍵集合、告知與確認文字帶版本，標頭不快取', async () => {
    const p = await createProxy(practice);
    const res = await get(p.code);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('set-cookie')).toBeNull();
    const data = (await json(res)).data;
    expect(Object.keys(data).sort()).toEqual([
      'kind',
      'kind_label',
      'notice',
      'owner_name',
      'practice',
      'principal_notice',
      'property',
      'statement',
      'transcript_notice',
    ]);
    for (const [key, type] of [['transcript_notice', 'transcript_id_pii'], ['principal_notice', 'request_principal_sharing']] as const) {
      expect(Object.keys(data[key]).sort()).toEqual(['text', 'title', 'version']);
      const current = currentNotice(NOTICE_CATALOG, type);
      expect(data[key]).toEqual({ version: current.version, title: current.title, text: current.text });
    }
    expect(Object.keys(data.practice).sort()).toEqual(['name', 'tax_id']);
    expect(Object.keys(data.property).sort()).toEqual(['address', 'building_text']);
    expect(Object.keys(data.notice).sort()).toEqual(['paragraphs', 'version']);
    expect(Object.keys(data.statement).sort()).toEqual(['consent_sentence', 'sentences', 'version']);
    expect(data.kind).toBe('management');
    expect(data.kind_label).toBe('委託管理申請');
    expect(data.owner_name).toBe('王小明');
    expect(data.property.address).toBe('台北市大安區和平東路二段 100 號 3 樓');
    expect(data.property.building_text).toMatch(/建號 \d{5}-000$/);
    expect(data.notice.version).toBe(PROXY_NOTICE_VERSION);
    expect(data.statement.version).toBe(PROXY_STATEMENT_VERSION);
    expect(data.notice.paragraphs.some((p: string) => p.includes(data.practice.name))).toBe(true);
    expect(data.notice.paragraphs.join('')).not.toContain('{業者}');
    expect(data.statement.consent_sentence).toContain(data.practice.name);
  });

  it('只讀不寫：讀頁面前後，申請列、稽核事件與屋主組織的資料都沒有變化', async () => {
    const p = await createProxy(practice);
    const before = {
      row: await requestRow(pk, p.id),
      audit: await auditActionsOf(practice.orgId),
      platform: await auditActionsOf(PLATFORM_ORG_ID),
      counts: await ownerSideCounts(pk),
    };
    await get(p.code);
    await get(p.code);
    expect(await requestRow(pk, p.id)).toEqual(before.row);
    expect(await auditActionsOf(practice.orgId)).toEqual(before.audit);
    expect(await auditActionsOf(PLATFORM_ORG_ID)).toEqual(before.platform);
    expect(await ownerSideCounts(pk)).toEqual(before.counts);
  });

  it('屋主有沒有打開連結，業者讀到的內容逐位元相同', async () => {
    const p = await createProxy(practice);
    const before = JSON.stringify(await listAsPractice());
    await get(p.code);
    await post(postDecline, 'short', {});
    expect(JSON.stringify(await listAsPractice())).toBe(before);
  });

  it('不回物件是否已在平台：同建號已有別人登錄時，確認頁與沒有人登錄時的鍵與形狀相同', async () => {
    const key = sampleDraft().anchor;
    const first = await createProxy(practice, { body: { draft: sampleDraft({ anchor: key }) } });
    const keysBefore = Object.keys((await json(await get(first.code))).data.property);
    expect((await confirm(first.code)).status).toBe(200);
    const second = await createProxy(practice, { body: { draft: sampleDraft({ anchor: key }) } });
    const res = await get(second.code);
    expect(res.status).toBe(200);
    expect(Object.keys((await json(res)).data.property)).toEqual(keysBefore);
  });

  it('沒有代傳謄本的連結視為無效，傳了謄本才有效', async () => {
    const p = await createProxy(practice, { transcript: false });
    expect((await get(p.code)).status).toBe(404);
    expect((await confirm(p.code)).status).toBe(404);
    expect((await uploadTranscript(practice, p.id)).status).toBe(201);
    expect((await get(p.code)).status).toBe(200);
  });
});

describe('各種無效的連結', () => {
  // MIL-263 段一：登入閘門放行格式不合的碼之後，它們與「查無此碼」必須逐位元相同（狀態碼、標頭、本文）
  it('各種格式不合的碼：讀、確認、否認的回應與查無此碼逐位元相同', async () => {
    const unknown = generateProxyCode();
    const expected = {
      view: await shape(await get(unknown)),
      confirm: await shape(await confirm(unknown)),
      decline: await shape(await decline(unknown)),
    };
    expect(expected.view.status).toBe(404);
    const malformedCodes = ['a', 'short', 'Z'.repeat(42), 'Z'.repeat(44), `${'Z'.repeat(42)}!`, '中文的碼', 'Z'.repeat(300), 'a b', '..', '%'];
    for (const code of malformedCodes) {
      expect(await shape(await get(code)), `view ${code}`).toEqual(expected.view);
      expect(await shape(await confirm(code)), `confirm ${code}`).toEqual(expected.confirm);
      expect(await shape(await decline(code)), `decline ${code}`).toEqual(expected.decline);
    }
    // 本文不對的確認請求也一樣：格式不合的碼與查無此碼得到相同的 400 或 409，不因為碼的格式而多出一種 404
    const oldVersion = { ...CONFIRM_BODY, noticeVersion: 'old' };
    for (const body of ['not json', [], {}, oldVersion, { ...CONFIRM_BODY, statementVersion: 'old' }, 'x'.repeat(3000)]) {
      const raw = typeof body === 'string' ? body : JSON.stringify(body);
      const unknownRes = await shape(await confirm(unknown, raw));
      for (const code of malformedCodes) expect(await shape(await confirm(code, raw)), `confirm ${code} ${raw.slice(0, 20)}`).toEqual(unknownRes);
    }
  });

  it('格式錯誤、查無此碼、已過期、已作廢、已用過、已否認、一般申請的碼：讀、確認、否認的回應都逐位元相同（404、no-store）', async () => {
    const base = await invalidBaseline();
    expect(base.view.status).toBe(404);
    expect(base.view.headers).toContainEqual(['cache-control', 'no-store']);

    const unknown = generateProxyCode();
    const expired = await createProxy(practice);
    await pk.kit.asOwner((db) =>
      db.query(`UPDATE registry.mandate_requests SET created_at = now() - interval '10 days', link_expires_at = now() - interval '3 days' WHERE id = $1`, [expired.id]),
    );
    const revoked = await createProxy(practice);
    actAsAccount(practice, 'practice');
    expect((await deleteLink(jsonRequest('/x', 'DELETE'), idCtx(revoked.id))).status).toBe(200);
    const used = await createProxy(practice);
    expect((await confirm(used.code)).status).toBe(200);
    const declined = await createProxy(practice);
    expect((await decline(declined.code)).status).toBe(200);
    actAsAccount(practice, 'practice');
    const normalRes = await postNormalCreate(jsonRequest('/api/mandate-requests', 'POST', { kind: 'management', draft: sampleDraft() }));
    expect(normalRes.status).toBe(201);
    const normalCode = ((await json(normalRes)).data.link_path as string).replace('/request/', '');

    for (const code of [unknown, expired.code, revoked.code, used.code, declined.code, normalCode]) {
      expect(await shape(await get(code))).toEqual(base.view);
      expect(await shape(await confirm(code))).toEqual(base.confirm);
      expect(await shape(await decline(code))).toEqual(base.decline);
    }
  });

  it('請求本文的錯誤與碼是否有效無關：有效與無效的碼得到相同的 400 與 409', async () => {
    const p = await createProxy(practice);
    const unknown = generateProxyCode();
    for (const body of ['不是 JSON', '[]', {}, { noticeVersion: PROXY_NOTICE_VERSION }, { noticeVersion: 1, statementVersion: 2 }]) {
      const valid = await shape(await confirm(p.code, body));
      expect(valid.status).toBe(400);
      expect(await shape(await confirm(unknown, body))).toEqual(valid);
    }
    const staleNotice = await shape(await confirm(p.code, { ...CONFIRM_BODY, noticeVersion: 'proxy-notice-v0' }));
    expect(staleNotice.status).toBe(409);
    expect(JSON.parse(staleNotice.body).code).toBe('notice_stale');
    expect(await shape(await confirm(unknown, { ...CONFIRM_BODY, noticeVersion: 'proxy-notice-v0' }))).toEqual(staleNotice);
    const staleStatement = await shape(await confirm(p.code, { ...CONFIRM_BODY, statementVersion: 'proxy-statement-v0' }));
    expect(staleStatement.status).toBe(409);
    expect(JSON.parse(staleStatement.body).code).toBe('statement_stale');
    for (const [field, code] of [
      ['transcriptNoticeVersion', 'transcript_notice_stale'],
      ['principalNoticeVersion', 'principal_notice_stale'],
    ] as const) {
      const stale = await shape(await confirm(p.code, { ...CONFIRM_BODY, [field]: 999 }));
      expect(stale.status).toBe(409);
      expect(JSON.parse(stale.body).code).toBe(code);
      expect(await shape(await confirm(unknown, { ...CONFIRM_BODY, [field]: 999 }))).toEqual(stale);
      // 沒帶這個版本或型別不對是 400
      const { [field]: _omitted, ...rest } = CONFIRM_BODY;
      expect(_omitted).toBeDefined();
      expect((await confirm(p.code, rest)).status).toBe(400);
      expect((await confirm(p.code, { ...CONFIRM_BODY, [field]: '1' })).status).toBe(400);
    }
    // 錯誤的請求不消耗連結
    expect((await get(p.code)).status).toBe(200);
    expect(await ownerSideCounts(pk)).toMatchObject({ proxy_owners: 0 });
  });
});

describe('兩種碼不能互用', () => {
  it('代辦申請的碼在一般的連結頁與綁定 route 無效，申請不會被綁定', async () => {
    const p = await createProxy(practice);
    const owner = await ownerAccount(pk, 'wang@example.com');
    const normalInvalid = await shape(await getNormalLink(jsonRequest('/x', 'GET') as never, codeCtx(generateProxyCode())));
    expect(await shape(await getNormalLink(jsonRequest('/x', 'GET') as never, codeCtx(p.code)))).toEqual(normalInvalid);
    const claim = await postNormalClaim(jsonRequest('/x', 'POST', {}, cookieOf(owner.token)), codeCtx(p.code));
    expect(claim.status).toBe(404);
    const row = await requestRow(pk, p.id);
    expect(row.owner_org_id).toBeNull();
    expect(row.claimed_at).toBeNull();
    // 屋主登入後打開代辦連結也沒有用：公開入口一律走 control 脈絡，確認走代辦帳號，不綁定這個登入的屋主
    expect((await get(p.code)).status).toBe(200);
  });

  it('一般申請的碼在代辦入口無效，一般的連結頁照常有效', async () => {
    actAsAccount(practice, 'practice');
    const res = await postNormalCreate(jsonRequest('/api/mandate-requests', 'POST', { kind: 'management', draft: sampleDraft() }));
    const code = ((await json(res)).data.link_path as string).replace('/request/', '');
    expect((await getNormalLink(jsonRequest('/x', 'GET') as never, codeCtx(code))).status).toBe(200);
    expect((await get(code)).status).toBe(404);
    expect((await confirm(code)).status).toBe(404);
    expect(await ownerSideCounts(pk)).toMatchObject({ proxy_owners: 0, owner_orgs: 0 });
  });
});

describe('屋主確認', () => {
  it('確認之前，資料庫沒有任何屋主組織的資料', async () => {
    const zero = { owner_orgs: 0, proxy_parties: 0, proxy_users: 0, proxy_owners: 0, proxy_memberships: 0 };
    expect(await ownerSideCounts(pk)).toEqual(zero);
    const sentBefore = pk.mailer.sent.length;
    const p = await createProxy(practice);
    await get(p.code);
    expect(await ownerSideCounts(pk)).toEqual(zero);
    expect((await requestRow(pk, p.id)).owner_org_id).toBeNull();
    // 平台不寄信：建立申請與讀確認頁都沒有任何信
    expect(pk.mailer.sent).toHaveLength(sentBefore);
  });

  it('確認後：代辦帳號的四樣（party、user、屋主組織、admin 成員）都在，彼此關聯正確，申請綁定', async () => {
    const p = await createProxy(practice);
    const res = await confirm(p.code);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: { outcome: 'confirmed' } });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('set-cookie')).toBeNull();

    const sides = await proxySide();
    expect(sides).toHaveLength(1);
    const side = sides[0];
    expect(side.request_id).toBe(p.id);
    expect(side.org_is_platform).toBe(false);
    expect(side.org_name).toBe('王小明（代辦帳號）');
    expect(side.display_name).toBe('王小明');
    expect(side.email).toBe(proxyAccountEmail(side.party_id));
    expect(side.email).toMatch(/^owner-[0-9a-z]{26}@proxy\.invalid$/);
    expect(side.role).toBe('admin');
    expect(await ownerSideCounts(pk)).toEqual({ owner_orgs: 1, proxy_parties: 1, proxy_users: 1, proxy_owners: 1, proxy_memberships: 1 });

    const row = await requestRow(pk, p.id);
    expect(row.owner_org_id).toBe(side.org_id);
    expect(row.claimed_at).not.toBeNull();
    expect(row.proxy_confirmed_at).not.toBeNull();
    expect(row.proxy_declined_at).toBeNull();
    expect(row.status).toBe('pending_owner');
    expect(row.proxy_notice_version).toBe(PROXY_NOTICE_VERSION);
    expect(row.proxy_statement_version).toBe(PROXY_STATEMENT_VERSION);
    expect(row.proxy_ua_sha256).toBe(createHash('sha256').update(UA).digest('hex'));
    expect(row.confirmed_unit_id).not.toBeNull();
    expect(row.draft_confirmed_at).not.toBeNull();
  });

  it('升版後：帶舊版的請求回 409，升版前已確認的人不必重做，紀錄的舊版仍查得到當時的文字（MIL-262）', async () => {
    const before = await createProxy(practice);
    const after = await createProxy(practice);
    // 升版前就已確認：紀錄的版本是 v1。改成 v1 的做法是直接寫資料庫，模擬升版前留下的列。
    expect((await confirm(before.code)).status).toBe(200);
    await pk.kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET proxy_notice_version = 'proxy-notice-v1' WHERE id = $1`, [before.id]));
    const row = await requestRow(pk, before.id);
    expect(row.proxy_notice_version).toBe('proxy-notice-v1');
    expect(findProxyNoticeParagraphs(String(row.proxy_notice_version))?.join('')).toContain('資料的保存期間至少五年');
    // 已確認的連結已作廢，不會再要求屋主確認，也不會建第二組代辦帳號
    expect((await get(before.code)).status).toBe(404);
    expect((await confirm(before.code)).status).toBe(404);
    expect((await ownerSideCounts(pk)).owner_orgs).toBe(1);
    // 還沒確認的屋主：帶舊版回 409，重新載入後讀到新版
    const stale = await shape(await confirm(after.code, { ...CONFIRM_BODY, noticeVersion: 'proxy-notice-v1' }));
    expect(stale.status).toBe(409);
    expect(JSON.parse(stale.body).code).toBe('notice_stale');
    expect((await json(await get(after.code))).data.notice.version).toBe(PROXY_NOTICE_VERSION);
    expect((await confirm(after.code)).status).toBe(200);
  });

  describe('第三版告知（MIL-265）', () => {
    it('第二版已經過期：帶 v2 的請求回 409，舊的同意仍然綁 v2，查得到當時的文字，文字沒有被改', async () => {
      const p = await createProxy(practice);
      const stale = await shape(await confirm(p.code, { ...CONFIRM_BODY, noticeVersion: 'proxy-notice-v2' }));
      expect(stale.status).toBe(409);
      expect(JSON.parse(stale.body).code).toBe('notice_stale');
      expect(PROXY_NOTICE_VERSION).toBe('proxy-notice-v3');
      const v2 = findProxyNoticeParagraphs('proxy-notice-v2')!.join('');
      expect(v2).not.toContain('戶籍地址');
      expect(v2).toContain('蒐集的目的有三項');
    });

    it('委託管理申請：確認頁顯示 v3，含三項的目的、類別與利用的對象，確認後記錄 v3，申請種類能還原當時的文字', async () => {
      const p = await createProxy(practice);
      const data = (await json(await get(p.code))).data;
      expect(data.kind).toBe('management');
      expect(data.notice.version).toBe('proxy-notice-v3');
      const text = data.notice.paragraphs.join('');
      expect(text).toContain('蒐集的目的有四項');
      expect(text).toContain('戶籍地址、通訊地址與聯絡電話記載在你與');
      expect(text).toContain('也能看到你填的戶籍地址、通訊地址與聯絡電話');
      expect(await confirm(p.code)).toHaveProperty('status', 200);
      const row = await requestRow(pk, p.id);
      expect(row.proxy_notice_version).toBe('proxy-notice-v3');
      // 版本加申請種類，還原當時顯示的文字（業者名稱代入後逐字相同）
      expect(proxyNoticeParagraphsFor(data.practice.name, String(row.proxy_notice_version), String(row.kind))).toEqual(data.notice.paragraphs);
    });

    it('住宅包租申請：顯示的 v3 與 v2 逐字相同，不出現三項，確認時不蒐集三項', async () => {
      const p = await createProxy(practice, { body: { kind: 'master_lease' } });
      const data = (await json(await get(p.code))).data;
      expect(data.kind).toBe('master_lease');
      expect(data.notice.version).toBe('proxy-notice-v3');
      expect(data.notice.paragraphs.join('')).not.toContain('戶籍地址');
      expect(data.notice.paragraphs).toEqual(proxyNoticeParagraphsFor(data.practice.name, 'proxy-notice-v2'));
      expect(await confirm(p.code, { ...CONFIRM_BODY, mandatorContact: undefined })).toHaveProperty('status', 200);
      const row = await requestRow(pk, p.id);
      expect(row.proxy_notice_version).toBe('proxy-notice-v3');
      expect(row.proxy_owner_contact).toBeNull();
      expect(proxyNoticeParagraphsFor(data.practice.name, String(row.proxy_notice_version), String(row.kind))).toEqual(data.notice.paragraphs);
    });
  });

  it('確認時登錄物件並轉謄本：物件在代辦帳號的組織下，謄本進核對，回應不含物件資訊', async () => {
    const p = await createProxy(practice);
    const res = await confirm(p.code);
    expect(await json(res)).toEqual({ data: { outcome: 'confirmed' } });
    const side = (await proxySide())[0];
    const properties = await inProxyOrg(side, (tx) => tx.query<{ name: string }>('SELECT name FROM org.properties'));
    expect(properties.rows).toHaveLength(1);
    const nodes = await inProxyOrg(side, (tx) => tx.query<{ status: string }>('SELECT status FROM org.ownership_nodes'));
    expect(nodes.rows.map((r) => r.status)).toEqual(['pending_verification']);
  });

  it('營運者在核對的畫面看得出這一方是代辦帳號：屋主組織的名稱帶固定的標記，不改審核台的畫面', async () => {
    const p = await createProxy(practice);
    await confirm(p.code);
    const item = (await pk.registry<{ id: string }>(`SELECT id FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open'`))[0];
    const op = await pk.operatorAccount();
    const header = await op.run('T-258', (tx) => getReviewHeader(tx, item.id));
    expect(header?.claimantOrgName).toBe('王小明（代辦帳號）');
  });

  it('記錄告知：謄本個資告知與申請送出者資料告知都記為同意，來源是免登入回應頁', async () => {
    const p = await createProxy(practice);
    await confirm(p.code);
    const side = (await proxySide())[0];
    const consents = await inProxyOrg(side, (tx) =>
      tx.query<{ notice_type: string; notice_version: number; text_sha256: string; decision: string; source: string; subject_party_id: string; related_type: string | null; related_id: string | null }>(
        'SELECT notice_type, notice_version, text_sha256, decision, source, subject_party_id, related_type, related_id FROM org.consent_records ORDER BY seq',
      ),
    );
    const byType = Object.fromEntries(consents.rows.map((r) => [r.notice_type, r]));
    expect(Object.keys(byType).sort()).toEqual(['request_principal_sharing', 'transcript_id_pii']);
    for (const record of consents.rows) {
      expect(record.decision).toBe('agree');
      expect(record.source).toBe('email_link');
      expect(record.subject_party_id).toBe(side.party_id);
    }
    expect(byType.request_principal_sharing.related_id).toBe(p.id);
    // 記錄的版本與文字雜湊，就是確認頁顯示、屋主帶回來的那一份
    for (const type of ['transcript_id_pii', 'request_principal_sharing'] as const) {
      const shown = currentNotice(NOTICE_CATALOG, type);
      expect(byType[type].notice_version).toBe(shown.version);
      expect(byType[type].text_sha256).toBe(textSha256(shown.text));
    }
  });

  it('稽核：代辦帳號的鏈有建立與確認的事件，業者的鏈有「屋主已確認」（行為者是系統），平台的鏈沒有', async () => {
    const p = await createProxy(practice);
    await confirm(p.code);
    const side = (await proxySide())[0];
    const proxyActions = await auditActionsOf(side.org_id);
    for (const action of ['org.create', 'member.grant', 'proxy_owner.create', 'request.confirm_draft', 'request.proxy_confirm', 'consent.record']) {
      expect(proxyActions).toContain(action);
    }
    expect(await auditActionsOf(practice.orgId)).toContain('request.proxy_confirm');
    const practiceEvents = await withTx({ kind: 'org', orgId: practice.orgId }, (tx) =>
      tx.query<{ actor_type: string; actor_id: string | null; payload: unknown; object_id: string }>(
        `SELECT actor_type, actor_id, payload, object_id FROM audit.events WHERE action = 'request.proxy_confirm'`,
      ),
    );
    expect(practiceEvents.rows).toEqual([{ actor_type: 'system', actor_id: null, payload: {}, object_id: p.id }]);
    expect(await auditActionsOf(PLATFORM_ORG_ID)).not.toContain('request.proxy_confirm');
  });

  it('重複確認是冪等的：同一個碼確認成功後再送，回同一個 404，不再建立任何資料', async () => {
    const base = await invalidBaseline();
    const p = await createProxy(practice);
    expect((await confirm(p.code)).status).toBe(200);
    const counts = await ownerSideCounts(pk);
    expect(await shape(await confirm(p.code))).toEqual(base.confirm);
    expect(await shape(await decline(p.code))).toEqual(base.decline);
    expect(await ownerSideCounts(pk)).toEqual(counts);
    expect(counts.proxy_owners).toBe(1);
  });

  it('同時送出兩次確認：一次成功，一次 404，只建立一個代辦帳號', async () => {
    const p = await createProxy(practice);
    const [a, b] = await Promise.all([confirm(p.code), confirm(p.code)]);
    expect([a.status, b.status].sort()).toEqual([200, 404]);
    expect((await ownerSideCounts(pk)).proxy_owners).toBe(1);
  });

  it('回應與一般登錄相同：同一個建號已有別人確認過，第二份的回應與第一份逐位元相同', async () => {
    const key = sampleDraft().anchor;
    const first = await createProxy(practice, { body: { draft: sampleDraft({ anchor: key }) } });
    const firstRes = await shape(await confirm(first.code));
    const other = await verifiedPractice(pk, 'practice-b@example.com');
    const second = await createProxy(other, { body: { draft: sampleDraft({ anchor: key }) } });
    const secondRes = await shape(await confirm(second.code));
    expect(secondRes).toEqual(firstRes);
    expect(secondRes.status).toBe(200);
    expect(await ownerSideCounts(pk)).toMatchObject({ proxy_owners: 2 });
  });

  it('交易中途失敗時什麼都沒留下：代填資料不合格，帳號與申請的綁定都還原，連結仍然有效', async () => {
    const p = await createProxy(practice);
    await pk.kit.asOwner((db) =>
      db.query(`UPDATE registry.mandate_requests SET draft = jsonb_set(draft, '{anchor,key,buildingNo}', '"abc"') WHERE id = $1`, [p.id]),
    );
    const before = await requestRow(pk, p.id);
    const platformBefore = await auditActionsOf(PLATFORM_ORG_ID);
    const res = await confirm(p.code);
    expect(res.status).toBe(422);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await ownerSideCounts(pk)).toEqual({ owner_orgs: 0, proxy_parties: 0, proxy_users: 0, proxy_owners: 0, proxy_memberships: 0 });
    expect(await requestRow(pk, p.id)).toEqual(before);
    expect(await auditActionsOf(practice.orgId)).not.toContain('request.proxy_confirm');
    expect(await auditActionsOf(PLATFORM_ORG_ID)).toEqual(platformBefore);
    expect((await get(p.code)).status).toBe(200);
  });
});

describe('謄本讀不到與轉不成', () => {
  it('確認之前讀不到代傳的謄本：回 503 與固定訊息，什麼都不建立，連結仍然有效，補回檔案後屋主能再按一次', async () => {
    const p = await createProxy(practice);
    const key = parseObjectKey((await requestRow(pk, p.id)).draft_transcript.object_key);
    const bytes = (await pk.store.read(key))!;
    await pk.store.delete(key);
    const before = await requestRow(pk, p.id);
    const res = await confirm(p.code);
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await json(res)).toEqual({ error: '暫時無法完成確認，請稍後再按一次' });
    expect(await ownerSideCounts(pk)).toEqual({ owner_orgs: 0, proxy_parties: 0, proxy_users: 0, proxy_owners: 0, proxy_memberships: 0 });
    expect(await requestRow(pk, p.id)).toEqual(before);
    expect((await get(p.code)).status).toBe(200);
    // 無效的碼仍然回 404，不因檔案讀不到而不同
    const base = await invalidBaseline();
    expect(await shape(await confirm(generateProxyCode()))).toEqual(base.confirm);

    await pk.store.write(key, bytes, { contentType: 'application/pdf' });
    expect((await confirm(p.code)).status).toBe(200);
    expect((await ownerSideCounts(pk)).proxy_owners).toBe(1);
  });

  it('讀檔丟錯、檔案內容與登記的雜湊不符，也回 503，什麼都不建立', async () => {
    const p = await createProxy(practice);
    const key = parseObjectKey((await requestRow(pk, p.id)).draft_transcript.object_key);
    const read = vi.spyOn(pk.store, 'read').mockRejectedValueOnce(new Error('storage down'));
    expect((await confirm(p.code)).status).toBe(503);
    read.mockRestore();
    await pk.store.write(key, new TextEncoder().encode('被換掉的檔案'), { contentType: 'application/pdf' });
    expect((await confirm(p.code)).status).toBe(503);
    expect((await ownerSideCounts(pk)).proxy_owners).toBe(0);
    expect((await get(p.code)).status).toBe(200);
  });

  it('提交後轉不成：公開回應仍是 confirmed，與轉成時逐位元相同。申請記下失敗，業者讀到核對未通過', async () => {
    const ok = await createProxy(practice);
    const okRes = await shape(await confirm(ok.code));
    expect(okRes.status).toBe(200);
    const broken = await createProxy(practice);
    // 謄本表單的主張所有權人是空的：送件路徑拒絕，交易提交後轉不成
    await pk.kit.asOwner((db) =>
      db.query(`UPDATE registry.mandate_requests SET draft_transcript = jsonb_set(draft_transcript, '{form,claimed_owner}', '""') WHERE id = $1`, [broken.id]),
    );
    const brokenRes = await shape(await confirm(broken.code));
    expect(brokenRes).toEqual(okRes);
    const row = await requestRow(pk, broken.id);
    expect(row.proxy_confirmed_at).not.toBeNull();
    expect(row.proxy_forward_failed_at).not.toBeNull();
    expect((await requestRow(pk, ok.id)).proxy_forward_failed_at).toBeNull();
    const view = (await listAsPractice()).find((r) => r.id === broken.id)!;
    expect(view).toMatchObject({ stage: 'check_failed', stage_label: '核對未通過' });
    expect(view.next_step).toContain('重新建立');
    expect((await listAsPractice()).find((r) => r.id === ok.id)!.stage).toBe('checking');
    // 帳號與登錄仍在：交易已提交，不回滾
    expect((await ownerSideCounts(pk)).proxy_owners).toBe(2);
  });
});

describe('屋主否認', () => {
  it('否認：連結立刻無效，不建立任何屋主的資料，稽核事件寫在平台的鏈', async () => {
    const base = await invalidBaseline();
    const p = await createProxy(practice);
    const res = await decline(p.code);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: { outcome: 'declined' } });
    expect(await ownerSideCounts(pk)).toEqual({ owner_orgs: 0, proxy_parties: 0, proxy_users: 0, proxy_owners: 0, proxy_memberships: 0 });
    const row = await requestRow(pk, p.id);
    expect(row.proxy_declined_at).not.toBeNull();
    expect(row.owner_org_id).toBeNull();
    expect(await shape(await get(p.code))).toEqual(base.view);
    expect(await shape(await confirm(p.code))).toEqual(base.confirm);
    expect(await shape(await decline(p.code))).toEqual(base.decline);
    expect(await auditActionsOf(PLATFORM_ORG_ID)).toContain('request.proxy_decline');
    expect(await auditActionsOf(practice.orgId)).not.toContain('request.proxy_decline');
  });

  it('業者讀到的階段與申請內容，否認前後逐位元相同（待屋主確認）', async () => {
    const p = await createProxy(practice);
    const before = JSON.stringify(await listAsPractice());
    await decline(p.code);
    const after = await listAsPractice();
    expect(JSON.stringify(after)).toBe(before);
    expect(after[0].stage).toBe('awaiting_owner');
    expect(await auditActionsOf(practice.orgId)).not.toContain('request.proxy_decline');
  });

  it('否認後申請照既有的失效流程處理：連結到期時代填資料與謄本被清掉，業者重發連結後屋主能再確認', async () => {
    const p = await createProxy(practice);
    await decline(p.code);
    actAsAccount(practice, 'practice');
    const reissued = await postReissue(jsonRequest('/x', 'POST'), idCtx(p.id));
    expect(reissued.status).toBe(201);
    const code = ((await json(reissued)).data.link_path as string).replace('/proxy-confirm/', '');
    expect((await requestRow(pk, p.id)).proxy_declined_at).toBeNull();
    expect((await confirm(code)).status).toBe(200);
  });
});

describe('代辦帳號不能登入，也收不到信', () => {
  it('要求驗證碼：回應與沒有這個帳號相同，不發驗證碼、不寄信', async () => {
    const p = await createProxy(practice);
    await confirm(p.code);
    const side = (await proxySide())[0];
    const deps = { now: new Date(), secret: 'test-secret', mailer: pk.mailer, env: {} };
    const sentBefore = pk.mailer.sent.length;
    const otpsBefore = (await pk.registry<{ n: string }>('SELECT count(*) AS n FROM control.login_otps'))[0].n;
    const proxyRes = await requestLoginCode(side.email, deps);
    const unknownRes = await requestLoginCode('nobody-here@example.com', deps);
    expect(proxyRes).toEqual(unknownRes);
    expect(proxyRes).toEqual({ status: 'sent', codeLength: 6 });
    // 沒有帳號的 email 照常發一封，保留網域一封都沒有
    expect(pk.mailer.sent).toHaveLength(sentBefore + 1);
    expect(pk.mailer.sent.at(-1)!.to).toBe('nobody-here@example.com');
    expect(Number((await pk.registry<{ n: string }>('SELECT count(*) AS n FROM control.login_otps'))[0].n)).toBe(Number(otpsBefore) + 1);
    expect(await pk.registry(`SELECT 1 FROM control.login_otps WHERE email = $1`, [side.email])).toHaveLength(0);
  });

  it('驗證：任何驗證碼都回 invalid_code，與沒有這個帳號相同，不開 session', async () => {
    const p = await createProxy(practice);
    await confirm(p.code);
    const side = (await proxySide())[0];
    const deps = { now: new Date(), secret: 'test-secret', mailer: pk.mailer, env: {} };
    for (const code of ['000000', '123456', '999999']) {
      expect(await completeLogin(side.email, code, deps)).toEqual(await completeLogin('nobody-here@example.com', code, deps));
      expect(await completeLogin(side.email, code, deps)).toEqual({ status: 'invalid_code' });
    }
    expect(await pk.registry(`SELECT 1 FROM control.sessions WHERE user_id = $1`, [side.user_id])).toHaveLength(0);
  });

  it('第三道守門：資料庫的觸發器拒絕替代辦帳號開 session', async () => {
    const p = await createProxy(practice);
    await confirm(p.code);
    const side = (await proxySide())[0];
    await expect(
      withTx({ kind: 'control' }, (tx) =>
        tx.query(
          `INSERT INTO control.sessions (id, token_hash, user_id, expires_at) VALUES ($1, repeat('a', 64), $2, now() + interval '1 day')`,
          ['01ARZ3NDEKTSV4RRFFQ69G5FAV', side.user_id],
        ),
      ),
    ).rejects.toThrow('代辦帳號不能登入');
  });

  it('寄信：outbox 排空時跳過保留網域的收件人，一般收件人照常寄出', async () => {
    const orgId = pk.kit.orgA;
    const queue = (to: string) =>
      withTx({ kind: 'org', orgId }, (tx) => notify(tx, { kind: 'test.notice', title: '測試', body: '內文', email: { to, from: '測試業者', caseId: null } }));
    const proxyReceipt = await queue('owner-abc@proxy.invalid');
    const normalReceipt = await queue('someone@example.com');
    const mailer = () => pk.mailer;
    const before = pk.mailer.sent.length;

    expect(await dispatchNotificationEmail(orgId, proxyReceipt.outboxId, { mailer })).toEqual({ kind: 'skipped' });
    expect(pk.mailer.sent).toHaveLength(before);
    const rows = await withTx({ kind: 'org', orgId }, (tx) => tx.query<{ id: string; status: string }>('SELECT id, status FROM org.outbox'));
    expect(rows.rows.find((r) => r.id === proxyReceipt.outboxId)!.status).toBe('skipped');

    expect((await dispatchNotificationEmail(orgId, normalReceipt.outboxId, { mailer })).kind).toBe('sent');
    expect(pk.mailer.sent).toHaveLength(before + 1);
    expect(pk.mailer.sent.at(-1)!.to).toBe('someone@example.com');

    // 排空：保留網域的信也不會被當成失敗重試
    const another = await queue('owner-def@PROXY.INVALID');
    expect(await drainNotificationEmails(orgId, 10, { mailer })).toEqual([{ kind: 'skipped' }]);
    const after = await withTx({ kind: 'org', orgId }, (tx) => tx.query<{ status: string }>('SELECT status FROM org.outbox WHERE id = $1', [another.outboxId]));
    expect(after.rows[0].status).toBe('skipped');
    expect(pk.mailer.sent).toHaveLength(before + 1);
  });
});
