// @vitest-environment node
import type { PGliteInterface } from '@electric-sql/pglite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import PrototypeTemplate from '@/components/reui/templates/PrototypeTemplate';
import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { readCaseDetail } from '@/lib/case-detail/load';
import type { CaseDetailView } from '@/lib/case-detail/view';
import type { CaseState } from '@/lib/case-model';
import { setDraftSigningMethod } from '@/lib/contracts';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { caseDetailBlocks } from '@/lib/design-system/prototype-case-detail';
import { PROTOTYPE_MARK, prototypeShell } from '@/lib/design-system/prototype-cases';
import { pgliteDriver } from '@/lib/pg/drivers';
import { joinOrg } from '@/lib/pg/route-test-kit';
import { asRole, createTestDb, type TestDb } from '@/lib/pg/test-harness';
import { newUlid } from '@/lib/pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '@/lib/pg/with-tx';
import { statusValues } from '@/lib/status-presentation';
import CaseDetailNext from './CaseDetailNext';
import { casePanes } from './case-panes';

// 驗收條件 1（#1394）：九種案件狀態各用資料庫讀到的真實資料打開一次，正式頁的頁首、主要動作、「下一步」與屬性的文字，
// 和原型（展示站的案件詳情原型，同一份畫面資料 caseDetailBlocks）在同一份資料、同一狀態的文字相同。
// 資料走正式頁的讀取（lib/case-detail/load 的 readCaseDetail，app_rw 加 RLS）；送簽的檢查只換掉和這裡無關的三項（同 load.test.ts）。

vi.mock('@/lib/contract-types', async (original) => ({ ...(await original<typeof import('@/lib/contract-types')>()), missingFieldsForSendOf: () => [] }));
vi.mock('@/lib/ownership/send-facts', () => ({ loadLeasingAuthorityFacts: vi.fn(async () => undefined) }));
vi.mock('@/lib/contracts/owner-name', async (original) => ({
  ...(await original<typeof import('@/lib/contracts/owner-name')>()),
  resolveContractOwnerName: vi.fn(async () => ({ ok: true, name: '王大明' })),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }),
  usePathname: () => '/cases/x',
  useSearchParams: () => new URLSearchParams(),
}));

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
let orgA: string;
const NOW = new Date('2027-01-20T04:00:00Z');

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());
beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  orgA = newUlid();
  await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲管理公司')`, [orgA]));
});

const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);

async function seed(kind: string, state: CaseState, contractStatus: string | null): Promise<string> {
  return inA(async (tx) => {
    const unitId = newUlid();
    await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '臺北市大安區測試路 1 號']);
    const caseId = newUlid();
    await tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id) VALUES ($1, current_setting('app.org_id', true), $2, 'draft', $3, '臺北市大安區測試路 1 號', $4)`,
      [caseId, kind, kind === 'lease' ? 'self_managed' : null, unitId],
    );
    // 期間在草稿時設定，之後才換狀態（離開草稿後迄日不得修改）
    await tx.query(`UPDATE org.cases SET term_start = '2026-02-01', term_end = '2027-01-31' WHERE id = $1`, [caseId]);
    if (contractStatus) {
      const contractId = newUlid();
      await tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields, case_id) VALUES ($1, current_setting('app.org_id', true), $2, '{}'::jsonb, '[]'::jsonb, $3)`, [contractId, kind, caseId]);
      await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
      if (contractStatus === 'draft') {
        await setDraftSigningMethod(tx, contractId, 'online');
        const boxes = [
          { id: 'a', signer: 'party_a', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 },
          { id: 'b', signer: 'party_b', page: 0, x: 0.1, y: 0.2, w: 0.2, h: 0.05 },
        ];
        await tx.query(`UPDATE org.contracts SET signature_fields = $2::jsonb WHERE id = $1`, [contractId, JSON.stringify(boxes)]);
      } else {
        await tx.query(`UPDATE org.contracts SET status = $2 WHERE id = $1`, [contractId, contractStatus]);
      }
    }
    if (state !== 'draft') await tx.query(`UPDATE org.cases SET state = $2 WHERE id = $1`, [caseId, state]);
    return caseId;
  });
}

/**
 * 草稿的契約全文已交付（審閱期已過），送簽才不缺項。交付要由案件的當事人記錄，這裡是出租人。
 * 自營租賃一定有出租人，他是主辦組織的成員；不在組織時送簽前檢查會擋，頁首就沒有送簽（#1783）。承租人還沒加入，所以下一步是先確認當事人。
 */
async function deliver(caseId: string): Promise<void> {
  const partyId = newUlid();
  await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'q@example.com', '王')`, [partyId]));
  await joinOrg({ asOwner: (fn) => asRole(db, 'app_owner', () => fn(db)) }, orgA, partyId);
  await inA((tx) => tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, current_setting('app.org_id', true), $2, $3, 'lessor')`, [newUlid(), caseId, partyId]));
  await withTx({ kind: 'org', orgId: orgA, partyId }, (tx) => tx.query(`UPDATE org.contracts SET review_delivered_on = '2026-12-01' WHERE case_id = $1`, [caseId]));
}

const ALLOW = { canWrite: true, canVoid: true, canSign: true, canRefetch: false };
const read = async (caseId: string): Promise<CaseDetailView> =>
  (await inA((tx) => readCaseDetail(tx, { caseId, now: NOW, can: { contractActions: async () => ALLOW, abandon: true, terminate: true } })))!;

/** 每一種狀態用哪一種案件：租賃案件走到結案與放棄，委託案件才有已終止與已到期。 */
const SAMPLES: Record<CaseState, { kind: string; contract: string | null }> = {
  draft: { kind: 'lease', contract: 'draft' },
  signing: { kind: 'lease', contract: 'awaiting_tenant' },
  active: { kind: 'lease', contract: 'completed' },
  move_out: { kind: 'lease', contract: 'completed' },
  settling: { kind: 'lease', contract: 'completed' },
  closed: { kind: 'lease', contract: 'completed' },
  aborted: { kind: 'lease', contract: 'voided' },
  terminated: { kind: 'management', contract: 'completed' },
  expired: { kind: 'letting_mandate', contract: 'completed' },
};

/**
 * 九種狀態各自的狀態名稱與「下一步」，直接寫死（#1394）：正式頁與原型共用同一份畫面資料，互比抓不到兩邊一起寫錯。
 * 草稿與簽署中的下一步是「文件項目的名稱：下一步」；樣本固定是租賃案件（SAMPLES）、時間固定（NOW），文字不隨執行而變，所以也直接寫死。
 * 簽署中的文字和 lib/case-detail/next-step.test.ts 相同；草稿在這裡的資料裡當事人還沒確認，所以寫「先確認當事人」，那一條測試用的是已備妥的合成項目。
 */
const EXPECTED: Record<CaseState, { label: string; headline: string }> = {
  draft: { label: '草稿', headline: '住宅租賃契約書：先確認當事人' },
  signing: { label: '簽署中', headline: '住宅租賃契約書：等簽署完成' },
  active: { label: '生效中', headline: '生效中，沒有待處理的項目' },
  move_out: { label: '退租中', headline: '完成退租點交' },
  settling: { label: '結算中', headline: '在系統外完成結算後，到「系統外結算」記錄並結案' },
  closed: { label: '已結案', headline: '案件已結束' },
  aborted: { label: '已放棄', headline: '案件已放棄' },
  terminated: { label: '已終止', headline: '委託已終止，案件已結束' },
  expired: { label: '已到期', headline: '委託已到期，案件已結束' },
};
/** 還沒結案的狀態：「下一步」不得寫已結束。 */
const NOT_ENDED: CaseState[] = ['draft', 'signing', 'active', 'move_out', 'settling'];

const text = (s: string) => s.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
const slot = (s: string, name: string, end: string) => {
  const from = s.indexOf(`data-slot="${name}"`);
  return from < 0 ? '' : text(s.slice(from, s.indexOf(end, from)));
};
/** 頁首（含主要動作）、下一步與屬性的文字。 */
const parts = (s: string) => ({ heading: slot(s, 'page-heading', 'role="status"'), lead: slot(s, 'detail-lead', '</section>'), facts: slot(s, 'detail-facts', '</dl>') });

const formal = (view: CaseDetailView) => renderToStaticMarkup(createElement(CaseDetailNext, { detail: view, panes: casePanes(view) }));
const prototype = (view: CaseDetailView) =>
  renderToStaticMarkup(createElement(PrototypeTemplate, { title: view.title, mark: PROTOTYPE_MARK, shell: prototypeShell(), account: ACCOUNT, parent: { label: '案件', href: '/x' }, detail: caseDetailBlocks(view, undefined) }));

describe('九種案件狀態：正式頁和原型的文字相同（#1394）', () => {
  it('樣本涵蓋九種案件狀態', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...statusValues('case')].sort());
    expect(Object.keys(SAMPLES)).toHaveLength(9);
  });

  for (const [state, sample] of Object.entries(SAMPLES) as [CaseState, (typeof SAMPLES)[CaseState]][]) {
    it(`${state}：頁首、主要動作、下一步與屬性的文字和原型相同`, async () => {
      const caseId = await seed(sample.kind, state, sample.contract);
      if (state === 'draft') await deliver(caseId);
      const view = await read(caseId);
      expect(view.state).toBe(state);
      const real = parts(formal(view));
      const proto = parts(prototype(view));
      expect(real.heading, 'heading').toBe(proto.heading);
      expect(real.lead, 'lead').toBe(proto.lead);
      expect(real.facts, 'facts').toBe(proto.facts);
      // 有內容：標題、狀態與屬性都寫出來；下一步不寫現在輪到誰
      expect(real.heading).toContain(view.title);
      expect(real.heading).toContain(`|${view.stateLabel}|`);
      expect(real.facts).toContain('|狀態|');
      expect(real.lead).toContain(view.nextStep.headline);
      // 直接寫出的狀態名稱與下一步（不靠正式頁與原型互比）
      expect(view.stateLabel, 'stateLabel').toBe(EXPECTED[state].label);
      const want = EXPECTED[state].headline;
      expect(view.nextStep.headline, 'headline').toBe(want);
      if (NOT_ENDED.includes(state)) expect(view.nextStep.headline, '還沒結案').not.toContain('已結束');
      expect(real.lead).not.toMatch(/負責人|輪到/);
      // 草稿能送簽時，主要動作是送簽；其他狀態頁首沒有主要動作
      if (state === 'draft') expect(real.heading).toContain('|送簽|');
      else expect(real.heading).not.toMatch(/\|(送簽|複製為新草稿)\|/);
      // 委託案件有到期日（已終止沒有終止日，所以不寫），租賃案件沒有
      if (state === 'expired') expect(real.facts).toContain('|到期日|2027-01-31（已到期）|');
      else expect(real.facts).not.toContain('到期日');
    });
  }
});
