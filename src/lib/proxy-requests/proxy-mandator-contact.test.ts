import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getContract, PUT as putContract } from '@/app/api/contracts/[id]/route';
import { GET as getMandateItems, PUT as putMandateItems } from '@/app/api/contracts/[id]/mandate-items/route';
import { GET as getPractitioners, PUT as putPractitioners } from '@/app/api/contracts/[id]/practitioners/route';
import { POST as send } from '@/app/api/contracts/[id]/send/route';
import { statusAnnexPageMap } from '@/lib/status-annex/server';
import { getContract as loadContract } from '../contracts';
import { getMandateItems as loadMandateItems } from '../mandate-schedule/repository';
import { actAsAccount, json, verifiedPractice, setupPracticeKit, type Account, type PracticeKit } from '../mandate-requests/test-kit';
import { hashProxyCode } from './code';
import { PROXY_NOTICE_VERSION, proxyContactNoticeLinesFor } from './texts';
import { withTx } from '../pg/database';
import { actAsError } from '../pg/route-test-kit';
import { Unauthenticated } from '../request-context';
import { filledManagementAnnexWithContent } from '../management-notice-fixtures';
import type { SignatureField } from '../types';
import { POST as postContactLink } from '@/app/api/proxy-requests/[id]/contact-link/route';
import { GET as getProxyOne } from '@/app/api/proxy-requests/[id]/route';
import { GET as getProxyList } from '@/app/api/proxy-requests/route';
import { listProxyRequests } from './repository';
import { GET as getContactView, POST as postContactFill } from '@/app/api/proxy-confirm/[code]/contact/route';
import { GET as getConfirmView } from '@/app/api/proxy-confirm/[code]/route';
import { jsonRequest } from '../mandate-requests/test-kit';
import { confirmRequest, createManagementDraft, proxyManagementDraft, proxyToAccepted, seedManager } from './proxy-management-kit';
import { confirmBody, codeCtx, createProxy, OWNER_CONTACT, idCtx, requestRow, shape } from './test-kit';

// MIL-265：代辦申請走委託管理時，合約送得出去。
// 屋主在確認頁自己填戶籍地址、通訊地址與聯絡電話。這三項沒有人能登入填寫，業者也不能代填。
// 確認時存在申請上，擬約與送簽前由平台帶入合約欄位（與本人登入填寫的同一個欄位 mandatorContact）。送簽前的檢查不變。
// 全程是真實的 route 與排程，不植入任何節點。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
const holder = vi.hoisted(() => ({ store: undefined as import('@/lib/file-store').FileStore | undefined }));
vi.mock('@/lib/file-store', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/file-store')>();
  return { ...original, getFileStore: (...args: Parameters<typeof original.getFileStore>) => holder.store ?? original.getFileStore(...args) };
});
let pk: PracticeKit;

beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  pk = await setupPracticeKit();
  holder.store = pk.store;
}, 60_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await pk.close();
});

let practice: Account;
beforeEach(async () => {
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-a@example.com');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const ctx = idCtx;
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

/** 業者擬約：指派人員、勾選委託範圍、填業者要填的欄位、補上簽署區域。委託人的三項不在這裡填。 */
async function practiceDrafts(contractId: string): Promise<void> {
  actAsAccount(practice, 'practice');
  const items = (await json(await getMandateItems(req('GET'), ctx(contractId)))).data.items as Array<{ propertyId: string }>;
  const unitId = items[0].propertyId;
  expect((await putMandateItems(req('PUT', { items: [{ propertyId: unitId, scopes: ['repair', 'handover'] }] }), ctx(contractId))).status).toBe(200);
  const preview = (await json(await getPractitioners(req('GET'), ctx(contractId)))).data;
  const seat = preview.options.seats.find((s: { ruleId: string }) => s.ruleId.endsWith('.practitioner'));
  const entity = seat.entities[0];
  const assigned = await putPractitioners(
    req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }] }),
    ctx(contractId),
  );
  expect({ status: assigned.status, body: assigned.status === 200 ? null : await assigned.clone().json() }).toEqual({ status: 200, body: null });
  const fields = {
    termStart: '2026-12-01',
    termEnd: '2027-11-30',
    feeMode: 'rent_percentage',
    feeValue: 8,
    mandatary: { representative: '陳代表', registeredAddress: '台北市信義區某路 2 號', phone: '0223456789' },
    manager: { mailingAddress: '台北市信義區某路 2 號', phone: '0223456789' },
    managementTerms: { feePeriodMonths: 1, feePayDay: 5, feePayMethods: ['other'], feeOtherNote: '現金給付', dunningDays: 7, optionalItems: [], reviewDays: 3 },
    units: { [unitId]: { lotNo: '示範段 1 地號', totalArea: 45.5, mainBuilding: '五層 45.5 平方公尺，用途住家', hasParking: false, hasEncumbrance: false, hasSeizure: false, range: 'whole' } },
    statusAnnex: filledManagementAnnexWithContent(),
  };
  expect((await putContract(req('PUT', { fields, signing_method: 'paper' }), ctx(contractId))).status).toBe(200);
  // 簽署區域：每個席位在本文有框，專任管理人員在附件頁也有框
  const pages = await withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, async (tx) => {
    const c = await loadContract(tx, contractId);
    return statusAnnexPageMap(c!, await loadMandateItems(tx, contractId));
  });
  const box = (slot: string, signer: SignatureField['signer'], page: number, n: number): SignatureField => ({ id: `${slot}-${page}-${n}`, signer, slot, page, x: 0.1 + n * 0.2, y: 0.8, w: 0.18, h: 0.08 });
  const signatureFields: SignatureField[] = [
    box('management.managed.party_a', 'party_a', pages!.signaturePage, 0),
    box('management.managed.practitioner', 'practitioner', pages!.signaturePage, 1),
    box('management.managed.party_b', 'party_b', pages!.signaturePage, 2),
    box('management.managed.practitioner', 'practitioner', pages!.statusAnnexPage!, 1),
  ];
  expect((await putContract(req('PUT', { signature_fields: signatureFields }), ctx(contractId))).status).toBe(200);
}

describe('代辦申請走委託管理：屋主在確認頁填三項，合約送簽通過', () => {
  it('屋主確認時填了三項：擬約後紙本送簽通過（送簽前的檢查不變）', async () => {
    const { contractId } = await proxyManagementDraft(pk, practice);
    await practiceDrafts(contractId);

    actAsAccount(practice, 'practice');
    const sent = await send(req('POST', { method: 'paper' }), ctx(contractId));
    expect({ status: sent.status, body: sent.status === 200 ? null : await sent.clone().json() }).toEqual({ status: 200, body: null });
    // 與本人登入填寫相同的欄位：fields.mandatorContact
    const after = (await json(await getContract(req('GET'), ctx(contractId)))).data;
    expect(after.status).not.toBe('draft');
    expect(after.fields.mandatorContact).toEqual(OWNER_CONTACT);
  }, 60_000);
});

describe('屋主確認時的三項', () => {
  it('委託管理申請沒帶三項：回 400，連結仍然有效，什麼都沒建立', async () => {
    const p = await createProxy(practice);
    const { mandatorContact: omitted, ...withoutContact } = confirmBody();
    expect(omitted).toBeDefined();
    const res = await confirmRequest(p.code, withoutContact);
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe('請填寫戶籍地址、通訊地址與聯絡電話');
    expect(await pk.registry('SELECT 1 FROM registry.proxy_owners')).toEqual([]);
    expect((await requestRow(pk, p.id)).proxy_confirmed_at).toBeNull();
    // 連結仍然有效，補上三項就能確認
    expect((await confirmRequest(p.code)).status).toBe(200);
    expect((await requestRow(pk, p.id)).proxy_owner_contact).toEqual(OWNER_CONTACT);
  });

  it('三項不合格：回 400，什麼都沒建立。規則與委託人本人登入填寫相同', async () => {
    const p = await createProxy(practice);
    for (const bad of [
      { ...OWNER_CONTACT, phone: 'abc' },
      { ...OWNER_CONTACT, registeredAddress: '   ' },
      { ...OWNER_CONTACT, mailingAddress: '路'.repeat(201) },
      { registeredAddress: OWNER_CONTACT.registeredAddress },
    ]) {
      expect((await confirmRequest(p.code, { ...confirmBody(), mandatorContact: bad })).status).toBe(400);
    }
    expect(await pk.registry('SELECT 1 FROM registry.proxy_owners')).toEqual([]);
  });

  it('前後空白去掉，多的鍵丟掉', async () => {
    const p = await createProxy(practice);
    const body = { ...confirmBody(), mandatorContact: { registeredAddress: '  戶籍  ', mailingAddress: ' 通訊 ', phone: ' 02-2345-6789 ', extra: 'x' } };
    expect((await confirmRequest(p.code, body)).status).toBe(200);
    expect((await requestRow(pk, p.id)).proxy_owner_contact).toEqual({ registeredAddress: '戶籍', mailingAddress: '通訊', phone: '02-2345-6789' });
  });

  it('住宅包租申請不蒐集三項：沒帶也能確認，帶了也丟掉', async () => {
    const a = await createProxy(practice, { body: { kind: 'master_lease' } });
    const { mandatorContact: omitted, ...withoutContact } = confirmBody();
    expect(omitted).toBeDefined();
    expect((await confirmRequest(a.code, withoutContact)).status).toBe(200);
    expect((await requestRow(pk, a.id)).proxy_owner_contact).toBeNull();
    const b = await createProxy(practice, { body: { kind: 'master_lease' } });
    expect((await confirmRequest(b.code)).status).toBe(200);
    expect((await requestRow(pk, b.id)).proxy_owner_contact).toBeNull();
  });

  it('業者讀申請只看到填了沒有，讀不到內容', async () => {
    const p = await createProxy(practice);
    expect((await confirmRequest(p.code)).status).toBe(200);
    actAsAccount(practice, 'practice');
    const detail = await json(await getProxyOne(jsonRequest('/x', 'GET') as never, idCtx(p.id)));
    expect(detail.data.owner_contact).toBe('filled');
    expect(JSON.stringify(detail)).not.toContain(OWNER_CONTACT.phone);
    expect(JSON.stringify(detail)).not.toContain(OWNER_CONTACT.registeredAddress);
  });
});

describe('業者不能代填', () => {
  it('業者存檔帶三項沒有用', async () => {
    const { contractId } = await proxyManagementDraft(pk, practice);
    actAsAccount(practice, 'practice');
    const tampered = { fields: { mandatorContact: { registeredAddress: '業者偷填', mailingAddress: '業者偷填', phone: '0000000' } } };
    expect((await putContract(req('PUT', tampered), ctx(contractId))).status).toBe(200);
    const stored = (await json(await getContract(req('GET'), ctx(contractId)))).data.fields;
    expect(stored.mandatorContact).toEqual(OWNER_CONTACT);
    // 資料庫裡的值沒有變
    const rows = await pk.registry<{ proxy_owner_contact: unknown }>(`SELECT proxy_owner_contact FROM registry.mandate_requests WHERE proxy_owner IS NOT NULL`);
    expect(rows[0].proxy_owner_contact).toEqual(OWNER_CONTACT);
  });
});

describe('已確認但缺三項的舊申請：業者請屋主補填', () => {
  /** 舊申請：確認時沒有三項。用 app_owner 把欄位清空，模擬 MIL-265 之前確認的申請。 */
  async function legacyConfirmed(options: { toDraft: boolean }) {
    const p = await createProxy(practice);
    expect((await confirmRequest(p.code)).status).toBe(200);
    await pk.registry(`UPDATE registry.mandate_requests SET proxy_owner_contact = NULL WHERE id = $1`, [p.id]);
    if (!options.toDraft) return { p, contractId: null as string | null };
    await proxyToAccepted(pk, practice, p);
    const draft = await createManagementDraft(practice, p.id);
    return { p, contractId: draft.contractId as string | null };
  }
  const issue = async (id: string, account: Account = practice) => {
    actAsAccount(account, 'practice');
    return postContactLink(jsonRequest('/x', 'POST') as never, idCtx(id));
  };
  const codeOf = async (res: Response) => ((await json(res)).data.link_path as string).replace('/proxy-confirm/', '');
  const viewContact = (code: string) => getContactView(new Request(`http://localhost/api/proxy-confirm/${code}/contact`) as never, codeCtx(code));
  // 補填時屋主讀過新增的告知（第三版）並同意：本文帶告知版本加三項
  const fill = (code: string, body: unknown = { noticeVersion: PROXY_NOTICE_VERSION, ...OWNER_CONTACT }) =>
    postContactFill(
      new Request(`http://localhost/api/proxy-confirm/${code}/contact`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }) as never,
      codeCtx(code),
    );
  const statusOf = async (id: string) => {
    actAsAccount(practice, 'practice');
    return (await json(await getProxyOne(jsonRequest('/x', 'GET') as never, idCtx(id)))).data.owner_contact as string;
  };

  it('業者看到缺三項、產生補填連結，屋主只填三項，合約草稿帶入，送簽通過', async () => {
    const { p, contractId } = await legacyConfirmed({ toDraft: true });
    expect(await statusOf(p.id)).toBe('missing');
    // 草稿還沒有三項
    actAsAccount(practice, 'practice');
    expect((await json(await getContract(req('GET'), ctx(contractId!)))).data.fields.mandatorContact).toBeUndefined();

    const issued = await issue(p.id);
    expect(issued.status).toBe(201);
    const code = await codeOf(issued);
    // 補填頁：不回已填的三項，不回核對狀態
    const view = await viewContact(code);
    expect(view.status).toBe(200);
    const viewData = (await json(view)).data;
    expect(Object.keys(viewData).sort()).toEqual(['consent_sentence', 'kind', 'kind_label', 'notice', 'owner_name', 'practice', 'property_address']);
    // 先顯示新增的告知：第三版，含蒐集的目的、資料的類別與利用的對象
    expect(viewData.notice).toEqual({ version: 'proxy-notice-v3', lines: proxyContactNoticeLinesFor(viewData.practice.name) });
    expect(viewData.notice.lines.join('')).toContain('蒐集的目的');
    expect(viewData.notice.lines.join('')).toContain('資料的類別');
    expect(viewData.notice.lines.join('')).toContain('利用的對象');
    expect(viewData.consent_sentence).toContain('同意');
    // 確認頁讀這個碼回 404：補填連結不能當確認連結
    expect((await getConfirmView(new Request('http://localhost/x') as never, codeCtx(code))).status).toBe(404);

    expect((await fill(code)).status).toBe(200);
    expect(await statusOf(p.id)).toBe('filled');
    // 連結只能用一次
    expect((await fill(code)).status).toBe(404);
    expect((await viewContact(code)).status).toBe(404);

    // 業者讀草稿就看得到，不必先存檔，擬約後送簽通過
    actAsAccount(practice, 'practice');
    expect((await json(await getContract(req('GET'), ctx(contractId!)))).data.fields.mandatorContact).toEqual(OWNER_CONTACT);
    await practiceDrafts(contractId!);
    const sent = await send(req('POST', { method: 'paper' }), ctx(contractId!));
    expect({ status: sent.status, body: sent.status === 200 ? null : await sent.clone().json() }).toEqual({ status: 200, body: null });
  }, 60_000);

  it('還沒補填時送簽被擋，原因碼不變', async () => {
    const { contractId } = await legacyConfirmed({ toDraft: true });
    await practiceDrafts(contractId!);
    actAsAccount(practice, 'practice');
    const blocked = await send(req('POST', { method: 'paper' }), ctx(contractId!));
    expect(blocked.status).toBe(400);
    expect((await json(blocked)).code).toBe('mandator_contact_required');
  }, 60_000);

  it('補填的三項不合格回 400，連結仍然有效', async () => {
    const { p } = await legacyConfirmed({ toDraft: false });
    const code = await codeOf(await issue(p.id));
    expect((await fill(code, { noticeVersion: PROXY_NOTICE_VERSION, ...OWNER_CONTACT, phone: 'x' })).status).toBe(400);
    expect((await fill(code, 'not json')).status).toBe(400);
    expect((await viewContact(code)).status).toBe(200);
    expect((await fill(code)).status).toBe(200);
  });

  it('再產生一次補填連結，舊的立刻無效', async () => {
    const { p } = await legacyConfirmed({ toDraft: false });
    const first = await codeOf(await issue(p.id));
    const second = await codeOf(await issue(p.id));
    expect((await viewContact(first)).status).toBe(404);
    expect((await viewContact(second)).status).toBe(200);
  });

  it('補填時記錄屋主對第三版的同意（版本與時間），先於三項寫入', async () => {
    const { p } = await legacyConfirmed({ toDraft: false });
    // 屋主確認時同意的是確認當時的版本，補填前沒有補填的同意紀錄
    const before = await requestRow(pk, p.id);
    expect(before.proxy_contact_notice_version).toBeNull();
    expect(before.proxy_contact_notice_at).toBeNull();
    const code = await codeOf(await issue(p.id));
    expect((await fill(code)).status).toBe(200);
    const after = await requestRow(pk, p.id);
    expect(after.proxy_contact_notice_version).toBe('proxy-notice-v3');
    expect(after.proxy_contact_notice_at).not.toBeNull();
    expect(after.proxy_owner_contact).toEqual(OWNER_CONTACT);
    // 確認時記的版本不被改動
    expect(after.proxy_notice_version).toBe(before.proxy_notice_version);
  });

  it('補填沒帶告知版本回 400，帶舊版（v2）回 409，兩者都與碼是否有效無關，連結仍然有效', async () => {
    const { p } = await legacyConfirmed({ toDraft: false });
    const code = await codeOf(await issue(p.id));
    expect((await fill(code, OWNER_CONTACT)).status).toBe(400);
    const stale = await fill(code, { noticeVersion: 'proxy-notice-v2', ...OWNER_CONTACT });
    expect(stale.status).toBe(409);
    expect((await json(stale)).code).toBe('notice_stale');
    // 無效的碼同樣先回 400 與 409，不洩漏碼的狀態
    expect((await fill('short', OWNER_CONTACT)).status).toBe(400);
    expect((await fill('short', { noticeVersion: 'proxy-notice-v2', ...OWNER_CONTACT })).status).toBe(409);
    expect((await requestRow(pk, p.id)).proxy_owner_contact).toBeNull();
    expect((await viewContact(code)).status).toBe(200);
  });

  it('沒有登入資料時讀取與送出照常執行（#1687）：不發 cookie、只回固定欄位、標頭與確認連結相同', async () => {
    const { p } = await legacyConfirmed({ toDraft: false });
    const code = await codeOf(await issue(p.id));
    // 屋主沒有帳號：之後 requestContext() 一律丟 Unauthenticated，route 不得依賴它
    actAsError(new Unauthenticated());
    const confirmView = await getConfirmView(new Request('http://localhost/x') as never, codeCtx('short'));
    const view = await viewContact(code);
    expect(view.status).toBe(200);
    expect(view.headers.get('set-cookie')).toBeNull();
    expect(Object.keys((await json(view)).data).sort()).toEqual(['consent_sentence', 'kind', 'kind_label', 'notice', 'owner_name', 'practice', 'property_address']);
    const filled = await fill(code);
    expect(filled.status).toBe(200);
    expect(filled.headers.get('set-cookie')).toBeNull();
    expect(await json(filled)).toEqual({ data: { outcome: 'filled' } });
    // 標頭與確認連結的回應相同（不快取、不送 Referer、不讓搜尋引擎收錄）
    for (const res of [view, filled]) {
      for (const h of ['cache-control', 'referrer-policy', 'x-robots-tag']) expect(res.headers.get(h), h).toBe(confirmView.headers.get(h));
    }
    // 送出成功後連結失效，之後的回應與確認連結的無效回應逐位元相同
    const baseline = await shape(confirmView);
    expect(await shape(await viewContact(code))).toEqual(baseline);
    expect(await shape(await fill(code))).toEqual(baseline);
  });

  it('無效的碼回應與確認連結的無效回應逐位元相同', async () => {
    const { p } = await legacyConfirmed({ toDraft: false });
    const code = await codeOf(await issue(p.id));
    await fill(code);
    const baseline = await shape(await getConfirmView(new Request('http://localhost/x') as never, codeCtx('short')));
    expect(await shape(await viewContact('short'))).toEqual(baseline);
    expect(await shape(await viewContact(code))).toEqual(baseline);
    expect(await shape(await fill('short'))).toEqual(baseline);
    expect(await shape(await fill(code))).toEqual(baseline);
  });

  it('屋主還沒確認、別的業者、不存在的申請：不能產生補填連結', async () => {
    const waiting = await createProxy(practice);
    expect((await issue(waiting.id)).status).toBe(409);
    const other = await verifiedPractice(pk, 'practice-b@example.com');
    const { p } = await legacyConfirmed({ toDraft: false });
    expect((await issue(p.id, other)).status).toBe(404);
    expect((await issue('01ARZ3NDEKTSV4RRFFQ69G5FAV')).status).toBe(404);
    expect(await statusOf(waiting.id)).toBe('awaiting');
  });

  it('合約已送出之後不能再補填', async () => {
    const { p, contractId } = await legacyConfirmed({ toDraft: true });
    const code = await codeOf(await issue(p.id));
    expect((await fill(code)).status).toBe(200);
    await practiceDrafts(contractId!);
    actAsAccount(practice, 'practice');
    expect((await send(req('POST', { method: 'paper' }), ctx(contractId!))).status).toBe(200);
    expect((await issue(p.id)).status).toBe(409);
  }, 60_000);

  it('稽核事件寫在業者的鏈，不放三項與碼', async () => {
    const { p } = await legacyConfirmed({ toDraft: false });
    const code = await codeOf(await issue(p.id));
    await fill(code);
    const events = await withTx({ kind: 'org', orgId: practice.orgId }, (tx) =>
      tx.query<{ action: string; payload: unknown }>(`SELECT action, payload FROM audit.events WHERE action LIKE 'request.proxy_contact_%' ORDER BY seq`),
    );
    expect(events.rows.map((r) => r.action)).toEqual(['request.proxy_contact_link_issue', 'request.proxy_contact_fill']);
    // 填寫的事件只記告知版本
    expect(events.rows[1].payload).toEqual({ notice_version: 'proxy-notice-v3' });
    expect(JSON.stringify(events.rows)).not.toContain(OWNER_CONTACT.phone);
    expect(JSON.stringify(events.rows)).not.toContain(hashProxyCode(code));
  });
});

describe('申請走到終點時清掉三項（MIL-265）', () => {
  const contactOf = async (id: string) => (await requestRow(pk, id)).proxy_owner_contact;

  it('已收回、已否認：三項與補填期限清掉，補填連結失效', async () => {
    for (const closed of [
      `status = 'withdrawn', submitted_at = now(), withdrawn_at = now()`,
      `status = 'declined', submitted_at = now(), closed_at = now(), closed_by = 'practice'`,
    ]) {
      const p = await createProxy(practice);
      expect((await confirmRequest(p.code)).status).toBe(200);
      expect(await contactOf(p.id)).toEqual(OWNER_CONTACT);
      await pk.registry(`UPDATE registry.mandate_requests SET ${closed} WHERE id = $1`, [p.id]);
      expect(await contactOf(p.id)).toBeNull();
    }
  });

  it('已結束、已完成：三項清掉，補填同意的紀錄留著', async () => {
    const p = await createProxy(practice);
    expect((await confirmRequest(p.code)).status).toBe(200);
    await pk.registry(`UPDATE registry.mandate_requests SET proxy_contact_notice_version = 'proxy-notice-v3', proxy_contact_notice_at = now() WHERE id = $1`, [p.id]);
    const manager = await seedManager(pk, practice);
    await pk.registry(
      `UPDATE registry.mandate_requests SET status = 'ended', submitted_at = now(), accepted_at = now(), manager_employment_id = $2, closed_at = now(), closed_by = 'practice' WHERE id = $1`,
      [p.id, manager],
    );
    const row = await requestRow(pk, p.id);
    expect(row.proxy_owner_contact).toBeNull();
    expect(row.proxy_contact_notice_version).toBe('proxy-notice-v3');
  });

  it('合約全員簽完、申請完成：三項清掉，合約自己有一份', async () => {
    const { p, contractId } = await proxyManagementDraft(pk, practice);
    expect(await contactOf(p.id)).toEqual(OWNER_CONTACT);
    await practiceDrafts(contractId);
    actAsAccount(practice, 'practice');
    expect((await send(req('POST', { method: 'paper' }), ctx(contractId))).status).toBe(200);
    // 申請完成由簽署流程的資料庫函式轉換。這裡直接轉成已完成，驗證觸發器
    await pk.registry(`UPDATE registry.mandate_requests SET status = 'completed' WHERE id = $1`, [p.id]);
    expect(await contactOf(p.id)).toBeNull();
    actAsAccount(practice, 'practice');
    expect((await json(await getContract(req('GET'), ctx(contractId)))).data.fields.mandatorContact).toEqual(OWNER_CONTACT);
  }, 60_000);

  it('還在進行的申請不受影響', async () => {
    const p = await createProxy(practice);
    expect((await confirmRequest(p.code)).status).toBe(200);
    await pk.registry(`UPDATE registry.mandate_requests SET status = 'pending_practice', submitted_at = now() WHERE id = $1`, [p.id]);
    expect(await contactOf(p.id)).toEqual(OWNER_CONTACT);
  });
});

describe('申請列表帶屋主填三項的狀態（#1579）', () => {
  const list = async () => {
    actAsAccount(practice, 'practice');
    return (await json(await getProxyList())).data as Array<{ id: string; owner_contact?: string }>;
  };
  /** 舊申請：確認後把三項清空。 */
  const legacy = async (): Promise<string> => {
    const p = await createProxy(practice);
    expect((await confirmRequest(p.code)).status).toBe(200);
    await pk.registry(`UPDATE registry.mandate_requests SET proxy_owner_contact = NULL WHERE id = $1`, [p.id]);
    return p.id;
  };

  it('列表每一筆都有狀態，與單筆讀取一致：缺、已填、還沒確認、不需要', async () => {
    const missing = await legacy();
    const filled = await createProxy(practice);
    expect((await confirmRequest(filled.code)).status).toBe(200);
    const awaiting = await createProxy(practice);
    const notNeeded = await createProxy(practice, { body: { kind: 'master_lease' } });

    const rows = await list();
    const byId = new Map(rows.map((r) => [r.id, r.owner_contact]));
    expect(byId.get(missing)).toBe('missing');
    expect(byId.get(filled.id)).toBe('filled');
    expect(byId.get(awaiting.id)).toBe('awaiting');
    expect(byId.get(notNeeded.id)).toBe('not_needed');
    for (const r of rows) {
      const single = (await json(await getProxyOne(jsonRequest('/x', 'GET') as never, idCtx(r.id)))).data.owner_contact;
      expect(r.owner_contact, r.id).toBe(single);
    }
  });

  it('列表的查詢次數不隨筆數增加', async () => {
    const countQueries = async (): Promise<number> => {
      let n = 0;
      await withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, async (tx) => {
        const counted = new Proxy(tx, {
          get: (target, prop, receiver) => {
            const value = Reflect.get(target, prop, receiver);
            if (prop !== 'query') return value;
            return (...args: unknown[]) => {
              n++;
              return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
          },
        });
        const rows = await listProxyRequests(counted, new Date());
        expect(rows.length).toBeGreaterThan(0);
      });
      return n;
    };

    await legacy();
    const withOne = await countQueries();
    for (let i = 0; i < 4; i++) await legacy();
    const withFive = await countQueries();
    expect(withFive).toBe(withOne);
    expect(withOne).toBe(1);
  }, 60_000);
});
