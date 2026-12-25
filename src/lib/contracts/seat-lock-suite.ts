import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PUT as putPractitioners } from '@/app/api/contracts/[id]/practitioners/route';
import { ATTACH_CONTRACT_SQL } from '../case-store/link-sql';
import { useTxDriver as installTxDriver, withTx } from '../pg/database';
import type { TxDriver } from '../pg/executor';
import { actAsContext } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { createSendKit, lockWaiters, signal, type OverlappingSendDatabase, type SendKit } from './overlapping-send-suite';
import { createContract, getContract, setReviewDelivery } from './repository';
import { compareDraftContent, readContentKey } from './send-content';
import type { ContractFields } from '../types';

// 同一件案件有兩份草稿時，改簽章的席位與送簽不得互等（#1639）。PGlite 版是 seat-lock.test.ts，真實 PostgreSQL 版是 seat-lock.pg.test.ts。
// 改席位走指派的 route，送簽走簽署模組的入口。PGlite 只有一條連線，兩個請求依序執行，只驗結果；互等只在真實 PostgreSQL 測得到。
// 使用的測試檔必須自己 vi.mock('@/lib/current-request-context')，讓 route 讀到 actAsContext 的身分。

export interface SeatLockDatabase {
  driver: TxDriver;
  owner: OverlappingSendDatabase['owner'];
  close(): Promise<void>;
}

const locksContracts = (sql: string) => /org\.contracts/.test(sql) && /FOR (UPDATE|KEY SHARE)/.test(sql);

/** 從現在起第一次鎖合約的查詢執行完之後，在同一個交易裡先執行 `then`，再往下走。`then` 收到那次鎖住幾份合約。 */
function afterFirstContractLock(driver: TxDriver, then: (locked: number) => Promise<void>): TxDriver {
  let done = false;
  return {
    close: () => driver.close(),
    async acquire() {
      const lease = await driver.acquire();
      return {
        release: (broken) => lease.release(broken),
        conn: {
          exec: (sql) => lease.conn.exec(sql),
          async query<T>(sql: string, params?: unknown[]) {
            const result = await lease.conn.query<T>(sql, params);
            if (!done && locksContracts(sql)) {
              done = true;
              await then(result.rows.length);
            }
            return result;
          },
        },
      };
    },
  };
}

/**
 * 讓兩個交易都先鎖到自己的第一份合約，再往下走：沒有固定順序時一定互等。
 * 有固定順序時，第二個交易卡在第一個鎖，看得到有連線在等鎖就放行。
 */
function meetAtFirstContractLock(driver: TxDriver, owner: SeatLockDatabase['owner']): TxDriver {
  let arrived = 0;
  return {
    close: () => driver.close(),
    async acquire() {
      const lease = await driver.acquire();
      let met = false;
      return {
        ...lease,
        release: (broken) => lease.release(broken),
        conn: {
          exec: (sql) => lease.conn.exec(sql),
          async query<T>(sql: string, params?: unknown[]) {
            const result = await lease.conn.query<T>(sql, params);
            if (!met && /org\.contracts/.test(sql) && /FOR UPDATE/.test(sql)) {
              met = true;
              arrived += 1;
              await vi.waitFor(async () => expect(arrived >= 2 || (await lockWaiters(owner)) > 0).toBe(true), { timeout: 5000 });
            }
            return result;
          },
        },
      };
    },
  };
}

export function describeSeatLockOrder(label: string, open: () => Promise<SeatLockDatabase>, options: { concurrentConnections: boolean }): void {
  describe(label, () => {
    let db: SeatLockDatabase;
    let kit: SendKit;
    let org: string;
    let dataDir: string;
    beforeAll(async () => {
      db = await open();
      installTxDriver(db.driver);
      dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seat-lock-'));
      kit = createSendKit({ withTx, owner: db.owner, close: db.close }, dataDir);
      org = await kit.newOrg();
    }, 120_000);
    afterAll(async () => {
      installTxDriver(undefined);
      await db?.close();
      if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
    });

    const run = <T>(fn: (tx: OrgTx) => Promise<T>) => kit.run(org, fn);

    /** 一件轉租案件，有一個已指派的席位與兩份草稿。current 是案件目前的合約：送簽寫回時會鎖住它（lockCase），所以送另一份也碰得到它。 */
    async function caseWithTwoDrafts(current: 'older' | 'newer' = 'newer') {
      const [caseId, partyId] = [newUlid(), newUlid()];
      await db.owner(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '執業人員')`, [partyId, `${partyId.toLowerCase()}@example.com`]);
      const fields = { routing: { caseKind: 'sublease', brokerMediated: false }, landlordName: '甲', landlordEmail: 'l@example.com', tenantName: '乙', tenantEmail: 't@example.com' } as unknown as ContractFields;
      const ids = await run(async (tx) => {
        await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, title) VALUES ($1, $2, 'sublease', 'draft', '測試')`, [caseId, org]);
        const drafts: string[] = [];
        for (let i = 0; i < 2; i += 1) drafts.push(await createContract(tx, { property_id: null, contract_type: 'sublease', fields, case_id: caseId }));
        await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id) VALUES ($1, $2, $3, $4, 'practitioner', 'lease.master_lease.practitioner', 'e', 'm')`, [newUlid(), org, caseId, partyId]);
        return drafts.sort();
      });
      await run(async (tx) => {
        await tx.query(ATTACH_CONTRACT_SQL, [caseId, ids[current === 'older' ? 0 : 1]]);
        await setReviewDelivery(tx, ids[current === 'older' ? 1 : 0], '2026-01-01');
      });
      return { caseId, older: ids[0], newer: ids[1] };
    }
    const clearSeats = async (id: string) => {
      const res = await putPractitioners(new NextRequest('http://localhost/api/contracts/x/practitioners', { method: 'PUT', body: JSON.stringify({ assignments: [] }) }), { params: Promise.resolve({ id }) });
      return { status: res.status, body: (await res.json()) as { code?: string } };
    };
    const seats = (caseId: string) => run(async (tx) => (await tx.query('SELECT 1 FROM org.case_members WHERE case_id = $1 AND slot IS NOT NULL', [caseId])).rows.length);
    /** 從現在起的兩個交易，在鎖到第一份合約之後會合。PGlite 只有一條連線，不會合。 */
    const meetFromNow = () => {
      if (options.concurrentConnections) installTxDriver(meetAtFirstContractLock(db.driver, db.owner));
    };
    beforeEach(() => {
      installTxDriver(db.driver);
      actAsContext({ kind: 'org', orgId: org, hasPracticeEntity: false, userId: newUlid(), partyId: newUlid(), role: 'admin', requestId: 'test' });
    });

    it('兩份草稿同時改席位：兩邊都成功', async () => {
      const { caseId, older, newer } = await caseWithTwoDrafts();
      meetFromNow();
      const [a, b] = await Promise.all([clearSeats(older), clearSeats(newer)]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(await seats(caseId)).toBe(0);
    });

    it('送簽舊草稿、寫回結果的時候改新草稿的席位：不互等，送簽成立', async () => {
      const { caseId, older, newer } = await caseWithTwoDrafts();
      const printed = await run(async (tx) => readContentKey(tx, (await getContract(tx, older))!));
      let edit!: ReturnType<typeof clearSeats>;
      const sending = kit.send(
        { orgId: org, id: older, caseId },
        {
          verifyInTx: async (tx) => void (await compareDraftContent(tx, older, printed)),
          during: async () => {
            meetFromNow();
            edit = clearSeats(newer);
            edit.catch(() => {}); // 斷言之前就失敗時，不當成沒人處理的例外
          },
        },
      );
      await sending.result;
      expect(sending.voided).toEqual([]);
      expect(await kit.stateOf({ orgId: org, id: older, caseId })).toMatchObject({ contract: 'awaiting_tenant', outbox: ['done'] });
      // 改席位先拿到鎖：送簽處理中，擋下。送簽先拿到鎖：等它成立之後才改，舊的那一份已經離開草稿，不受影響
      const edited = await edit;
      expect(edited.status === 200 || edited.body.code === 'contract_sending', JSON.stringify(edited)).toBe(true);
    });

    // 送簽這一邊沒有依編號鎖時：先鎖自己要送的新草稿，寫回案件時再鎖目前的合約（舊草稿），和改席位的順序相反，一定互等（#1641）
    it('目前的合約是舊草稿、送簽新草稿，寫回結果的時候改席位：送簽先依編號鎖住兩份，不互等，送簽成立', async () => {
      const { caseId, older, newer } = await caseWithTwoDrafts('older');
      const printed = await run(async (tx) => readContentKey(tx, (await getContract(tx, newer))!));
      let edit!: ReturnType<typeof clearSeats>;
      let lockedFirst = 0;
      const sending = kit.send(
        { orgId: org, id: newer, caseId },
        {
          verifyInTx: async (tx) => void (await compareDraftContent(tx, newer, printed)),
          // 建立任務之後的第一個合約鎖，是送簽寫回結果的交易。這時才開始改席位，等它真的卡在鎖上，再讓送簽往下走。
          // 改席位在這裡先排好（交易之外），由 locked 放行：在送簽的交易裡直接呼叫，會被當成巢狀的交易
          during: async () => {
            const locked = signal();
            edit = locked.opened.then(() => clearSeats(older));
            edit.catch(() => {});
            installTxDriver(
              afterFirstContractLock(db.driver, async (count) => {
                lockedFirst = count;
                locked.open();
                if (options.concurrentConnections) await vi.waitFor(async () => expect(await lockWaiters(db.owner)).toBeGreaterThan(0), { timeout: 5000 });
              }),
            );
          },
        },
      );
      await sending.result;
      expect(sending.voided).toEqual([]);
      expect(await kit.stateOf({ orgId: org, id: newer, caseId })).toMatchObject({ contract: 'awaiting_tenant', outbox: ['done'] });
      // 改席位等送簽成立之後才往下走。它改的是還在草稿的那一份，不受已送出的那一份影響
      expect(await edit).toMatchObject({ status: 200 });
      expect(lockedFirst, '第一個鎖就鎖住案件的兩份草稿').toBe(2);
    });
  });
}
