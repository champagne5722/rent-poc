import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { caseTermOverlap } from '../case-store';
import { ATTACH_CONTRACT_SQL } from '../case-store/link-sql';
import { termOverlapRefusal, termOverlapRefusalOf } from '../case-term-overlap';
import { createContractSubscriber } from '../contract-signing';
import { createLocalFileStore } from '../file-store/local-file-store';
import { newUlid } from '../pg/ulid';
import type { OrgTx, WithTx } from '../pg/with-tx';
import type { SigningDb } from '../signing-module/db';
import { createMockProvider } from '../signing-module/mock-adapter';
import { createSigningModule } from '../signing-module/module';
import { OUTBOX_STALE_MS } from '../signing-module/outbox';
import type { SignableDocument, Signer, SigningMethod, SigningProvider } from '../signing-module/provider';
import { setReviewDelivery } from './repository';

// 期間重疊的契約幾乎同時送簽（#1639，migration 0522）的測試本體。
// PGlite 版是 overlapping-send.test.ts，真實 PostgreSQL 版是 overlapping-send.pg.test.ts（另有兩邊的交易真的重疊的案例）。
// 一律從簽署模組的送簽入口（send）走，服務商用替身。「送簽處理中」是服務商建立任務的期間，兩個交易之間，PGlite 也測得到。

export interface OverlappingSendDatabase {
  withTx: WithTx;
  /** 用資料表擁有者或管理者的身分執行，只給備資料與觀察 app_rw 看不到的表。不得在 withTx 的 callback 內呼叫。 */
  owner<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

export type LeaseKind = 'lease' | 'sublease';
export type SentKind = LeaseKind | 'master_lease' | 'management' | 'letting_mandate';
export type UnitName = 'whole' | 'roomA' | 'roomB';
export type Units = Record<UnitName, string>;
export interface Term {
  start: string;
  end: string;
}
export interface Draft {
  orgId: string;
  id: string;
  caseId: string;
}

export const YEAR: Term = { start: '2027-01-01', end: '2027-12-31' };
/** 和 YEAR 重疊的那一段是 2027-07-01 到 2027-12-31。 */
export const NEXT: Term = { start: '2027-07-01', end: '2028-06-30' };
/** 五種契約的期間各寫在哪兩個欄位。這裡是測試自己的對照，不讀程式，也不讀資料庫。 */
const LEASE_FIELDS = ['startDate', 'endDate'] as const;
const MANDATE_FIELDS = ['termStart', 'termEnd'] as const;
const PERIOD_FIELDS: Record<SentKind, typeof LEASE_FIELDS | typeof MANDATE_FIELDS> = { lease: LEASE_FIELDS, sublease: LEASE_FIELDS, master_lease: LEASE_FIELDS, management: MANDATE_FIELDS, letting_mandate: MANDATE_FIELDS };
export const NOUN: Record<LeaseKind, string> = { lease: '租約', sublease: '轉租' };
export const overlapMessage = (who: string, noun: string, start: string, end: string) => `這個物件的${who}在 ${start} 到 ${end} 已經有${noun}，期間不得重疊`;

const DOCUMENT: SignableDocument = { fileName: 'x', pdf: new Uint8Array([37, 80, 68, 70]), pageSize: { width: 1, height: 1 } };
const SIGNERS: Signer[] = [
  { role: 'party_b', name: '李小姐', email: 't@example.com', signatureFields: [] },
  { role: 'party_a', name: '王大明', email: 'l@example.com', signatureFields: [] },
];
const GUARDS = ['properties_a_origin_guard', 'properties_build_guard'];

export function signal() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

export interface SendOptions {
  method?: SigningMethod;
  /** 服務商建立任務的期間執行。丟出例外就是服務商拒絕。 */
  during?: () => Promise<void>;
  /** 換掉開交易的方式。 */
  inOrg?: SigningDb['inOrg'];
  verifyInTx?: (tx: OrgTx) => Promise<void>;
}

export interface Sending {
  result: Promise<unknown>;
  created(): number;
  voided: string[];
  taskRef: string;
}

export function createSendKit(db: OverlappingSendDatabase, dataDir: string) {
  const run = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => db.withTx({ kind: 'org', orgId, partyId: PARTY }, fn);
  const PARTY = newUlid();

  async function newOrg(): Promise<string> {
    const id = newUlid();
    await db.owner(`INSERT INTO control.orgs (id, name) VALUES ($1, $2)`, [id, `組織 ${id}`]);
    await db.owner(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '測試') ON CONFLICT DO NOTHING`, [PARTY, `${PARTY.toLowerCase()}@example.com`]);
    return id;
  }

  /** 一個新的物件：整戶與兩個分租單位，每個組織都持有。單位的來源與建立守門不是這裡要測的，物件列直接寫入。 */
  async function newProperty(orgIds: readonly string[]): Promise<Units> {
    const anchor = newUlid();
    const units: Units = { whole: newUlid(), roomA: newUlid(), roomB: newUlid() };
    await db.owner(`INSERT INTO registry.anchors (id, status, address) VALUES ($1, 'pending_verification', '地址')`, [anchor]);
    await db.owner(
      `INSERT INTO registry.rental_units (id, anchor_id, suffix, unit_type, label, created_by_org)
       VALUES ($1, $4, '0000', 'whole', NULL, $5), ($2, $4, '0001', 'sublet', '301', $5), ($3, $4, '0002', 'sublet', '302', $5)`,
      [units.whole, units.roomA, units.roomB, anchor, orgIds[0]],
    );
    for (const guard of GUARDS) await db.owner(`ALTER TABLE org.properties DISABLE TRIGGER ${guard}`);
    for (const orgId of orgIds) {
      await run(orgId, async (tx) => {
        for (const unitId of Object.values(units)) await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '物件', '地址')`, [newUlid(), orgId, unitId]);
      });
    }
    for (const guard of GUARDS) await db.owner(`ALTER TABLE org.properties ENABLE TRIGGER ${guard}`);
    return units;
  }

  /** 能送簽的草稿。案件上還沒有期間：期間只寫在契約欄位，和正式流程一樣送簽時才寫進案件。 */
  async function newDraft(orgId: string, kind: SentKind, unitIds: string | readonly string[], term: Term, extraFields: Record<string, string> = {}): Promise<Draft> {
    const [first, ...rest] = typeof unitIds === 'string' ? [unitIds] : unitIds;
    const [id, caseId] = [newUlid(), newUlid()];
    const [startField, endField] = PERIOD_FIELDS[kind];
    const period = { [startField]: term.start, [endField]: term.end, ...extraFields };
    const fields = { landlordName: '王大明', landlordEmail: 'l@example.com', tenantName: '李小姐', tenantEmail: 't@example.com', rent: 20000, ...period };
    await run(orgId, async (tx) => {
      await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id) VALUES ($1, $2, $3, 'draft', $4, '測試', $5)`, [caseId, orgId, kind, kind === 'lease' ? 'self_managed' : null, first]);
      for (const unitId of rest) await tx.query(`INSERT INTO org.case_targets (id, org_id, case_id, asset_id, rental_unit_id) VALUES ($1, $2, $3, $4, $4)`, [newUlid(), orgId, caseId, unitId]);
      await tx.query('INSERT INTO org.contracts (id, org_id, case_id, contract_type, fields) VALUES ($1, $2, $3, $4, $5::jsonb)', [id, orgId, caseId, kind, JSON.stringify(fields)]);
      await tx.query(ATTACH_CONTRACT_SQL, [caseId, id]);
      await setReviewDelivery(tx, id, '2026-01-01');
    });
    return { orgId, id, caseId };
  }

  function send(draft: Draft, options: SendOptions = {}): Sending {
    const taskRef = newUlid();
    const voided: string[] = [];
    let created = 0;
    const createTask = async () => {
      created += 1;
      await options.during?.();
      return { taskRef };
    };
    const voidTask = async (ref: string) => void voided.push(ref);
    const online: SigningProvider = { ...createMockProvider(), id: 'dottedsign', mode: 'live', unsupported: {}, createTask, voidTask };
    const paper: SigningProvider = { ...createMockProvider(), id: 'paper', mode: 'live', unsupported: {}, createTask, voidTask };
    const signing = createSigningModule({
      provider: online,
      otherProviders: [paper],
      subscribers: { contract: createContractSubscriber() },
      files: createLocalFileStore(dataDir),
      db: {
        requestOrg: async () => ({ kind: 'org', orgId: draft.orgId, partyId: PARTY }),
        inOrg: options.inOrg ?? ((ctx, fn) => db.withTx(ctx, fn)),
        inControl: (fn) => db.withTx({ kind: 'control' }, fn),
      },
    });
    const result = signing.send({ type: 'contract', id: draft.id }, DOCUMENT, SIGNERS, { method: options.method ?? 'online', verifyInTx: options.verifyInTx });
    result.catch(() => {}); // 斷言之前就失敗時，不當成沒人處理的例外
    return { result, created: () => created, voided, taskRef };
  }

  /** 合約、案件與送出佇列現在的狀態。沒有寫過送出佇列時 outbox 是空的。 */
  async function stateOf(draft: Draft): Promise<{ contract: string; case: string; outbox: string[] }> {
    return run(draft.orgId, async (tx) => {
      const { rows } = await tx.query<{ contract: string; case: string }>(`SELECT c.status AS contract, k.state AS case FROM org.contracts c JOIN org.cases k ON k.id = c.case_id WHERE c.id = $1`, [draft.id]);
      const outbox = await tx.query<{ status: string }>('SELECT status FROM org.outbox WHERE subject_id = $1 ORDER BY id', [draft.id]);
      return { ...rows[0], outbox: outbox.rows.map((r) => r.status) };
    });
  }

  /** 送簽前檢查會說的那一句。沒有重疊是 null。 */
  const checkMessage = (draft: Draft, term: Term) =>
    run(draft.orgId, async (tx) => {
      const found = await caseTermOverlap(tx, draft.caseId, term);
      return found ? termOverlapRefusal(found).message : null;
    });

  /** 送簽被期間重疊擋下。回傳使用者會看到的那一句。 */
  async function refusedMessage(sending: Sending): Promise<string> {
    const error = await sending.result.then(
      () => null,
      (e: unknown) => e,
    );
    const refusal = termOverlapRefusalOf(error);
    expect(refusal, `應該因為期間重疊被擋下，實際是 ${String(error)}`).not.toBeNull();
    return refusal!.message;
  }

  /** 後到的在寄出邀請前就擋下：沒有呼叫服務商，沒有寫送出佇列，合約與案件都是草稿。 */
  async function expectNotStarted(draft: Draft, sending: Sending): Promise<void> {
    expect(sending.created(), '沒有呼叫簽署服務商').toBe(0);
    expect(await stateOf(draft)).toEqual({ contract: 'draft', case: 'draft', outbox: [] });
  }

  /** 把資料庫的時限暫時改短，讓送簽真的跑過時限：不改任何一列的狀態與時間。結束後還原。 */
  async function withShortTimeLimit<T>(fn: () => Promise<T>): Promise<T> {
    const [{ def }] = await db.owner<{ def: string }>(`SELECT pg_get_functiondef('org.sending_time_limit()'::regprocedure) AS def`);
    try {
      await db.owner(def.replace(/interval '[^']+'/, `interval '3 seconds'`));
      return await fn();
    } finally {
      await db.owner(def);
    }
  }
  /** 等到 `draft` 不再被別人的暫時佔用擋下。 */
  const waitUntilFree = (draft: Draft, term: Term) => vi.waitFor(async () => expect(await checkMessage(draft, term)).toBeNull(), { timeout: 10_000, interval: 100 });
  /** 同一份草稿重送之前，前一次當成中斷：重送看的是應用程式的時限（OUTBOX_STALE_MS），所以把那一列的時間往前撥。 */
  const interrupt = async (draft: Draft) => {
    const rows = await run(draft.orgId, async (tx) => (await tx.query(`UPDATE org.outbox SET updated_at = now() - ($2::int * interval '1 millisecond') WHERE subject_id = $1 AND status = 'sending' RETURNING id`, [draft.id, OUTBOX_STALE_MS + 60_000])).rows);
    expect(rows).toHaveLength(1);
  };
  const holdCount = async (draft: Draft) => (await db.owner<{ n: number }>('SELECT count(*)::int AS n FROM registry.case_term_holds WHERE case_id = $1', [draft.caseId]))[0].n;

  /** 暫時佔用的期間，一個租賃單位一列。 */
  const holdsOf = (draft: Draft) => db.owner<Term & { at: string }>('SELECT term_start::text AS start, term_end::text AS end, held_at::text AS at FROM registry.case_term_holds WHERE case_id = $1 ORDER BY rental_unit_id', [draft.caseId]);
  /** 送簽寫回之後，案件上的期間。 */
  const caseTermOf = (draft: Draft) => run(draft.orgId, async (tx) => (await tx.query<Term>('SELECT term_start::text AS start, term_end::text AS end FROM org.cases WHERE id = $1', [draft.caseId])).rows[0]);

  return { run, newOrg, newProperty, newDraft, send, stateOf, checkMessage, refusedMessage, expectNotStarted, withShortTimeLimit, waitUntilFree, interrupt, holdCount, holdsOf, caseTermOf };
}

/** 正在等鎖的連線數。先清掉快取：在交易裡重複查時，PostgreSQL 沿用第一次的連線清單，看不到後來才開的連線。 */
export async function lockWaiters(owner: OverlappingSendDatabase['owner']): Promise<number> {
  await owner('SELECT pg_stat_clear_snapshot()');
  return (await owner<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`))[0].n;
}

export type SendKit = ReturnType<typeof createSendKit>;

export const SENT = { contract: 'awaiting_tenant', case: 'signing', outbox: ['done'] };

/** 開資料庫與暫存資料夾，測試結束後收掉。 */
export function useSendKit(open: () => Promise<OverlappingSendDatabase>): { readonly kit: SendKit; readonly db: OverlappingSendDatabase; readonly org: string; readonly otherOrg: string } {
  const state = {} as { kit: SendKit; db: OverlappingSendDatabase; org: string; otherOrg: string; dataDir: string };
  beforeAll(async () => {
    state.db = await open();
    state.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlapping-send-'));
    state.kit = createSendKit(state.db, state.dataDir);
    state.org = await state.kit.newOrg();
    state.otherOrg = await state.kit.newOrg();
  }, 120_000);
  afterAll(async () => {
    await state.db?.close();
    if (state.dataDir) fs.rmSync(state.dataDir, { recursive: true, force: true });
  });
  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
  return state;
}

/** 先到的單位、後到的單位、說明裡佔著期間的是誰。 */
export const PAIRS: [UnitName, UnitName, string][] = [
  ['whole', 'whole', '整戶'],
  ['roomA', 'roomA', '分租單位「301」'],
  ['whole', 'roomA', '整戶'],
  ['roomA', 'whole', '分租單位「301」'],
];

export function describeOverlappingSend(label: string, open: () => Promise<OverlappingSendDatabase>): void {
  describe(label, () => {
    const s = useSendKit(open);

    describe.each<LeaseKind>(['lease', 'sublease'])('%s：先到的正在送簽處理中', (kind) => {
      it.each(PAIRS)('先到 %s、後到 %s：後到的不寄出邀請，說明寫重疊的期間與%s，和送簽前檢查同一句', async (firstUnit, secondUnit, who) => {
        const { kit, org } = s;
        const units = await kit.newProperty([org]);
        const first = await kit.newDraft(org, kind, units[firstUnit], YEAR);
        const second = await kit.newDraft(org, kind, units[secondUnit], NEXT);
        const message = overlapMessage(who, NOUN[kind], '2027-07-01', '2027-12-31');
        let late!: Sending;
        const early = kit.send(first, {
          during: async () => {
            expect(await kit.checkMessage(second, NEXT)).toBe(message);
            late = kit.send(second);
            expect(await kit.refusedMessage(late)).toBe(message);
            await kit.expectNotStarted(second, late);
          },
        });
        await early.result;
        expect(early.voided).toEqual([]);
        expect(await kit.stateOf(first)).toEqual(SENT);
        expect(await kit.holdCount(first)).toBe(0);
        // 送簽成立之後改由案件佔著期間，仍然是同一句
        expect(await kit.checkMessage(second, NEXT)).toBe(message);
      });

      it.each<[string, UnitName, UnitName, Term]>([
        ['接在隔天的期間', 'whole', 'whole', { start: '2028-01-01', end: '2028-12-31' }],
        ['兩個分租單位', 'roomA', 'roomB', YEAR],
      ])('%s：同時送簽都成功', async (_, firstUnit, secondUnit, term) => {
        const { kit, org } = s;
        const units = await kit.newProperty([org]);
        const first = await kit.newDraft(org, kind, units[firstUnit], YEAR);
        const second = await kit.newDraft(org, kind, units[secondUnit], term);
        const early = kit.send(first, { during: async () => void (await kit.send(second).result) });
        await early.result;
        expect(await kit.stateOf(first)).toEqual(SENT);
        expect(await kit.stateOf(second)).toEqual(SENT);
      });

      it('先到的是別的組織：一樣擋下，錯誤裡沒有對方的組織、案件與合約', async () => {
        const { kit, org, otherOrg } = s;
        const units = await kit.newProperty([org, otherOrg]);
        const first = await kit.newDraft(otherOrg, kind, units.whole, YEAR);
        const second = await kit.newDraft(org, kind, units.whole, NEXT);
        await kit.send(first, {
          during: async () => {
            const late = kit.send(second);
            expect(await kit.refusedMessage(late)).toBe(overlapMessage('整戶', NOUN[kind], '2027-07-01', '2027-12-31'));
            const error = (await late.result.catch((e: unknown) => e)) as Error & { detail?: string };
            const shown = JSON.stringify({ ...error, message: error.message, detail: error.detail });
            for (const secret of [otherOrg, first.caseId, first.id]) expect(shown).not.toContain(secret);
            await kit.expectNotStarted(second, late);
          },
        }).result;
      });
    });

    it.each<[SigningMethod, SigningMethod]>([
      ['paper', 'online'],
      ['online', 'paper'],
      ['paper', 'paper'],
    ])('先到的用 %s、後到的用 %s：一樣擋下', async (firstMethod, secondMethod) => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      const first = await kit.newDraft(org, 'lease', units.whole, YEAR);
      const second = await kit.newDraft(org, 'lease', units.whole, NEXT);
      await kit.send(first, {
        method: firstMethod,
        during: async () => {
          const late = kit.send(second, { method: secondMethod });
          await kit.refusedMessage(late);
          await kit.expectNotStarted(second, late);
        },
      }).result;
      expect(await kit.stateOf(first)).toEqual(SENT);
    });

    it('先到的被服務商拒絕：期間立刻放開，後到的能送簽', async () => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      const first = await kit.newDraft(org, 'lease', units.whole, YEAR);
      const second = await kit.newDraft(org, 'lease', units.whole, NEXT);
      const early = kit.send(first, {
        during: async () => {
          await kit.refusedMessage(kit.send(second));
          throw new Error('服務商拒絕');
        },
      });
      await expect(early.result).rejects.toThrow('服務商拒絕');
      expect(await kit.stateOf(first)).toEqual({ contract: 'draft', case: 'draft', outbox: ['failed'] });
      expect(await kit.holdCount(first)).toBe(0);
      await kit.send(second).result;
      expect(await kit.stateOf(second)).toEqual(SENT);
    });

    it('時限內的送簽仍佔著期間；中斷超過時限就不再佔，漏網的那一件由資料庫擋下並撤回任務', async () => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      const first = await kit.newDraft(org, 'lease', units.whole, YEAR);
      const second = await kit.newDraft(org, 'lease', units.whole, NEXT);
      const early = kit.send(first, {
        during: async () => {
          await kit.refusedMessage(kit.send(second));
          await kit.withShortTimeLimit(async () => {
            await kit.waitUntilFree(second, NEXT);
            await kit.send(second).result;
          });
        },
      });
      expect(await kit.refusedMessage(early)).toBe(overlapMessage('整戶', '租約', '2027-07-01', '2027-12-31'));
      expect(early.created()).toBe(1);
      expect(early.voided).toEqual([early.taskRef]);
      expect(await kit.stateOf(first)).toEqual({ contract: 'draft', case: 'draft', outbox: ['failed'] });
      expect(await kit.stateOf(second)).toEqual(SENT);
      expect(await kit.holdCount(first)).toBe(0);
    }, 30_000);

    it('中斷的那一次晚回來時，另一件還在送簽處理中：晚回來的撤回，另一件不受影響', async () => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      const first = await kit.newDraft(org, 'lease', units.whole, YEAR);
      const second = await kit.newDraft(org, 'lease', units.whole, NEXT);
      const secondStarted = signal();
      const firstEnded = signal();
      let late!: Sending;
      await kit.withShortTimeLimit(async () => {
        const early = kit.send(first, {
          during: async () => {
            await kit.waitUntilFree(second, NEXT);
            late = kit.send(second, {
              during: async () => {
                secondStarted.open();
                await firstEnded.opened;
              },
            });
            await secondStarted.opened;
          },
        });
        await kit.refusedMessage(early);
        expect(early.voided).toEqual([early.taskRef]);
        firstEnded.open();
        await late.result;
      });
      expect(await kit.stateOf(second)).toEqual(SENT);
    }, 30_000);

    it('同一件案件重送不被自己擋下；中斷的那一次晚回來，不會放開重送佔著的期間', async () => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      const draft = await kit.newDraft(org, 'lease', units.whole, YEAR);
      const other = await kit.newDraft(org, 'lease', units.whole, NEXT);
      const resent = signal();
      const oldEnded = signal();
      let again!: Sending;
      const old = kit.send(draft, {
        during: async () => {
          await kit.interrupt(draft);
          again = kit.send(draft, {
            during: async () => {
              resent.open();
              await oldEnded.opened;
            },
          });
          await resent.opened;
          throw new Error('服務商沒有回應');
        },
      });
      await expect(old.result).rejects.toThrow('服務商沒有回應');
      await kit.refusedMessage(kit.send(other));
      oldEnded.open();
      await again.result;
      expect(await kit.stateOf(draft)).toEqual({ ...SENT, outbox: ['failed', 'done'] });
    });

    it('送簽前檢查不登記：檢查過之後，別的案件照常送簽', async () => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      const checked = await kit.newDraft(org, 'lease', units.whole, YEAR);
      expect(await kit.checkMessage(checked, YEAR)).toBeNull();
      expect(await kit.holdCount(checked)).toBe(0);
      await kit.send(await kit.newDraft(org, 'lease', units.whole, NEXT)).result;
    });

    it('委託管理有多個物件：每一個單位都佔著，後到的擋下', async () => {
      const { kit, org, otherOrg } = s;
      const [one, two] = [await kit.newProperty([org, otherOrg]), await kit.newProperty([org, otherOrg])];
      const first = await kit.newDraft(org, 'management', [one.whole, two.whole], YEAR);
      const second = await kit.newDraft(otherOrg, 'management', two.whole, NEXT);
      await kit.send(first, {
        during: async () => {
          expect(await kit.holdCount(first)).toBe(2);
          const late = kit.send(second);
          await kit.refusedMessage(late);
          await kit.expectNotStarted(second, late);
        },
      }).result;
      expect(await kit.stateOf(first)).toEqual(SENT);
    });

    it('已經佔著期間的案件改狀態，不因為別人正在送簽被擋下', async () => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      const occupied = await kit.newDraft(org, 'lease', units.whole, YEAR);
      await kit.send(occupied).result;
      // 規則上線前就重疊的一件：先登記時還沒有人佔著，再把它的期間改成重疊
      const sending = await kit.newDraft(org, 'lease', units.whole, { start: '2028-01-01', end: '2028-12-31' });
      await kit.send(sending, {
        during: async () => {
          await s.db.owner(`UPDATE registry.case_term_holds SET term_start = '2027-02-01' WHERE case_id = $1`, [sending.caseId]);
          for (const state of ['active', 'move_out', 'settling']) await kit.run(org, (tx) => tx.query('UPDATE org.cases SET state = $2 WHERE id = $1', [occupied.caseId, state]));
        },
      }).result;
    });

    it('終點延後的那一段（取消退租）正由別人送簽處理中：擋下；沒有重疊時照常延後', async () => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      const occupied = await kit.newDraft(org, 'lease', units.whole, YEAR);
      await kit.send(occupied).result;
      const extend = (end: string) => kit.run(org, (tx) => tx.query('UPDATE org.cases SET term_end = $2 WHERE id = $1', [occupied.caseId, end]));
      await extend('2027-06-30');
      const sending = await kit.newDraft(org, 'lease', units.whole, NEXT);
      await kit.send(sending, {
        during: async () => {
          await expect(extend('2027-12-31')).rejects.toMatchObject({ code: '23P01', constraint: 'case_terms_lease_same_unit_overlap' });
          throw new Error('服務商拒絕');
        },
      }).result.catch((e: Error) => expect(e.message).toBe('服務商拒絕'));
      await extend('2027-12-31');
    });

    // 期間取自哪兩個欄位寫在兩個地方：資料庫的 registry.hold_case_term 與 case-store/contract-subscription.ts。
    // 草稿同時放另一組欄位（別的期間），只改其中一邊時，那一邊讀到的就是別的期間（#1641）
    it.each<SentKind>(['lease', 'sublease', 'master_lease', 'management', 'letting_mandate'])('%s：暫時佔用的期間，和送簽寫回案件的期間，都取自契約的同一組欄位', async (kind) => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      const [otherStart, otherEnd] = PERIOD_FIELDS[kind] === LEASE_FIELDS ? MANDATE_FIELDS : LEASE_FIELDS;
      const draft = await kit.newDraft(org, kind, units.whole, YEAR, { [otherStart]: '2031-01-01', [otherEnd]: '2031-12-31' });
      let held: Term[] = [];
      await kit.send(draft, { during: async () => void (held = (await kit.holdsOf(draft)).map(({ start, end }) => ({ start, end }))) }).result;
      expect(held, '暫時佔用').toEqual([YEAR]);
      expect(await kit.caseTermOf(draft), '案件').toEqual(YEAR);
    });

    it.each<[SentKind, SentKind]>([
      ['master_lease', 'master_lease'],
      ['letting_mandate', 'letting_mandate'],
      ['lease', 'master_lease'],
      ['master_lease', 'lease'],
    ])('%s 正在送簽處理中，%s 後到：擋下，不寄出邀請；先到的成立之後仍是同一句', async (firstKind, secondKind) => {
      const { kit, org, otherOrg } = s;
      const units = await kit.newProperty([org, otherOrg]);
      const first = await kit.newDraft(org, firstKind, units.whole, YEAR);
      const second = await kit.newDraft(otherOrg, secondKind, units.whole, NEXT);
      let message = '';
      await kit.send(first, {
        during: async () => {
          const late = kit.send(second);
          message = await kit.refusedMessage(late);
          await kit.expectNotStarted(second, late);
        },
      }).result;
      expect(await kit.stateOf(first)).toEqual(SENT);
      expect(message).not.toBe('');
      expect(await kit.checkMessage(second, NEXT)).toBe(message);
    });

    it('契約沒有起日，或日期不存在：不登記，也沒有系統錯誤', async () => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      for (const start of ['', '2027-02-30']) {
        const draft = await kit.newDraft(org, 'lease', units.whole, { start, end: '2027-12-31' });
        await kit.send(draft, { during: async () => expect(await kit.holdCount(draft)).toBe(0) }).result;
      }
    });

    it('契約的迄日早於起日：不佔任何一天，不登記，別的契約照常送簽；這一份寫不進案件，不成立並撤回任務', async () => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      const reversed = await kit.newDraft(org, 'lease', units.whole, { start: '2027-12-31', end: '2027-01-01' });
      const other = await kit.newDraft(org, 'lease', units.whole, YEAR);
      const sending = kit.send(reversed, {
        during: async () => {
          expect(await kit.holdCount(reversed)).toBe(0);
          await kit.send(other).result;
        },
      });
      await expect(sending.result).rejects.toThrow();
      expect(sending.voided).toEqual([sending.taskRef]);
      expect(await kit.stateOf(reversed)).toEqual({ contract: 'draft', case: 'draft', outbox: ['failed'] });
      expect(await kit.stateOf(other)).toEqual(SENT);
    });

    it('仍是送簽處理中，只有時間被改：暫時佔用不變，也不會放開；離開送簽處理中才放開', async () => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      const draft = await kit.newDraft(org, 'lease', units.whole, YEAR);
      await kit.send(draft, {
        during: async () => {
          const before = await kit.holdsOf(draft);
          expect(before).toHaveLength(1);
          await kit.interrupt(draft);
          expect(await kit.holdsOf(draft)).toEqual(before);
        },
      }).result;
      expect(await kit.holdCount(draft)).toBe(0);
    });

    it('既有重疊的清單不列送簽處理中的案件', async () => {
      const { kit, org } = s;
      const units = await kit.newProperty([org]);
      const occupied = await kit.newDraft(org, 'lease', units.whole, YEAR);
      await kit.send(occupied).result;
      const sending = await kit.newDraft(org, 'lease', units.whole, { start: '2028-01-01', end: '2028-12-31' });
      await kit.send(sending, {
        during: async () => {
          await s.db.owner(`UPDATE registry.case_term_holds SET term_start = '2027-02-01' WHERE case_id = $1`, [sending.caseId]);
          expect(await s.db.owner('SELECT * FROM registry.existing_term_overlaps() WHERE $1 IN (case_a, case_b)', [occupied.caseId])).toEqual([]);
        },
      }).result;
    });

    it('時限只有一個數字：資料庫的時限和 OUTBOX_STALE_MS 相同', async () => {
      expect(await s.db.owner(`SELECT (extract(epoch FROM org.sending_time_limit()) * 1000)::int AS ms`)).toEqual([{ ms: OUTBOX_STALE_MS }]);
    });
  });
}
