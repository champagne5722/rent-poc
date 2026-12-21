import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memberPracticeOrgs } from '../auth/account-service';
import { bindAccessContext } from '../authorize';
import { setReviewDelivery } from '../contracts';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { createLocalFileStore } from '../file-store/local-file-store';
import { withTx } from '../pg/database';
import type { OrgTx } from '../pg/with-tx';
import { nextAnchorKey, setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { createProxyRequest } from '../proxy-requests/repository';
import type { RequestContext } from '../request-context';
import { loadMyTodoFacts } from './load';
import { buildRealTodoRows } from './real-todo';
import type { MyTodoRow } from './row';

// 我的待辦改讀資料庫（#910）。資料是示範資料（#856）寫進 PGlite（app_rw，RLS 生效），
// 再以每個示範帳號的身分讀。看得到的範圍由登入者與資料的關係決定，所以逐個帳號驗證「看得到什麼、看不到什麼」。

const NOW = new Date();
const TODAY = new Date(NOW.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);

let kit: RouteDb;
let storeRoot: string;
let seedSteps: Awaited<ReturnType<typeof runMockSeed>>;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'my-todo-load-'));
  const store = createLocalFileStore(storeRoot);
  seedSteps = await kit.asSeed(() => runMockSeed({ now: NOW, store }));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

type OrgRc = Extract<RequestContext, { kind: 'org' }>;

async function rcOf(email: string): Promise<OrgRc> {
  const found = await kit.asOwner(async (db) =>
    (
      await db.query<{ user_id: string; party_id: string; org_id: string; role: OrgRc['role'] }>(
        `SELECT u.id AS user_id, u.party_id, m.org_id, m.role
           FROM control.users u JOIN control.parties p ON p.id = u.party_id JOIN control.org_memberships m ON m.user_id = u.id
          WHERE p.email = $1 ORDER BY m.created_at LIMIT 1`,
        [email],
      )
    ).rows[0],
  );
  if (!found) throw new Error(`沒有這個帳號：${email}`);
  const practiceOrgs = await withTx({ kind: 'control' }, (tx) => memberPracticeOrgs(tx, found.user_id));
  return { kind: 'org', orgId: found.org_id, userId: found.user_id, partyId: found.party_id, role: found.role, hasPracticeEntity: practiceOrgs.has(found.org_id), requestId: 'test' };
}

const inOrg = <T>(rc: OrgRc, fn: (tx: OrgTx) => Promise<T>): Promise<T> => withTx({ kind: 'org', orgId: rc.orgId, partyId: rc.partyId }, fn);

async function rowsOf(email: string): Promise<MyTodoRow[]> {
  const rc = await rcOf(email);
  const facts = await inOrg(rc, async (tx) => {
    bindAccessContext(tx, rc);
    return loadMyTodoFacts(tx, rc, NOW);
  });
  return buildRealTodoRows(facts, TODAY);
}

const caseIds = (rows: MyTodoRow[]) => rows.flatMap((r) => (r.caseId ? [r.caseId] : []));

describe('業者：只看到自己組織、承辦人是自己的草稿，和收到的申請', () => {
  it('a.pm1：兩件委託管理案件草稿（M-02、M-03；M-01 卡在代辦申請），加上屋主送來的委託管理申請', async () => {
    const rows = await rowsOf('a.pm1@example.com');
    const cases = rows.filter((r) => r.kind === 'case');
    expect(cases).toHaveLength(2);
    for (const row of cases) {
      expect(row).toMatchObject({ subject: '委託管理案件', waitingFor: null });
      expect(row.caseId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(row.facts).toContainEqual({ label: '主辦', value: '安家租賃管理股份有限公司' });
    }
    // M-02 還在準備契約書；M-03 已記交付日（種子寫入），列出送簽與可簽日
    expect(cases.map((r) => r.action).sort()).toEqual(['準備租賃住宅委託管理契約書', '送簽租賃住宅委託管理契約書']);
    const delivered = cases.find((r) => r.action === '送簽租賃住宅委託管理契約書')!;
    expect(delivered).toMatchObject({ dueLabel: '可簽日' });
    expect(delivered.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(rows.filter((r) => r.kind === 'request')).toMatchObject([{ group: 'myTurn', action: '決定是否接受申請', subject: '委託管理申請', waitingFor: null }]);
    expect(rows).toHaveLength(3);
  });

  it('b.pm 是包租案件，c.broker 是委託租賃案件；各自看不到別家的案件', async () => {
    const [a, b, c] = await Promise.all([rowsOf('a.pm1@example.com'), rowsOf('b.pm@example.com'), rowsOf('c.broker@example.com')]);
    // 草稿：包租 P-01 到 P-03，轉租 S-01 到 S-03
    expect(b.filter((r) => r.kind === 'case').map((r) => r.subject).sort()).toEqual(['包租案件', '包租案件', '包租案件', '轉租案件', '轉租案件', '轉租案件']);
    expect(b.filter((r) => r.kind === 'request')).toMatchObject([{ subject: '住宅包租申請', group: 'myTurn' }]);
    expect(c.map((r) => [r.kind, r.subject])).toEqual([['case', '委託租賃案件'], ['case', '委託租賃案件'], ['case', '委託租賃案件']]);
    const all = [...caseIds(a), ...caseIds(b), ...caseIds(c)];
    expect(new Set(all).size).toBe(all.length);
  });

  it('同組織但承辦人不是自己的案件不列：d.pm 承辦的草稿不出現在同組織的 d.broker', async () => {
    const pm = caseIds(await rowsOf('d.pm@example.com'));
    expect(pm.length).toBeGreaterThan(0);
    const broker = caseIds(await rowsOf('d.broker@example.com'));
    expect(broker.filter((id) => pm.includes(id))).toEqual([]);
  });
});

describe('屋主：自己的草稿、新的詢問，和送出後等業者的申請', () => {
  it('lin：自管租賃案件草稿、一筆新的詢問、等安家決定的申請', async () => {
    const rows = await rowsOf('lin@example.com');
    expect(rows.map((r) => [r.group, r.kind, r.action])).toEqual([
      ['myTurn', 'case', '準備住宅租賃契約書'],
      ['myTurn', 'inquiry', '回覆詢問'],
      ['waiting', 'request', '等待受理申請'],
    ]);
    expect(rows[2].waitingFor).toBe('安家租賃管理股份有限公司');
    // 詢問資料有三筆，只有狀態是「新的」的一筆列出來（已聯絡、已擬約不列）
    expect(rows.filter((r) => r.kind === 'inquiry')).toHaveLength(1);
  });

  it('chen.ming 只看到自己的案件，看不到 lin 的；haoju.admin 只有送出的申請', async () => {
    const [chen, lin, haoju] = await Promise.all([rowsOf('chen.ming@example.com'), rowsOf('lin@example.com'), rowsOf('haoju.admin@example.com')]);
    expect(chen).toHaveLength(1);
    expect(chen[0]).toMatchObject({ action: '準備住宅租賃契約書' });
    expect(caseIds(chen)).not.toContain(caseIds(lin)[0]);
    expect(haoju.map((r) => [r.group, r.waitingFor])).toEqual([['waiting', '好室包租股份有限公司']]);
  });

  it('沒有待辦的帳號：唯讀成員沒有待辦（空狀態）', async () => {
    expect(await rowsOf('accountant@example.com')).toEqual([]);
  });
});

describe('資料變動後，列跟著變', () => {
  it('合約記錄交付日後，那件案件變成「送簽」，期限欄寫可簽日', async () => {
    const rc = await rcOf('c.broker@example.com');
    const before = await rowsOf('c.broker@example.com');
    const target = before[0].caseId!;
    // 交付日是台北日期的昨天：可簽日是交付日加 4 日，還有 3 天
    const delivered = new Date(NOW.getTime() + 8 * 3_600_000 - 86_400_000).toISOString().slice(0, 10);
    const changed = await inOrg(rc, async (tx) => {
      const { rows } = await tx.query<{ id: string }>('SELECT org.case_contract_id(org_id, id) AS id FROM org.cases WHERE id = $1', [target]);
      return setReviewDelivery(tx, rows[0].id, delivered);
    });
    expect(changed).toBe(true);
    const row = (await rowsOf('c.broker@example.com')).find((r) => r.caseId === target)!;
    expect(row).toMatchObject({ action: '送簽房屋委託租賃契約書', dueLabel: '可簽日', dueText: '3 天後可簽', group: 'dueSoon' });
    expect(row.facts).toContainEqual({ label: '契約交付日', value: delivered });
    expect(row.basis).toMatchObject({ origin: 'statutory' });
  });

  it('業者代辦的申請送出後，等屋主確認的列出現在代辦的業者那邊', async () => {
    const rc = await rcOf('e.partner1@example.com');
    // 種子已有的兩筆（規格 4.1，#1207）：RQ-07 等屋主確認，M-01 準備契約
    const seeded = await rowsOf('e.partner1@example.com');
    expect(seeded.map((r) => [r.group, r.kind, r.waitingFor])).toEqual([['myTurn', 'case', null], ['waiting', 'request', '羅○雄']]);
    const created = await inOrg(rc, (tx) => createProxyRequest(tx, { kind: 'management', draft: { name: '示範住處', address: '臺北市示範區示範路 1 號', anchor: { key: nextAnchorKey() } }, ownerName: '羅先生', now: new Date() }));
    expect(created).not.toBeNull();
    const waiting = (await rowsOf('e.partner1@example.com')).filter((r) => r.group === 'waiting');
    expect(waiting).toHaveLength(2);
    expect(waiting.find((r) => r.waitingFor === '羅先生')).toMatchObject({ kind: 'request', subject: '委託管理申請' });
  });
});

describe('第二批還沒寫進資料庫的部分', () => {
  it('寫不進去的步驟都寫了原因：送簽後的案件、修繕與帳務不會出現在待辦，也沒有被靜默略過', () => {
    const blocked = seedSteps.filter((s) => s.result === 'blocked');
    expect(blocked.some((s) => s.step.includes('修繕'))).toBe(true);
    expect(blocked.some((s) => s.step.includes('帳務'))).toBe(true);
    expect(blocked.every((s) => (s.reason ?? '').length > 0)).toBe(true);
  });
});
