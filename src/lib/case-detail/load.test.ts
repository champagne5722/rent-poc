import { SET_MEMBER_NAME_SQL } from '../pg/test-parties';
import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ATTACH_CONTRACT_SQL, LINK_CASE_SQL } from '../case-store/link-sql';
import { pgliteDriver } from '../pg/drivers';
import { joinOrg } from '../pg/route-test-kit';
import { asRole, createTestDb, markCaseSourcedOn, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { loadLeasingAuthorityFacts } from '../ownership/send-facts';
import { setDraftSigningMethod } from '../contracts';
import { moveDocument, saveDocumentDraft } from '../case-documents/repository';
import { insertSignTask } from '../signing-module/sign-task-store';
import { readCaseDetail } from './load';

// 出租權源的事實由 ownership/send-facts 讀（送簽用同一份）。這裡換成可控制的替身：預設沒有事實（沒有要擋的），個別測試改成節點已失效。
// 合約欄位填寫的檢查不是這裡要測的：視為填齊，項目的狀態才由當事人與權源決定
vi.mock('../contract-types', async (original) => ({ ...(await original<typeof import('../contract-types')>()), missingFieldsForSendOf: () => [] }));
vi.mock('../ownership/send-facts', () => ({ loadLeasingAuthorityFacts: vi.fn(async () => undefined) }));
// 屋主的契約姓名（#1286）也是送簽的條件，判斷在 contracts/owner-name（有自己的測試）。這裡視為有核對過的姓名
vi.mock('../contracts/owner-name', async (original) => ({
  ...(await original<typeof import('../contracts/owner-name')>()),
  resolveContractOwnerName: vi.fn(async () => ({ ok: true, name: '王大明' })),
}));

// 新版案件詳情的資料庫讀取（#913）。以 app_rw 讀，RLS 生效：主辦組織看得到全部，別的組織看不到，案件成員只看到概況。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
let orgA: string;
let orgB: string;
const NOW = new Date();

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());
beforeEach(async () => {
  vi.mocked(loadLeasingAuthorityFacts).mockReset().mockResolvedValue(undefined);
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  [orgA, orgB] = [newUlid(), newUlid()];
  await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲管理公司'), ($2, '乙管理公司')`, [orgA, orgB]));
});

const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);
const inB = <T>(fn: (tx: OrgTx) => Promise<T>, partyId?: string) => withTx({ kind: 'org', orgId: orgB, ...(partyId ? { partyId } : {}) }, fn);

async function unit(tx: OrgTx): Promise<string> {
  const id = newUlid();
  await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), id, '臺北市大安區測試路 1 號']);
  return id;
}

async function newCase(tx: OrgTx, caseKind: string, extra: { state?: string; unitId?: string; businessType?: string; title?: string } = {}): Promise<string> {
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6)`,
    [id, caseKind, extra.state ?? 'draft', caseKind === 'lease' ? (extra.businessType ?? 'self_managed') : null, extra.title ?? '臺北市大安區測試路 1 號', extra.unitId ?? null],
  );
  return id;
}

async function contract(tx: OrgTx, caseId: string, type: string, status = 'draft'): Promise<string> {
  const id = newUlid();
  await tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields, case_id) VALUES ($1, current_setting('app.org_id', true), $2, '{}'::jsonb, '[]'::jsonb, $3)`, [id, type, caseId]);
  await tx.query(ATTACH_CONTRACT_SQL, [caseId, id]);
  if (status !== 'draft') await tx.query(`UPDATE org.contracts SET status = $2 WHERE id = $1`, [id, status]);
  return id;
}

describe('主辦組織讀自己的案件', () => {
  it('草稿租賃案件：標題、主辦、狀態與契約項目，契約項目連到真實的合約編號', async () => {
    const { caseId, contractId } = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx) });
      return { caseId, contractId: await contract(tx, caseId, 'lease') };
    });
    const view = await inA((tx) => readCaseDetail(tx, { caseId, now: NOW }));
    expect(view).not.toBeNull();
    expect(view).toMatchObject({ id: caseId, title: '臺北市大安區測試路 1 號', caseName: '租賃案件', host: '甲管理公司', state: 'draft', stateLabel: '草稿', scope: 'host' });
    const item = view!.signingItems.find((i) => i.requirementKey === 'lease.contract');
    expect(item).toMatchObject({ title: '住宅租賃契約書', required: true, status: 'todo', documentId: contractId });
    expect(view!.facts.map((f) => f.label)).toEqual(expect.arrayContaining(['狀態', '步驟', '案件種類', '物件', '主辦', '到簽約的進度', '建立時間']));
  });

  it('合約送簽之後：契約項目是簽署中，案件進度仍照事實推導', async () => {
    const { caseId } = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx), state: 'signing' });
      await contract(tx, caseId, 'lease', 'awaiting_tenant');
      return { caseId };
    });
    const view = await inA((tx) => readCaseDetail(tx, { caseId, now: NOW }));
    expect(view!.state).toBe('signing');
    expect(view!.signingItems.find((i) => i.requirementKey === 'lease.contract')).toMatchObject({ status: 'signing', statusLabel: '簽署中' });
    expect(view!.progress).toEqual({ done: 0, total: 1 });
  });

  it('代管租賃案件連到同一組織的委託管理案件：前提寫出案件名稱、狀態與連結，沒生效時契約項目被擋住', async () => {
    const { caseId, mandateId } = await inA(async (tx) => {
      const unitId = await unit(tx);
      const mandateId = await newCase(tx, 'management', { unitId, title: '委託管理' });
      const caseId = await newCase(tx, 'lease', { unitId, businessType: 'managed' });
      await contract(tx, caseId, 'lease');
      await tx.query(LINK_CASE_SQL, [caseId, 'managed_under', mandateId]);
      return { caseId, mandateId };
    });
    const view = await inA((tx) => readCaseDetail(tx, { caseId, now: NOW }));
    expect(view!.prerequisites).toEqual([{ own: true, caseName: '委託管理案件', effective: false, stateLabel: '草稿', caseId: mandateId }]);
    expect(view!.nextStep).toMatchObject({ headline: '等委託管理案件生效', tone: 'warning' });
    expect(view!.signingItems.find((i) => i.requirementKey === 'lease.contract')).toMatchObject({ status: 'blocked' });
  });

  it('代管租賃案件還沒連到委託管理案件：寫出還缺哪一種前提', async () => {
    const caseId = await inA(async (tx) => newCase(tx, 'lease', { unitId: await unit(tx), businessType: 'managed' }));
    const view = await inA((tx) => readCaseDetail(tx, { caseId, now: NOW }));
    expect(view!.prerequisites).toEqual([{ own: true, caseName: '委託管理案件', effective: false, stateLabel: '還沒有連結前提案件', caseId: null }]);
  });

  it('前提案件屬於別家業者時，只寫生效與否，沒有狀態與連結', async () => {
    const { caseId } = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx) });
      await contract(tx, caseId, 'lease');
      return { caseId };
    });
    // 仲介成交的前提案件在經紀業者（乙組織）：只由平台寫入，所以用資料庫擁有者的身分寫
    const otherId = await inB(async (tx) => newCase(tx, 'letting_mandate', { title: '乙的委託租賃' }));
    await asRole(db, 'app_owner', async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
      await db.query(`INSERT INTO org.case_links (id, org_id, case_id, kind, prerequisite_case_id) VALUES ($1, $2, $3, 'brokered_under', $4)`, [newUlid(), orgA, caseId, otherId]);
    });
    const view = await inA((tx) => readCaseDetail(tx, { caseId, now: NOW }));
    expect(view!.prerequisites).toEqual([{ own: false, caseName: '委託租賃案件', effective: false }]);
    expect(JSON.stringify(view)).not.toContain('乙的委託租賃');
    expect(view!.nextStep.headline).toBe('等委託租賃案件（別家業者）生效');
  });
});

describe('出租權源的核對', () => {
  it('建案之後節點失效：步驟停在確認當事人，契約項目被擋住，和送簽用同一套判斷', async () => {
    const caseId = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx) });
      await contract(tx, caseId, 'lease');
      // 出租人與承租人都已填好，確認當事人只差出租權源
      for (const [relation, email] of [['lessor', 'lessor@example.com'], ['lessee', 'lessee@example.com']]) {
        const partyId = newUlid();
        await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, email, relation]);
        await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, current_setting('app.org_id', true), $2, $3, $4)`, [newUlid(), caseId, partyId, relation]);
      }
      return caseId;
    });
    // 契約全文已交付，審閱期已滿（交付日只能由有請求者的脈絡記錄）
    await inA((tx) => tx.query(`UPDATE org.contracts SET signing_method = 'online' WHERE case_id = $1`, [caseId]));
    const requester = (await inA((tx) => tx.query<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1 LIMIT 1`, [caseId]))).rows[0].party_id;
    await withTx({ kind: 'org', orgId: orgA, partyId: requester }, (tx) => tx.query(`UPDATE org.contracts SET review_delivered_on = '2026-12-01' WHERE case_id = $1`, [caseId]));
    const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW })))!;
    expect(view.step).toBe('documents');
    expect(view.signingItems.find((i) => i.requirementKey === 'lease.contract')).toMatchObject({ status: 'ready' });

    // 節點改成已失效：送簽前提不過
    vi.mocked(loadLeasingAuthorityFacts).mockResolvedValue({ rentalUnitId: 'u', primaryAuthority: null, propertyNotVerified: true, hasPendingSuspectedDuplicate: false });
    const lapsed = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW })))!;
    expect(lapsed.step).toBe('parties');
    expect(lapsed.signingItems.find((i) => i.requirementKey === 'lease.contract')).toMatchObject({ status: 'blocked', next: '先確認當事人' });
  });

  describe('欄位齊、當事人已確認、交付日已滿三日時，依簽署方式決定能不能送簽（#1137）', () => {
    const setup = async (method: 'online' | 'paper' | null) => {
      const caseId = await inA(async (tx) => {
        const caseId = await newCase(tx, 'lease', { unitId: await unit(tx) });
        const contractId = await contract(tx, caseId, 'lease');
        if (method) await setDraftSigningMethod(tx, contractId, method);
        for (const relation of ['lessor', 'lessee']) {
          const email = `${relation}-${newUlid().toLowerCase()}@example.com`;
          const partyId = newUlid();
          await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, email, relation]);
          await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, current_setting('app.org_id', true), $2, $3, $4)`, [newUlid(), caseId, partyId, relation]);
        }
        return caseId;
      });
      const requester = (await inA((tx) => tx.query<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1 LIMIT 1`, [caseId]))).rows[0].party_id;
      await withTx({ kind: 'org', orgId: orgA, partyId: requester }, (tx) => tx.query(`UPDATE org.contracts SET review_delivered_on = '2026-12-01' WHERE case_id = $1`, [caseId]));
      const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW, can: { contractActions: async () => ({ canWrite: true, canVoid: true, canSign: true, canRefetch: false }) } })))!;
      return { view, item: view.signingItems.find((i) => i.requirementKey === 'lease.contract')! };
    };

    it('還沒選簽署方式：合約項目不是待送簽，下一步不寫「可以送簽」，和同頁的缺項一致', async () => {
      const { view, item } = await setup(null);
      expect(item.status).not.toBe('ready');
      expect(item.next).not.toBe('可以送簽');
      expect(view.nextStep.headline).not.toContain('可以送簽');
      expect(view.mainAction!.sendPlan!.blockers[0]).toBe('選簽署方式');
      expect(view.mainAction).toMatchObject({ keys: [], primary: null });
    });

    it('選了線上或紙本：維持待送簽，缺項是空的', async () => {
      for (const method of ['online', 'paper'] as const) {
        const { view, item } = await setup(method);
        expect(item, method).toMatchObject({ status: 'ready', next: '可以送簽' });
        expect(view.mainAction!.sendPlan!.blockers, method).not.toContain('選簽署方式');
      }
    });
  });

  it('案件還沒有合約時，視為還沒確認', async () => {
    const caseId = await inA(async (tx) => newCase(tx, 'lease', { unitId: await unit(tx) }));
    const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW })))!;
    expect(view.step).toBe('parties');
  });
});

describe('期限的依據（#900）', () => {
  const deliver = async (caseId: string, on: string) => {
    const requester = (await inA((tx) => tx.query<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1 LIMIT 1`, [caseId]))).rows[0].party_id;
    await withTx({ kind: 'org', orgId: orgA, partyId: requester }, (tx) => tx.query(`UPDATE org.contracts SET review_delivered_on = $2 WHERE case_id = $1`, [caseId, on]));
  };
  const withMember = async (tx: OrgTx, caseId: string) => {
    const partyId = newUlid();
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'p@example.com', '王')`, [partyId]);
    await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, current_setting('app.org_id', true), $2, $3, 'lessee')`, [newUlid(), caseId, partyId]);
  };

  it('草稿案件的契約全文已交付：寫出可簽日、起算點與條文，和我的待辦同一套文字', async () => {
    const caseId = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx) });
      await contract(tx, caseId, 'lease');
      await withMember(tx, caseId);
      return caseId;
    });
    await deliver(caseId, '2026-12-01');
    const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: new Date('2026-12-18T04:00:00Z') })))!;
    expect(view.deadlines).toHaveLength(1);
    expect(view.deadlines[0]).toMatchObject({ dueLabel: '可簽日', dueDate: '2026-12-05', dueText: '已可簽' });
    expect(view.deadlines[0].basis.startPoint).toBe('契約全文交付日；可簽日是交付日加 4 日');
    expect(view.deadlines[0].basis.legalBasis).toContain('消費者保護法第 11-1 條');
  });

  it('還沒交付契約全文的案件沒有期限依據', async () => {
    const caseId = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx) });
      await contract(tx, caseId, 'lease');
      return caseId;
    });
    const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW })))!;
    expect(view.deadlines).toEqual([]);
  });
});

describe('簽署中的附件二（#969、#982）', () => {
  /** 包租案件的附件二：建好並送簽（簽署中）。 */
  async function consentInSigning(): Promise<{ caseId: string; documentId: string }> {
    return inA(async (tx) => {
      const caseId = await newCase(tx, 'master_lease', { unitId: await unit(tx), state: 'signing' });
      await contract(tx, caseId, 'master_lease', 'awaiting_tenant');
      const saved = await saveDocumentDraft(tx, caseId, 'sublease_consent', {});
      if (!saved.ok) throw new Error('附件二建不起來');
      await moveDocument(tx, saved.id, 'signing', NOW);
      return { caseId, documentId: saved.id };
    });
  }
  const consentItem = (view: NonNullable<Awaited<ReturnType<typeof readCaseDetail>>>) => [...view.signingItems, ...view.otherItems].find((i) => i.requirementKey === 'master_lease.sublease_consent');

  it('簽署中的附件二沒有模擬簽署用的欄位：畫面不提供模擬按鈕，測試改走 API（#982）', async () => {
    const { caseId } = await consentInSigning();
    const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW })))!;
    expect(consentItem(view)).toMatchObject({ status: 'signing' });
    expect(consentItem(view)).not.toHaveProperty('mockSignDocumentId');
  });
});

describe('文件項目列上的操作（#1047）', () => {
  const can = (canWrite: boolean) => ({ voidDocument: canWrite, contractActions: async () => ({ canWrite, canVoid: canWrite, canSign: canWrite, canRefetch: false }) });
  const CONSENT = 'master_lease.sublease_consent';
  /** 契約書已送簽，附件二另有一份處於指定狀態。 */
  async function consentCase(status: 'declined' | 'signing' | 'completed'): Promise<{ caseId: string; documentId: string }> {
    return inA(async (tx) => {
      const caseId = await newCase(tx, 'master_lease', { unitId: await unit(tx), state: 'signing' });
      await contract(tx, caseId, 'master_lease', 'awaiting_tenant');
      const saved = await saveDocumentDraft(tx, caseId, 'sublease_consent', {});
      if (!saved.ok) throw new Error('附件二建不起來');
      await moveDocument(tx, saved.id, 'signing', NOW);
      if (status !== 'signing') await moveDocument(tx, saved.id, status, NOW);
      return { caseId, documentId: saved.id };
    });
  }
  const read = (caseId: string, canWrite: boolean) => inA((tx) => readCaseDetail(tx, { caseId, now: NOW, can: can(canWrite) }));

  it('附件二被拒簽：有權限的人看到重送，內容有缺時停用並寫原因（和送簽 API 同一份檢查）', async () => {
    const { caseId } = await consentCase('declined');
    const action = (await read(caseId, true))?.documentActions?.[CONSENT];
    expect(action?.send).toMatchObject({ label: '重送附件二', enabled: false, disabledReason: '請先填包租契約書的立約日', documentName: '附件二 轉租同意確認書' });
    expect(action?.download).toBeNull();
  });

  it('沒有寫入權限：沒有重送', async () => {
    const { caseId } = await consentCase('declined');
    expect((await read(caseId, false))?.documentActions?.[CONSENT]?.send).toBeNull();
  });

  it('附件二簽署中：沒有失敗，不出現重送', async () => {
    const { caseId } = await consentCase('signing');
    expect((await read(caseId, true))?.documentActions?.[CONSENT]?.send).toBeNull();
  });

  it('附件二已完成：有下載，沒有重送；沒有寫入權限也能下載', async () => {
    const { caseId, documentId } = await consentCase('completed');
    for (const canWrite of [true, false]) {
      const action = (await read(caseId, canWrite))?.documentActions?.[CONSENT];
      expect(action?.send).toBeNull();
      expect(action?.download).toEqual({ documentId, label: '下載附件二' });
    }
  });

  it('附件二簽署中：有權限的人看到撤回，確認視窗用的名稱與已通知的對象來自簽署任務（#1084）', async () => {
    const { caseId, documentId } = await consentCase('signing');
    await inA((tx) =>
      insertSignTask(tx, { provider: 'mock', taskRef: `ref-${documentId}`, subject: { type: 'sublease_consent', id: documentId }, signers: [{ role: 'party_a', name: '陳大明', email: 'a@example.com' }] }),
    );
    const action = (await read(caseId, true))?.documentActions?.[CONSENT];
    expect(action?.withdraw).toEqual({ label: '撤回', documentId, documentName: '附件二 轉租同意確認書', notified: [{ role: '出租人', name: '陳大明', signed: false }] });
    expect((await read(caseId, false))?.documentActions?.[CONSENT]?.withdraw).toBeNull();
  });

  it('附件二被拒簽或已完成：沒有撤回（撤回只給簽署中）', async () => {
    for (const status of ['declined', 'completed'] as const) {
      const { caseId } = await consentCase(status);
      expect((await read(caseId, true))?.documentActions?.[CONSENT]?.withdraw).toBeNull();
    }
  });

  it('別的組織的案件成員不帶這一區', async () => {
    const { caseId } = await consentCase('declined');
    const view = await inB((tx) => readCaseDetail(tx, { caseId, now: NOW, can: can(true) }));
    expect(view?.documentActions).toBeUndefined();
  });
});

describe('案件成員（#966）', () => {
  async function addMember(tx: OrgTx, caseId: string, relation: string, name: string, email: string): Promise<void> {
    const partyId = newUlid();
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, email, name]);
    // 姓名存在主辦組織自己的表：組織替成員填的姓名不寫進當事人，也不在成員列（migration 0611）
    const id = newUlid();
    await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, current_setting('app.org_id', true), $2, $3, $4)`, [id, caseId, partyId, relation]);
    await tx.query(SET_MEMBER_NAME_SQL, [id, name]);
  }

  it('主辦組織看得到成員的關係、姓名、email 與加入日；呼叫端說能加入時帶出旗標', async () => {
    const caseId = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx) });
      await addMember(tx, caseId, 'lessor', '王出租', 'lessor@example.com');
      await addMember(tx, caseId, 'lessee', '李承租', 'lessee@example.com');
      return caseId;
    });
    const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW, can: { addCoLessee: true } })))!;
    expect(view.members).toHaveLength(2);
    expect(view.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ relationLabel: '出租人', name: '王出租', email: 'lessor@example.com', active: true }),
        expect.objectContaining({ relationLabel: '承租人', name: '李承租', email: 'lessee@example.com', active: true }),
      ]),
    );
    expect(view.members![0].joinedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(view.canAddCoLessee).toBe(true);
  });

  it('主辦組織的成員列帶 partyId 與是否承租人，現場確認用；別的組織的成員不帶 partyId（#1040）', async () => {
    const partyId = newUlid();
    const caseId = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx) });
      await contract(tx, caseId, 'lease');
      await addMember(tx, caseId, 'lessor', '王出租', 'lessor2@example.com');
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'lessee2@example.com', 'lessee2')`, [partyId]);
      const memberId = newUlid();
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, current_setting('app.org_id', true), $2, $3, 'lessee')`, [memberId, caseId, partyId]);
      await tx.query(SET_MEMBER_NAME_SQL, [memberId, '李承租']);
      return caseId;
    });
    const host = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW })))!;
    expect(host.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: '李承租', partyId, tenant: true }),
        expect.objectContaining({ name: '王出租', tenant: false }),
      ]),
    );
    const member = (await inB((tx) => readCaseDetail(tx, { caseId, now: NOW }), partyId))!;
    expect(member.members).toEqual([expect.objectContaining({ name: 'lessee2', partyId: null, tenant: true })]);
    expect(host.businessType).toBeDefined();
  });

  it('呼叫端沒說能加入（沒有權限、不是租賃案件）：沒有加入的入口', async () => {
    const caseId = await inA(async (tx) => newCase(tx, 'lease', { unitId: await unit(tx) }));
    const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW })))!;
    expect(view.canAddCoLessee).toBe(false);
  });

  it('加入共同承租人的入口和 POST /api/cases/[id]/members 同一個條件：租賃、包租、轉租有，委託管理與委託租賃沒有', async () => {
    const got: Record<string, boolean | undefined> = {};
    for (const k of ['lease', 'master_lease', 'sublease', 'management', 'letting_mandate']) {
      const caseId = await inA(async (tx) => newCase(tx, k, { unitId: await unit(tx) }));
      got[k] = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW, can: { addCoLessee: true } })))!.canAddCoLessee;
    }
    expect(got).toEqual({ lease: true, master_lease: true, sublease: true, management: false, letting_mandate: false });
  });

  it('已結束的成員標已結束，不算有效成員', async () => {
    const caseId = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx) });
      const partyId = newUlid();
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'co@example.com', 'co')`, [partyId]);
      const memberId = newUlid();
      await tx.query(
        `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, current_setting('app.org_id', true), $2, $3, 'co_lessee', tstzrange(now() - interval '2 day', now() - interval '1 day'))`,
        [memberId, caseId, partyId],
      );
      await tx.query(SET_MEMBER_NAME_SQL, [memberId, '張共同']);
      return caseId;
    });
    const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW })))!;
    expect(view.members).toEqual([expect.objectContaining({ relationLabel: '共同承租人', name: '張共同', active: false })]);
  });

  it('別的組織的成員只看到關係與自己看得到的姓名，不給 email', async () => {
    const partyId = newUlid();
    const caseId = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx) });
      await contract(tx, caseId, 'lease');
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'lessee@example.com', 'lessee')`, [partyId]);
      const memberId = newUlid();
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, current_setting('app.org_id', true), $2, $3, 'lessee')`, [memberId, caseId, partyId]);
      await tx.query(SET_MEMBER_NAME_SQL, [memberId, '王承租']);
      return caseId;
    });
    const view = (await inB((tx) => readCaseDetail(tx, { caseId, now: NOW, can: { addCoLessee: true } }), partyId))!;
    // 自己那一列是自己的帳號名稱，不是主辦組織替他填的姓名（#1783）
    expect(view.members).toEqual([expect.objectContaining({ relationLabel: '承租人', name: 'lessee', email: null })]);
    expect(JSON.stringify(view)).not.toContain('王承租');
    expect(JSON.stringify(view)).not.toContain('lessee@example.com');
    expect(view.canAddCoLessee).toBe(false);
  });
});

describe('看不到的案件', () => {
  it('別的組織的案件、不存在的案件都是 null', async () => {
    const caseId = await inA(async (tx) => newCase(tx, 'lease', { unitId: await unit(tx) }));
    expect(await inB((tx) => readCaseDetail(tx, { caseId, now: NOW }))).toBeNull();
    expect(await inA((tx) => readCaseDetail(tx, { caseId: newUlid(), now: NOW }))).toBeNull();
  });

  it('別的組織的案件成員只看到概況：沒有文件項目與前提，標明範圍是成員', async () => {
    const partyId = newUlid();
    const caseId = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx) });
      await contract(tx, caseId, 'lease');
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'lessee@example.com', 'lessee')`, [partyId]);
      const memberId = newUlid();
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, current_setting('app.org_id', true), $2, $3, 'lessee')`, [memberId, caseId, partyId]);
      await tx.query(SET_MEMBER_NAME_SQL, [memberId, '王承租']);
      return caseId;
    });
    const view = await inB((tx) => readCaseDetail(tx, { caseId, now: NOW }), partyId);
    expect(view).toMatchObject({ id: caseId, host: '甲管理公司', scope: 'member', signingItems: [], otherItems: [], prerequisites: [], progress: { done: 0, total: 0 } });
    expect(view!.nextStep.headline).toContain('文件項目由主辦組織處理');
  });
});

describe('案件成員的合約文件區（#952）', () => {
  async function memberCase(caseKind: string, relation: string, statuses: string[]) {
    const partyId = newUlid();
    const caseId = await inA(async (tx) => {
      const caseId = await newCase(tx, caseKind, { unitId: await unit(tx), businessType: 'managed' });
      for (const status of statuses) await contract(tx, caseId, caseKind === 'master_lease' ? 'master_lease' : 'management', status);
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'm@example.com', '屋主')`, [partyId]);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, current_setting('app.org_id', true), $2, $3, $4)`, [newUlid(), caseId, partyId, relation]);
      return caseId;
    });
    if (caseKind === 'master_lease') {
      // 包租案件來自已接受的申請：出租人才是屋主本人。承租人那一列記的是業者的簽署人，要是主辦組織的成員才算數（migration 0610）
      await markCaseSourcedOn(db, caseId);
      if (relation === 'lessee') await joinOrg({ asOwner: (fn) => asRole(db, 'app_owner', () => fn(db)) }, orgA, partyId);
    }
    // 這位成員登入的是自己的組織
    await joinOrg({ asOwner: (fn) => asRole(db, 'app_owner', () => fn(db)) }, orgB, partyId);
    return { caseId, partyId };
  }

  it('包租案件的屋主：列出非草稿的合約，草稿不列', async () => {
    const { caseId, partyId } = await memberCase('master_lease', 'lessor', ['draft', 'awaiting_landlord']);
    const view = await inB((tx) => readCaseDetail(tx, { caseId, now: NOW }), partyId);
    expect(view!.scope).toBe('member');
    expect(view!.memberDocuments).toHaveLength(1);
    expect(view!.memberDocuments![0]).toMatchObject({ contractId: expect.any(String), title: '住宅包租契約' });
  });

  it('只有草稿合約時沒有連結', async () => {
    const { caseId, partyId } = await memberCase('master_lease', 'lessor', ['draft']);
    expect((await inB((tx) => readCaseDetail(tx, { caseId, now: NOW }), partyId))!.memberDocuments).toEqual([]);
  });

  it('得不到縮減檢視的成員（承租人）沒有連結', async () => {
    const { caseId, partyId } = await memberCase('master_lease', 'lessee', ['awaiting_landlord']);
    expect((await inB((tx) => readCaseDetail(tx, { caseId, now: NOW }), partyId))!.memberDocuments).toEqual([]);
  });

  it('主辦組織自己的詳情不帶這一區', async () => {
    const { caseId } = await memberCase('master_lease', 'lessor', ['awaiting_landlord']);
    expect((await inA((tx) => readCaseDetail(tx, { caseId, now: NOW })))!.memberDocuments).toBeUndefined();
  });
});

describe('案件詳情的主要動作（#945）', () => {
  const ALLOW = { canWrite: true, canVoid: true, canSign: true, canRefetch: false };
  const can = (perm = ALLOW) => ({ contractActions: async () => perm });
  const deliver = async (caseId: string, on: string) => {
    await inA(async (tx) => {
      const partyId = newUlid();
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'q@example.com', '王')`, [partyId]);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, current_setting('app.org_id', true), $2, $3, 'lessee')`, [newUlid(), caseId, partyId]);
      return partyId;
    });
    const requester = (await inA((tx) => tx.query<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1 LIMIT 1`, [caseId]))).rows[0].party_id;
    await withTx({ kind: 'org', orgId: orgA, partyId: requester }, (tx) => tx.query(`UPDATE org.contracts SET review_delivered_on = $2 WHERE case_id = $1`, [caseId, on]));
  };
  /** method 是 null 時是剛建立、還沒選簽署方式的草稿（#1137）。 */
  const draftCase = async (method: 'online' | 'paper' | null = 'online') => {
    const { caseId, contractId } = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx) });
      const contractId = await contract(tx, caseId, 'lease');
      if (method) await setDraftSigningMethod(tx, contractId, method);
      return { caseId, contractId };
    });
    // 自營租賃一定有出租人，他是主辦組織的成員。不在組織時送簽前檢查會擋（#1783）
    const lessor = newUlid();
    await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '王出租')`, [lessor, `${lessor.toLowerCase()}@example.com`]));
    await joinOrg({ asOwner: (fn) => asRole(db, 'app_owner', () => fn(db)) }, orgA, lessor);
    await inA((tx) => tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, current_setting('app.org_id', true), $2, $3, 'lessor')`, [newUlid(), caseId, lessor]));
    return { caseId, contractId };
  };

  it('草稿合約填齊、可簽日已到：主要動作是送簽，帶合約名稱與簽署順序，和文件頁同一份判斷', async () => {
    const { caseId, contractId } = await draftCase();
    // 每位簽署人都有簽名框，送簽前才沒有缺項（#950）。簽名框改動會清掉交付日，所以先放框再記錄交付日
    const boxes = [
      { id: 'a', signer: 'party_a', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 },
      { id: 'b', signer: 'party_b', page: 0, x: 0.1, y: 0.2, w: 0.2, h: 0.05 },
    ];
    await inA((tx) => tx.query(`UPDATE org.contracts SET signature_fields = $2::jsonb WHERE id = $1`, [contractId, JSON.stringify(boxes)]));
    await deliver(caseId, '2026-12-01');
    const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: new Date('2026-12-18T04:00:00Z'), can: can() })))!;
    expect(view.mainAction).toMatchObject({ contractId, documentName: '住宅租賃契約', keys: ['send'], primary: 'send' });
    expect(view.mainAction!.sendPlan?.blockers).toEqual([]);
    expect(view.mainAction!.sendPlan?.signers.map((s) => s.role)).toEqual(['承租人', '出租人']);
  });

  it('草稿合約還沒到可簽日：沒有送簽，列出還差哪一項', async () => {
    const { caseId } = await draftCase();
    await deliver(caseId, '2026-12-17');
    const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: new Date('2026-12-18T04:00:00Z'), can: can() })))!;
    expect(view.mainAction).toMatchObject({ keys: [], primary: null });
    expect(view.mainAction!.sendPlan?.blockers.join('|')).toContain('2026-12-21');
  });

  describe('送簽前還差：還沒選、線上、紙本（#1137）', () => {
    const planOf = async (method: 'online' | 'paper' | null) => {
      const { caseId, contractId } = await draftCase(method);
      const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: new Date('2026-12-18T04:00:00Z'), can: can() })))!;
      return { contractId, action: view.mainAction!, plan: view.mainAction!.sendPlan! };
    };
    const ONLINE_ONLY = /簽署區域|交付|審閱/;

    it('還沒選：第一項是選簽署方式，連到續編頁的簽署區；不列簽名框與交付日；沒有送簽', async () => {
      const { contractId, action, plan } = await planOf(null);
      expect(action).toMatchObject({ keys: [], primary: null });
      expect(plan.method).toBeNull();
      expect(plan.blockers[0]).toBe('選簽署方式');
      expect(plan.links?.[0]).toBe(`/contracts/${contractId}/edit#signature-area`);
      expect(plan.blockers.join('|')).not.toMatch(ONLINE_ONLY);
    });

    it('選了線上：沒有選簽署方式，列出簽名框與交付日', async () => {
      const { plan } = await planOf('online');
      expect(plan.method).toBe('online');
      expect(plan.blockers).not.toContain('選簽署方式');
      expect(plan.blockers.join('|')).toMatch(/簽署區域/);
      expect(plan.blockers.join('|')).toMatch(/交付/);
    });

    it('選了紙本：沒有選簽署方式，也不列簽名框與交付日', async () => {
      const { plan } = await planOf('paper');
      expect(plan.method).toBe('paper');
      expect(plan.blockers).not.toContain('選簽署方式');
      expect(plan.blockers.join('|')).not.toMatch(ONLINE_ONLY);
    });
  });

  it('簽署中的合約：只有撤回，沒有主要動作', async () => {
    const { caseId } = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx), state: 'signing' });
      await contract(tx, caseId, 'lease', 'awaiting_tenant');
      return { caseId };
    });
    const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW, can: can() })))!;
    expect(view.mainAction).toMatchObject({ keys: ['void'], primary: null });
    expect(view.mainAction!.sendPlan ?? null).toBeNull();
  });

  it('已撤回與已拒簽的合約：主要動作是複製為新草稿', async () => {
    for (const status of ['voided', 'declined']) {
      const { caseId } = await inA(async (tx) => {
        const caseId = await newCase(tx, 'lease', { unitId: await unit(tx), state: 'signing' });
        await contract(tx, caseId, 'lease', status);
        return { caseId };
      });
      const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW, can: can() })))!;
      expect(view.mainAction, status).toMatchObject({ keys: ['copy'], primary: 'copy' });
    }
  });

  it('案件已結束（下一步寫案件已結束）時不帶動作，不在結束的案件上複製出新草稿', async () => {
    const { caseId } = await inA(async (tx) => {
      const caseId = await newCase(tx, 'lease', { unitId: await unit(tx), state: 'closed' });
      await contract(tx, caseId, 'lease', 'voided');
      return { caseId };
    });
    const view = (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW, can: can() })))!;
    expect(view.mainAction).toBeUndefined();
  });

  it('沒有寫入權限，或呼叫端沒給權限判斷：不帶 mainAction，畫面不出現任何動作', async () => {
    const { caseId } = await draftCase();
    await deliver(caseId, '2026-12-01');
    const now = new Date('2026-12-18T04:00:00Z');
    expect((await inA((tx) => readCaseDetail(tx, { caseId, now, can: can({ ...ALLOW, canWrite: false }) })))!.mainAction).toBeUndefined();
    expect((await inA((tx) => readCaseDetail(tx, { caseId, now })))!.mainAction).toBeUndefined();
  });

  it('別的組織的案件成員（scope 是 member）沒有 mainAction，即使傳了權限判斷', async () => {
    const { caseId } = await draftCase();
    const view = await inB((tx) => readCaseDetail(tx, { caseId, now: NOW, can: can() }));
    expect(view === null || view.mainAction === undefined).toBe(true);
  });
});

describe('放棄案件的入口（#1049）', () => {
  const allow = { contractActions: async () => ({ canWrite: true, canVoid: true, canSign: true, canRefetch: false }), addCoLessee: true, brokering: true };
  const read = (caseId: string, abandon: boolean | undefined) => inA((tx) => readCaseDetail(tx, { caseId, now: NOW, can: { ...allow, ...(abandon === undefined ? {} : { abandon }) } }));

  it('草稿：呼叫端說能放棄時帶出入口，標明是草稿', async () => {
    const caseId = await inA(async (tx) => newCase(tx, 'lease', { unitId: await unit(tx) }));
    expect((await read(caseId, true))?.abandon).toEqual({ mode: 'abandon', draft: true });
  });

  it('沒有權限，或呼叫端沒說：不帶入口', async () => {
    const caseId = await inA(async (tx) => newCase(tx, 'lease', { unitId: await unit(tx) }));
    expect((await read(caseId, false))?.abandon).toBeUndefined();
    expect((await read(caseId, undefined))?.abandon).toBeUndefined();
  });

  it('簽署中，還有文件在簽：入口只說要先撤回送簽', async () => {
    const caseId = await inA(async (tx) => {
      const id = await newCase(tx, 'lease', { unitId: await unit(tx), state: 'signing' });
      await contract(tx, id, 'lease', 'awaiting_tenant');
      return id;
    });
    expect((await read(caseId, true))?.abandon).toEqual({ mode: 'withdraw_first' });
  });

  it('簽署中，沒有文件在簽（合約已被撤回）：能直接放棄，不是草稿', async () => {
    const caseId = await inA(async (tx) => {
      const id = await newCase(tx, 'lease', { unitId: await unit(tx), state: 'signing' });
      await contract(tx, id, 'lease', 'voided');
      return id;
    });
    expect((await read(caseId, true))?.abandon).toEqual({ mode: 'abandon', draft: false });
  });

  it('合約已簽完、附件二被拒簽：入口要求確認雙方已同意終止並填原因', async () => {
    const caseId = await inA(async (tx) => {
      const id = await newCase(tx, 'master_lease', { unitId: await unit(tx), state: 'signing' });
      await contract(tx, id, 'master_lease', 'completed');
      const saved = await saveDocumentDraft(tx, id, 'sublease_consent', {});
      if (!saved.ok) throw new Error('附件二建不起來');
      await moveDocument(tx, saved.id, 'signing', NOW);
      await moveDocument(tx, saved.id, 'declined', NOW);
      return id;
    });
    expect((await read(caseId, true))?.abandon).toEqual({ mode: 'abandon_completed' });
  });

  it('已放棄的案件：沒有入口，也沒有任何寫入操作（主要動作與文件列的送簽都不帶）', async () => {
    const caseId = await inA(async (tx) => {
      const id = await newCase(tx, 'master_lease', { unitId: await unit(tx), state: 'aborted' });
      await contract(tx, id, 'master_lease', 'declined');
      const saved = await saveDocumentDraft(tx, id, 'sublease_consent', {});
      if (!saved.ok) throw new Error('附件二建不起來');
      await moveDocument(tx, saved.id, 'signing', NOW);
      await moveDocument(tx, saved.id, 'declined', NOW);
      return id;
    });
    const view = (await read(caseId, true))!;
    // 呼叫端（server）依 case.abandon 授權判斷；已放棄時授權不過，所以這裡傳 false 才是真實情形，再確認其他操作也都沒有
    const closed = (await read(caseId, false))!;
    expect(closed.abandon).toBeUndefined();
    expect(closed.mainAction).toBeUndefined();
    expect(Object.values(closed.documentActions ?? {}).every((a) => a.send === null)).toBe(true);
    expect(view.mainAction).toBeUndefined();
  });

  it('別的組織的案件成員不帶入口', async () => {
    const caseId = await inA(async (tx) => newCase(tx, 'lease', { unitId: await unit(tx) }));
    const view = await inB((tx) => readCaseDetail(tx, { caseId, now: NOW, can: { ...allow, abandon: true } }));
    expect(view?.abandon).toBeUndefined();
  });
});

describe('委託的到期與終止（#1044）', () => {
  const read = (caseId: string, terminate: boolean | undefined) => inA((tx) => readCaseDetail(tx, { caseId, now: new Date('2027-01-20T04:00:00Z'), can: terminate === undefined ? {} : { terminate } }));
  const mandate = (kind: 'management' | 'letting_mandate', state: string) =>
    inA(async (tx) => {
      const id = await newCase(tx, kind, { unitId: await unit(tx) });
      // 委託期間在草稿時設定，之後才換狀態（離開草稿後迄日不得修改）
      await tx.query(`UPDATE org.cases SET term_start = '2026-02-01', term_end = '2027-01-31' WHERE id = $1`, [id]);
      await tx.query(`UPDATE org.cases SET state = $2 WHERE id = $1`, [id, state]);
      return id;
    });

  it('委託租賃生效中：帶終止入口與刊登下架，屬性欄寫到期日與剩幾天', async () => {
    const view = await read(await mandate('letting_mandate', 'active'), true);
    expect(view?.mandateEnd).toEqual({ phase: 'active', caseName: '委託租賃', delists: true, canTerminate: true });
    expect(view?.facts).toContainEqual({ label: '到期日', value: '2027-01-31（還有 11 天）' });
  });

  it('沒有權限，或呼叫端沒說：仍看得到到期日，但不給終止入口', async () => {
    const caseId = await mandate('management', 'active');
    expect((await read(caseId, false))?.mandateEnd).toMatchObject({ phase: 'active', canTerminate: false });
    expect((await read(caseId, undefined))?.mandateEnd).toMatchObject({ canTerminate: false });
  });

  it('已到期：顯示已到期，下一步寫委託已到期，沒有終止入口', async () => {
    const view = await read(await mandate('letting_mandate', 'expired'), true);
    expect(view?.mandateEnd).toMatchObject({ phase: 'expired', canTerminate: false });
    expect(view?.nextStep.headline).toBe('委託已到期，案件已結束');
    expect(view?.facts).toContainEqual({ label: '到期日', value: '2027-01-31（已到期）' });
  });

  it('已終止：沒有到期日，下一步寫委託已終止', async () => {
    const view = await read(await mandate('management', 'terminated'), true);
    expect(view?.mandateEnd).toMatchObject({ phase: 'terminated', canTerminate: false });
    expect(view?.nextStep.headline).toBe('委託已終止，案件已結束');
    expect(view?.facts.some((f) => f.label === '到期日')).toBe(false);
  });

  it('租賃案件沒有這一區', async () => {
    const caseId = await inA(async (tx) => newCase(tx, 'lease', { unitId: await unit(tx) }));
    expect((await read(caseId, true))?.mandateEnd).toBeUndefined();
  });
});
