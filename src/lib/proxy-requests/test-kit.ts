import { NextRequest } from 'next/server';
import { expect } from 'vitest';
import { POST as postTranscript } from '@/app/api/mandate-requests/[id]/transcript/route';
import { POST as postCreate } from '@/app/api/proxy-requests/route';
import { actAsAccount, jsonRequest, json, sampleDraft, type Account, type PracticeKit } from '../mandate-requests/test-kit';
import { withTx } from '../pg/database';
import { hashProxyCode } from './code';
import { currentPrincipalNoticeVersion, currentTranscriptNoticeVersion } from './route-support';
import { PROXY_NOTICE_VERSION, PROXY_STATEMENT_VERSION } from './texts';

// 代辦申請（MIL-258）的測試工具：業者用真實的 route 建立申請、代傳謄本，屋主用公開入口確認。
// 呼叫的測試檔必須自己 vi.mock '@/lib/current-request-context'（stubRequestContext）與 '@/lib/file-store'（pk.store）。

export const PDF = new TextEncoder().encode('%PDF-1.7\n謄本內容');

export interface ProxyCreated {
  id: string;
  code: string;
  linkPath: string;
  data: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** 業者代傳謄本的表單。 */
function transcriptForm(): FormData {
  const form = new FormData();
  form.set('claimed_owner', '王大明');
  form.set('acquired_at', '2020-01-01');
  form.set('file', new File([PDF as BlobPart], '謄本.pdf', { type: 'application/pdf' }));
  return form;
}

/** 屋主在確認頁填的三項（戶籍地址、通訊地址、聯絡電話，MIL-265）。 */
export const OWNER_CONTACT = { registeredAddress: '台北市中正區某路 1 號', mailingAddress: '台北市中正區某路 2 號', phone: '0912-345-678' };

/** 確認的請求本文：四個現行版本，加上屋主填的三項。 */
export const confirmBody = () => ({
  noticeVersion: PROXY_NOTICE_VERSION,
  statementVersion: PROXY_STATEMENT_VERSION,
  transcriptNoticeVersion: currentTranscriptNoticeVersion(),
  principalNoticeVersion: currentPrincipalNoticeVersion(),
  mandatorContact: { ...OWNER_CONTACT },
});

export const idCtx = (id: string) => ({ params: Promise.resolve({ id }) });
export const codeCtx = (code: string) => ({ params: Promise.resolve({ code }) });

export async function uploadTranscript(practice: Account, id: string): Promise<Response> {
  actAsAccount(practice, 'practice');
  return postTranscript(new NextRequest('http://localhost/x', { method: 'POST', body: transcriptForm() }), idCtx(id));
}

/**
 * 業者建立代辦申請。預設代傳謄本（沒有謄本的連結視為無效）。
 * body 的欄位可以覆寫，例如 { owner_name: '' } 測驗證。
 */
export async function createProxy(
  practice: Account,
  options: { body?: Record<string, unknown>; transcript?: boolean } = {},
): Promise<ProxyCreated> {
  actAsAccount(practice, 'practice');
  const res = await postCreate(
    jsonRequest('/api/proxy-requests', 'POST', { kind: 'management', owner_name: '王小明', draft: sampleDraft(), ...options.body }),
  );
  expect(res.status).toBe(201);
  const data = (await json(res)).data;
  const code = (data.link_path as string).replace('/proxy-confirm/', '');
  if (options.transcript !== false) expect((await uploadTranscript(practice, data.id)).status).toBe(201);
  return { id: data.id, code, linkPath: data.link_path, data };
}

/** 屋主端的資料列數：用來證明確認之前、否認之後、還原之後，資料庫沒有任何屋主組織的資料。 */
export async function ownerSideCounts(pk: PracticeKit): Promise<Record<string, number>> {
  const count = async (sql: string) => Number((await pk.registry<{ n: string }>(sql))[0].n);
  return {
    owner_orgs: await count(`SELECT count(*) AS n FROM control.orgs WHERE NOT is_platform AND name LIKE '%（代辦帳號）'`),
    proxy_parties: await count(`SELECT count(*) AS n FROM control.parties WHERE email LIKE '%@proxy.invalid'`),
    proxy_users: await count(`SELECT count(*) AS n FROM control.users u JOIN control.parties p ON p.id = u.party_id WHERE p.email LIKE '%@proxy.invalid'`),
    proxy_owners: await count('SELECT count(*) AS n FROM registry.proxy_owners'),
    proxy_memberships: await count(
      `SELECT count(*) AS n FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.parties p ON p.id = u.party_id WHERE p.email LIKE '%@proxy.invalid'`,
    ),
  };
}

/** 把回應壓成可逐位元比對的形狀：狀態碼、本文原文、標頭。 */
export async function shape(res: Response): Promise<{ status: number; headers: [string, string][]; body: string }> {
  return { status: res.status, headers: [...res.headers.entries()].sort(), body: await res.text() };
}

/** 申請列（資料庫的真實欄位）。測試用 app_owner 讀。 */
export async function requestRow(pk: PracticeKit, id: string): Promise<Record<string, any>> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return (await pk.registry<Record<string, any>>('SELECT * FROM registry.mandate_requests WHERE id = $1', [id]))[0]; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export const codeHashOf = hashProxyCode;

/** 某個組織的稽核鏈上的動作清單，依序。 */
export async function auditActionsOf(orgId: string): Promise<string[]> {
  return (await withTx({ kind: 'org', orgId }, (tx) => tx.query<{ action: string }>('SELECT action FROM audit.events ORDER BY seq'))).rows.map((r) => r.action);
}
