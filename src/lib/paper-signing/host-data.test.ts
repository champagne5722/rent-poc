import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { loadPaperContext } from './host';
import { answerConfirmation, readScanLocation, type AnswerInput } from './public';
import { reissueConfirmationLink, revokeConfirmationLink } from './repository';
import { findPendingPaperEvent, paperStageOf, readPaperStatus } from './status';
import { inControl, inOrg, issue, newPaperTask, SNAPSHOT, type PaperTask } from './test-kit';
import { PAPER_NOTICE_VERSION, PAPER_STATEMENT_VERSION } from './texts';

// 紙本簽署業者端的資料層（MIL-249，migration 0050_signing）：對方讀掃描檔的次數上限、計數欄的守門、補送卡住的事件。
// 走 PGlite 的 app_rw 連線，RLS、欄位權限與觸發器照常生效。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
}, 60_000);
afterAll(() => kit.close());
beforeEach(() => kit.reset());

const scan = (code: string) => inControl((tx) => readScanLocation(tx, code));
const answer = (code: string, kind: 'confirmed' | 'declined', overrides: Partial<AnswerInput> = {}) =>
  inControl((tx) =>
    answerConfirmation(tx, code, {
      answer: kind,
      noticeVersion: PAPER_NOTICE_VERSION,
      statementVersion: kind === 'confirmed' ? PAPER_STATEMENT_VERSION : undefined,
      userAgent: 'test',
      ...overrides,
    }),
  );
const vaultReads = async (orgId: string) =>
  (await inOrg(orgId, (tx) => tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE action = 'vault.read'`))).rows.length;
const readCount = async (orgId: string, confirmationId: string) =>
  Number((await inOrg(orgId, (tx) => tx.query<{ n: number }>('SELECT scan_read_count AS n FROM org.paper_confirmations WHERE id = $1', [confirmationId]))).rows[0].n);
/** 以擁有者的身分改一列。表有 FORCE RLS，擁有者也要有組織脈絡。 */
async function asOwnerIn<T>(orgId: string, fn: (query: (sql: string, params?: unknown[]) => Promise<void>) => Promise<T>): Promise<T> {
  try {
    return await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
      await db.query(`SELECT set_config('app.party_id', '00000000000000000000000004', false)`);
      return fn(async (sql, params) => {
        await db.query(sql, params);
      });
    });
  } finally {
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
      await db.query(`SELECT set_config('app.party_id', '', false)`);
    });
  }
}

describe('對方讀掃描檔的次數上限：每個確認連結最多 20 次', () => {
  it('前 20 次回位置並各寫一筆 vault.read。第 21 次回 null，不計數，也不寫稽核事件', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    for (let i = 1; i <= 20; i += 1) {
      expect(await scan(link.code), `第 ${i} 次`).toMatchObject({ objectKey: task.scanKey });
    }
    expect(await vaultReads(task.orgId)).toBe(20);
    expect(await readCount(task.orgId, link.confirmationId)).toBe(20);
    for (let i = 0; i < 3; i += 1) expect(await scan(link.code)).toBeNull();
    expect(await vaultReads(task.orgId)).toBe(20);
    expect(await readCount(task.orgId, link.confirmationId)).toBe(20);
  });

  it('讀滿之後與其他無效連結的回應相同：零列。確認頁資料與回答不受影響', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    for (let i = 0; i < 20; i += 1) await scan(link.code);
    expect(await scan(link.code)).toBeNull();
    expect(await scan('x'.repeat(43))).toBeNull();
    // 其他三個公開函式不寫入任何資料，不加上限：讀滿之後對方仍能確認
    expect((await answer(link.code, 'confirmed'))?.eventType).toBe('completed');
  });

  it('次數是每個連結各自計算：同一個任務的另一位對方不受影響', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a'] });
    const first = await issue(task, 'party_b');
    const second = await issue(task, 'party_a');
    for (let i = 0; i < 20; i += 1) await scan(first.code);
    expect(await scan(first.code)).toBeNull();
    expect(await scan(second.code)).not.toBeNull();
    expect(await readCount(task.orgId, second.confirmationId)).toBe(1);
  });

  it('重發的新連結從 0 起算，舊連結的次數留在舊列', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const old = await issue(task, 'party_b');
    for (let i = 0; i < 20; i += 1) await scan(old.code);
    const fresh = await inOrg(task.orgId, (tx) =>
      reissueConfirmationLink(tx, { paperSigningId: task.signingId, signerId: task.signerIds.party_b!, snapshot: SNAPSHOT }),
    );
    expect(await scan(old.code)).toBeNull();
    expect(await scan(fresh.code)).not.toBeNull();
    expect(await readCount(task.orgId, old.confirmationId)).toBe(20);
    expect(await readCount(task.orgId, fresh.confirmationId)).toBe(1);
  });

  it('無效的讀取不計數也不寫稽核事件：作廢、已有結果、任務已結束、查無此碼', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    expect(await scan(link.code)).not.toBeNull();
    await inOrg(task.orgId, (tx) => revokeConfirmationLink(tx, link.confirmationId));
    expect(await scan(link.code)).toBeNull();
    expect(await scan('a'.repeat(43))).toBeNull();
    expect(await vaultReads(task.orgId)).toBe(1);
    expect(await readCount(task.orgId, link.confirmationId)).toBe(1);

    const other = await newPaperTask(kit, { hostRole: 'party_a' });
    const answered = await issue(other, 'party_b');
    await answer(answered.code, 'confirmed');
    expect(await scan(answered.code)).toBeNull();
    expect(await readCount(other.orgId, answered.confirmationId)).toBe(0);
  });
});

describe('讀取計數欄的守門', () => {
  it('app_rw 不能改計數：沒有欄位權限', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    await scan(link.code);
    await expect(inOrg(task.orgId, (tx) => tx.query('UPDATE org.paper_confirmations SET scan_read_count = 0 WHERE id = $1', [link.confirmationId]))).rejects.toThrow(/permission denied/);
    await expect(
      inOrg(task.orgId, (tx) =>
        tx.query(
          `INSERT INTO org.paper_confirmations (id, org_id, paper_signing_id, signer_id, code_hash, issued_by, snapshot, scan_read_count)
           VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FAV', $1, $2, $3, repeat('b', 64), current_setting('app.party_id', true), $4::jsonb, 0)`,
          [task.orgId, task.signingId, task.signerIds.party_b, JSON.stringify(SNAPSHOT)],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    expect(await readCount(task.orgId, link.confirmationId)).toBe(1);
  });

  it('擁有者也只能一次加一：歸零、一次加二、減少、負數都被觸發器擋下', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    await scan(link.code);
    for (const value of [0, 3, -1, 20]) {
      await expect(
        asOwnerIn(task.orgId, (q) => q('UPDATE org.paper_confirmations SET scan_read_count = $2 WHERE id = $1', [link.confirmationId, value])),
        `改成 ${value}`,
      ).rejects.toThrow(/讀取計數一次只能加一|violates check constraint/);
    }
    expect(await readCount(task.orgId, link.confirmationId)).toBe(1);
    // 一次加一可以
    await asOwnerIn(task.orgId, (q) => q('UPDATE org.paper_confirmations SET scan_read_count = scan_read_count + 1 WHERE id = $1', [link.confirmationId]));
    expect(await readCount(task.orgId, link.confirmationId)).toBe(2);
  });

  it('計數不能與作廢或結果在同一次修改，也不能改別的欄位', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    await expect(
      asOwnerIn(task.orgId, (q) =>
        q(`UPDATE org.paper_confirmations SET scan_read_count = scan_read_count + 1, revoked_at = now(), revoked_by = current_setting('app.party_id') WHERE id = $1`, [link.confirmationId]),
      ),
    ).rejects.toThrow(/讀取計數一次只能加一/);
    await expect(
      asOwnerIn(task.orgId, (q) => q(`UPDATE org.paper_confirmations SET scan_read_count = scan_read_count + 1, code_hash = repeat('c', 64) WHERE id = $1`, [link.confirmationId])),
    ).rejects.toThrow(/不能改作廢與結果以外的欄位/);
    expect(await readCount(task.orgId, link.confirmationId)).toBe(0);
  });

  it('已作廢或已有結果的連結不能再計數', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    await answer(link.code, 'confirmed');
    await expect(
      asOwnerIn(task.orgId, (q) => q('UPDATE org.paper_confirmations SET scan_read_count = scan_read_count + 1 WHERE id = $1', [link.confirmationId])),
    ).rejects.toThrow(/已作廢或已有結果的連結不能再改/);
  });

  it('作廢與結果的既有行為不變：作廢一次、結果一次，其餘欄位不能改', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    expect(await inOrg(task.orgId, (tx) => revokeConfirmationLink(tx, link.confirmationId))).toBe(true);
    expect(await inOrg(task.orgId, (tx) => revokeConfirmationLink(tx, link.confirmationId))).toBe(false);
    const another = await newPaperTask(kit, { hostRole: 'party_a' });
    const answered = await issue(another, 'party_b');
    expect((await answer(answered.code, 'declined'))?.eventType).toBe('declined');
    expect(await answer(answered.code, 'confirmed')).toBeNull();
  });
});

async function contextOf(task: PaperTask) {
  return inOrg(task.orgId, async (tx) => {
    const context = await loadPaperContext(tx, task.contractId);
    return context ? { context, pending: await findPendingPaperEvent(tx, context), status: await readPaperStatus(tx, context) } : null;
  });
}
const setTaskStatus = (task: PaperTask, status: string) => inOrg(task.orgId, (tx) => tx.query('UPDATE org.sign_tasks SET status = $2 WHERE id = $1', [task.taskId, status]));

describe('補送卡住的事件：確認紀錄已經足以完成或已有否認，任務仍在簽署中', () => {
  it('還在等對方：沒有事件。只有一位確認、另一位沒有連結或還沒回答都不補送', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a'] });
    expect((await contextOf(task))!.pending).toBeNull();
    const first = await issue(task, 'party_b');
    await issue(task, 'party_a');
    await answer(first.code, 'confirmed');
    expect((await contextOf(task))!.pending).toBeNull();
  });

  it('全部對方都確認：補送 completed，去重鍵與公開入口最後一位確認時回的相同', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a'] });
    const first = await issue(task, 'party_b');
    const second = await issue(task, 'party_a');
    await answer(first.code, 'confirmed');
    const last = await answer(second.code, 'confirmed');
    expect(last).toMatchObject({ eventType: 'completed', eventKey: `${second.confirmationId}:completed` });
    const { pending } = (await contextOf(task))!;
    expect(pending).not.toBeNull();
    expect(pending!.result).toMatchObject({
      eventType: 'completed',
      eventKey: last!.eventKey,
      taskRef: task.taskRef,
      confirmationId: second.confirmationId,
    });
    expect(Math.abs(pending!.result.occurredAt.getTime() - last!.occurredAt.getTime())).toBeLessThan(1000);
  });

  it('只有一位對方（自管租賃）：確認之後補送 completed，去重鍵是這位的連結編號', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    const result = await answer(link.code, 'confirmed');
    const { pending } = (await contextOf(task))!;
    expect(pending!.result).toMatchObject({ eventType: 'completed', eventKey: result!.eventKey, outcome: 'confirmed' });
  });

  it('有人否認：補送 declined，去重鍵是「連結編號:declined」，與公開入口相同', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a'] });
    const first = await issue(task, 'party_b');
    await issue(task, 'party_a');
    const declined = await answer(first.code, 'declined', { reason: '不是我簽的' });
    const { pending } = (await contextOf(task))!;
    expect(pending!.result).toMatchObject({ eventType: 'declined', eventKey: declined!.eventKey, outcome: 'declined', confirmationId: first.confirmationId });
    expect(declined!.eventKey).toBe(`${first.confirmationId}:declined`);
  });

  it('作廢的連結不算：一位確認、另一位的連結被作廢（沒有未作廢的連結），不足以完成', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a'] });
    const first = await issue(task, 'party_b');
    const second = await issue(task, 'party_a');
    await answer(first.code, 'confirmed');
    await inOrg(task.orgId, (tx) => revokeConfirmationLink(tx, second.confirmationId));
    expect((await contextOf(task))!.pending).toBeNull();
    // 重發的新連結還沒有回答，也不足以完成
    await inOrg(task.orgId, (tx) => reissueConfirmationLink(tx, { paperSigningId: task.signingId, signerId: task.signerIds.party_a!, snapshot: SNAPSHOT }));
    expect((await contextOf(task))!.pending).toBeNull();
  });

  it('任務已結束、或還沒有紙本簽署登記：沒有事件', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    await answer(link.code, 'confirmed');
    expect((await contextOf(task))!.pending).not.toBeNull();
    await setTaskStatus(task, 'completed');
    expect((await contextOf(task))!.pending).toBeNull();
    await setTaskStatus(task, 'voided');
    expect((await contextOf(task))!.pending).toBeNull();
  });
});

describe('狀態與階段', () => {
  it('每位對方席位的狀態，不含連結碼與雜湊', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a'] });
    const first = await issue(task, 'party_b');
    const { status } = (await contextOf(task))!;
    expect(status).toMatchObject({ stage: 'awaiting_confirmation', taskStatus: 'in_progress', signing: { id: task.signingId, signedOn: '2026-11-01' } });
    expect(status.seats.map((s) => [s.role, s.status])).toEqual([
      ['party_b', 'pending'],
      ['party_a', 'no_link'],
    ]);
    expect(status.seats[0]).toMatchObject({ roleTitle: expect.any(String), confirmationId: first.confirmationId });
    const text = JSON.stringify(status);
    expect(text).not.toContain(first.code);
    expect(text).not.toContain('code_hash');
  });

  it('階段由任務狀態與有沒有紙本簽署登記算出', () => {
    expect(paperStageOf('in_progress', false)).toBe('awaiting_scan');
    expect(paperStageOf('in_progress', true)).toBe('awaiting_confirmation');
    expect(paperStageOf('completed', true)).toBe('completed');
    expect(paperStageOf('declined', true)).toBe('declined');
    expect(paperStageOf('voided', false)).toBe('voided');
    expect(paperStageOf('voided', true)).toBe('voided');
  });
});
