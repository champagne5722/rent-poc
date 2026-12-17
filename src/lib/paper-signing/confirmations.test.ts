import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashConfirmationCode } from './code';
import {
  answerConfirmation,
  readScanLocation,
  userAgentSha256,
  viewConfirmation,
  type AnswerInput,
} from './public';
import {
  ConfirmationAlreadyAnsweredError,
  getPaperSigningByTask,
  issueConfirmationLink,
  listCounterpartSeats,
  listSeatConfirmations,
  reissueConfirmationLink,
  revokeConfirmationLink,
} from './repository';
import { PAPER_NOTICE_VERSION, PAPER_STATEMENT_VERSION } from './texts';
import { ageConfirmation, inControl, inOrg, issue, newPaperTask, SNAPSHOT } from './test-kit';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';

// 紙本簽署的確認連結資料段（MIL-248，migration 0050_signing）：表的守門、四個公開入口的定義者函式、冪等與序列化。
// 走 PGlite 的 app_rw 連線，RLS、欄位權限與觸發器照常生效。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
}, 60_000);
afterAll(() => kit.close());
beforeEach(() => kit.reset());

const confirm = (code: string, overrides: Partial<AnswerInput> = {}) =>
  inControl((tx) =>
    answerConfirmation(tx, code, {
      answer: 'confirmed',
      noticeVersion: PAPER_NOTICE_VERSION,
      statementVersion: PAPER_STATEMENT_VERSION,
      userAgent: 'test-agent',
      ...overrides,
    }),
  );
const decline = (code: string, reason?: string) =>
  inControl((tx) =>
    answerConfirmation(tx, code, { answer: 'declined', noticeVersion: PAPER_NOTICE_VERSION, reason, userAgent: 'test-agent' }),
  );
const view = (code: string) => inControl((tx) => viewConfirmation(tx, code));
const scan = (code: string) => inControl((tx) => readScanLocation(tx, code));

const rowOf = async (orgId: string, id: string) =>
  (await inOrg(orgId, (tx) => tx.query<Record<string, unknown>>('SELECT * FROM org.paper_confirmations WHERE id = $1', [id]))).rows[0];
const routeCount = () =>
  kit.asOwner(async (db) => Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM control.paper_confirmation_routes')).rows[0].n));
const auditActions = async (orgId: string) =>
  (await inOrg(orgId, (tx) => tx.query<{ action: string; object_type: string; payload: Record<string, unknown> }>('SELECT action, object_type, payload FROM audit.events ORDER BY seq'))).rows;
const setTaskStatus = (orgId: string, taskId: string, status: string) =>
  inOrg(orgId, (tx) => tx.query('UPDATE org.sign_tasks SET status = $2 WHERE id = $1', [taskId, status]));

describe('紙本簽署登記的守門', () => {
  it('寫入後讀得回來：簽署日、主辦方席位、掃描檔位置與雜湊', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const row = await inOrg(task.orgId, (tx) => getPaperSigningByTask(tx, task.taskId));
    expect(row).toMatchObject({ id: task.signingId, signedOn: '2026-11-01', hostRole: 'party_a', scanKey: task.scanKey, scanByteSize: 10 });
    expect(task.scanKey).toBe(`org/${task.orgId}/paper-scans/${task.signingId}/scan.pdf`);
  });

  it('只增不改：app_rw 沒有 UPDATE 與 DELETE 權限，TRUNCATE 也被擋下', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    await expect(inOrg(task.orgId, (tx) => tx.query('UPDATE org.paper_signings SET signed_on = signed_on'))).rejects.toThrow(/permission denied/);
    await expect(inOrg(task.orgId, (tx) => tx.query('DELETE FROM org.paper_signings'))).rejects.toThrow(/permission denied/);
    await expect(inOrg(task.orgId, (tx) => tx.query('TRUNCATE org.paper_signings'))).rejects.toThrow(/permission denied/);
  });

  it('擁有者也不能改或刪：觸發器擋下', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    await expect(
      kit.asOwner(async (db) => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [task.orgId]);
        await db.query('UPDATE org.paper_signings SET signed_on = signed_on');
      }),
    ).rejects.toThrow(/只增不改/);
    await kit.asOwner((db) => db.query(`SELECT set_config('app.org_id', '', false)`));
  });

  it('任務必須是紙本方式送簽的合約', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const other = newUlid();
    await expect(
      inOrg(task.orgId, async (tx) => {
        const taskId = newUlid();
        // 合約編號每次都取新的 ULID。曾經把 task.contractId 的末碼改成 0，末碼剛好是 0 時會與 newPaperTask 建的任務撞 (org_id, subject_type, subject_id) 唯一鍵，約 1/32 機率。
        await tx.query(
          `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $3, 'contract', $4)`,
          [taskId, task.orgId, newUlid(), newUlid()],
        );
        await tx.query(
          `INSERT INTO org.paper_signings (id, org_id, sign_task_id, signed_on, declared_scan_complete, declared_counterparty_informed, declared_authorized,
             declaration_version, host_role, scan_key, scan_sha256, scan_byte_size, uploaded_by)
           VALUES ($1, $2, $3, '2026-11-01', true, true, true, 'v1', 'party_a', $4, repeat('a', 64), 1, current_setting('app.party_id', true))`,
          [other, task.orgId, taskId, `org/${task.orgId}/paper-scans/${other}/scan.pdf`],
        );
      }),
    ).rejects.toThrow(/只有紙本方式送簽的合約/);
  });

  it('簽署日不得晚於今天，必須至少有一位對方', async () => {
    await expect(newPaperTask(kit, { hostRole: 'party_a', signedOn: '2999-01-01' })).rejects.toThrow(/簽署日不得晚於今天/);
    // 主辦方是 party_a，簽署人只有 party_a 與專任管理人員：沒有對方
    await expect(newPaperTask(kit, { hostRole: 'party_a', seats: ['party_a', 'practitioner'] })).rejects.toThrow(/沒有需要確認的對方/);
  });

  it('上傳者必須是目前請求的使用者，掃描檔的鍵必須在自己組織與自己的紀錄之下', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const insert = (key: string, uploader: string) =>
      inOrg(task.orgId, async (tx) => {
        const taskId = newUlid();
        const contractId = newUlid();
        await tx.query('INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)', [contractId, task.orgId]);
        await tx.query(
          `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'paper', $3, 'contract', $4)`,
          [taskId, task.orgId, newUlid(), contractId],
        );
        await tx.query(`INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email) VALUES ($1, $2, $3, 0, 'party_b', 'x', 'x@example.com')`, [
          newUlid(),
          task.orgId,
          taskId,
        ]);
        await tx.query(
          `INSERT INTO org.paper_signings (id, org_id, sign_task_id, signed_on, declared_scan_complete, declared_counterparty_informed, declared_authorized,
             declaration_version, host_role, scan_key, scan_sha256, scan_byte_size, uploaded_by)
           VALUES ($1, $2, $3, '2026-11-01', true, true, true, 'v1', 'party_a', $4, repeat('a', 64), 1, $5)`,
          [newUlid(), task.orgId, taskId, key, uploader],
        );
      });
    await expect(insert('org/other/paper-scans/x/scan.pdf', newUlid())).rejects.toThrow();
    await expect(insert(`org/${kit.orgB}/paper-scans/x/scan.pdf`, '00000000000000000000000004')).rejects.toThrow(/paper_signings_scan_key_prefix/);
  });
});

describe('確認連結的守門', () => {
  it('發出的連結：碼只回一次、資料庫只存雜湊、期限 7 天、路由列同時寫入', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    expect(link.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(link.path).toBe(`/confirm/${link.code}`);
    const row = await rowOf(task.orgId, link.confirmationId);
    expect(row.code_hash).toBe(hashConfirmationCode(link.code));
    expect(JSON.stringify(row)).not.toContain(link.code);
    const days = (new Date(row.expires_at as string).getTime() - new Date(row.created_at as string).getTime()) / 86_400_000;
    expect(days).toBeCloseTo(7, 5);
    expect(link.expiresAt.getTime()).toBe(new Date(row.expires_at as string).getTime());
    expect(await routeCount()).toBe(1);
  });

  it('呼叫端不能指定期限、作廢與結果：沒有這些欄位的寫入權限', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    await expect(
      inOrg(task.orgId, (tx) =>
        tx.query(
          `INSERT INTO org.paper_confirmations (id, org_id, paper_signing_id, signer_id, code_hash, issued_by, snapshot, expires_at)
           VALUES ($1, $2, $3, $4, repeat('b', 64), current_setting('app.party_id', true), $5::jsonb, now() + interval '99 days')`,
          [newUlid(), task.orgId, task.signingId, task.signerIds.party_b, JSON.stringify(SNAPSHOT)],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    const link = await issue(task, 'party_b');
    await expect(
      inOrg(task.orgId, (tx) =>
        tx.query(`UPDATE org.paper_confirmations SET outcome = 'confirmed', outcome_at = now() WHERE id = $1`, [link.confirmationId]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      inOrg(task.orgId, (tx) => tx.query(`UPDATE org.paper_confirmations SET expires_at = now() + interval '99 days' WHERE id = $1`, [link.confirmationId])),
    ).rejects.toThrow(/permission denied/);
    await expect(inOrg(task.orgId, (tx) => tx.query('DELETE FROM org.paper_confirmations'))).rejects.toThrow(/permission denied/);
  });

  it('只能發給對方的席位：主辦方自己、專任管理人員與別的任務的簽署人都被拒', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const snapshot = SNAPSHOT;
    const other = await newPaperTask(kit, { hostRole: 'party_a' });
    for (const signerId of [task.signerIds.party_a!, task.signerIds.practitioner!, other.signerIds.party_b!]) {
      await expect(
        inOrg(task.orgId, (tx) => issueConfirmationLink(tx, { paperSigningId: task.signingId, signerId, snapshot })),
      ).rejects.toThrow(/確認連結只能發給對方的席位/);
    }
  });

  it('一個席位同時只有一個未作廢的連結', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    await issue(task, 'party_b');
    await expect(issue(task, 'party_b')).rejects.toThrow(/paper_confirmations_one_live_per_seat/);
  });

  it('任務已結束後不能發連結', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    await setTaskStatus(task.orgId, task.taskId, 'voided');
    await expect(issue(task, 'party_b')).rejects.toThrow(/簽署任務已結束/);
  });

  it('快照的鍵集合固定：缺鍵、多鍵與非字串都被拒', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const bad = [
      { ...SNAPSHOT, extra: 'x' },
      Object.fromEntries(Object.entries(SNAPSHOT).filter(([key]) => key !== 'seat_title')),
      { ...SNAPSHOT, party_a_name: 123 },
      { ...SNAPSHOT, practice_name: 'x'.repeat(301) },
    ];
    for (const snapshot of bad) {
      await expect(
        inOrg(task.orgId, (tx) =>
          issueConfirmationLink(tx, { paperSigningId: task.signingId, signerId: task.signerIds.party_b!, snapshot: snapshot as never }),
        ),
      ).rejects.toThrow(/paper_confirmations_snapshot_check/);
    }
  });

  it('作廢只能做一次，作廢後不能再改，有結果的連結不能作廢', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    await expect(inOrg(task.orgId, (tx) => revokeConfirmationLink(tx, link.confirmationId))).resolves.toBe(true);
    await expect(inOrg(task.orgId, (tx) => revokeConfirmationLink(tx, link.confirmationId))).resolves.toBe(false);
    await expect(
      inOrg(task.orgId, (tx) => tx.query(`UPDATE org.paper_confirmations SET revoked_at = now() WHERE id = $1`, [link.confirmationId])),
    ).rejects.toThrow(/不能再改/);

    const second = await issue(task, 'party_b');
    await confirm(second.code);
    await expect(inOrg(task.orgId, (tx) => revokeConfirmationLink(tx, second.confirmationId))).resolves.toBe(false);
  });

  it('擁有者也不能改結果以外的欄位，已有結果的列也不能再改', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    await confirm(link.code);
    const asOwnerIn = (sql: string) =>
      kit.asOwner(async (db) => {
        try {
          await db.query(`SELECT set_config('app.org_id', $1, false)`, [task.orgId]);
          await db.query(sql, [link.confirmationId]);
        } finally {
          await db.query(`SELECT set_config('app.org_id', '', false)`);
        }
      });
    await expect(asOwnerIn(`UPDATE org.paper_confirmations SET code_hash = repeat('c', 64) WHERE id = $1`)).rejects.toThrow(/只增不改/);
    await expect(asOwnerIn(`UPDATE org.paper_confirmations SET outcome = 'declined', statement_version = NULL WHERE id = $1`)).rejects.toThrow(/只增不改/);
    await expect(asOwnerIn(`DELETE FROM org.paper_confirmations WHERE id = $1`)).rejects.toThrow(/只增不改/);
  });

  it('重發：舊碼立刻無效，新碼有效，已回答的席位不能重發', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const first = await issue(task, 'party_b');
    expect(await view(first.code)).not.toBeNull();
    const second = await inOrg(task.orgId, (tx) =>
      reissueConfirmationLink(tx, { paperSigningId: task.signingId, signerId: task.signerIds.party_b!, snapshot: SNAPSHOT }),
    );
    expect(second.code).not.toBe(first.code);
    expect(await view(first.code)).toBeNull();
    expect(await confirm(first.code)).toBeNull();
    expect(await view(second.code)).not.toBeNull();
    expect(await routeCount()).toBe(2);

    await confirm(second.code);
    await expect(
      inOrg(task.orgId, (tx) =>
        reissueConfirmationLink(tx, { paperSigningId: task.signingId, signerId: task.signerIds.party_b!, snapshot: SNAPSHOT }),
      ),
    ).rejects.toBeInstanceOf(ConfirmationAlreadyAnsweredError);
  });

  it('逾期的連結可以重發（舊列未作廢但已過期，由重發作廢）', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const first = await issue(task, 'party_b');
    await ageConfirmation(kit, task.orgId, first.confirmationId, 8);
    const second = await inOrg(task.orgId, (tx) =>
      reissueConfirmationLink(tx, { paperSigningId: task.signingId, signerId: task.signerIds.party_b!, snapshot: SNAPSHOT }),
    );
    expect(await view(second.code)).not.toBeNull();
  });
});

describe('公開入口的回應', () => {
  it('確認頁資料：只有固定的欄位，沒有任何編號、組織、位置與別的對方的狀態', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a'] });
    const link = await issue(task, 'party_b');
    const result = await view(link.code);
    expect(result).toEqual({
      practiceName: '測試業者',
      documentName: '住宅租賃契約書',
      partyATitle: '出租人',
      partyAName: '林屋主',
      partyBTitle: '承租人',
      partyBName: '王小明',
      propertyAddress: '台北市大安區測試路 1 號',
      signedOn: '2026-11-01',
      seatTitle: '承租人',
    });
    expect(Object.keys(result!).sort()).toEqual(
      ['documentName', 'partyAName', 'partyATitle', 'partyBName', 'partyBTitle', 'practiceName', 'propertyAddress', 'seatTitle', 'signedOn'],
    );
  });

  it('快照多出來的鍵不會外洩：函式只讀固定的鍵（資料庫的 CHECK 已擋，這裡確認函式本身的回傳欄位）', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    const columns = await inControl((tx) => tx.query('SELECT * FROM org.paper_confirmation_view($1)', [hashConfirmationCode(link.code)]));
    expect(Object.keys(columns.rows[0]).sort()).toEqual(
      ['document_name', 'party_a_name', 'party_a_title', 'party_b_name', 'party_b_title', 'practice_name', 'property_address', 'seat_title', 'signed_on'],
    );
  });

  it('無效的原因都回零列：格式錯誤、查無此碼、過期、作廢、已用過、任務已結束', async () => {
    const t = await newPaperTask(kit, { hostRole: 'party_a' });
    const valid = await issue(t, 'party_b');

    const expired = await newPaperTask(kit, { hostRole: 'party_a' });
    const expiredLink = await issue(expired, 'party_b');
    await ageConfirmation(kit, expired.orgId, expiredLink.confirmationId, 8);

    const revoked = await newPaperTask(kit, { hostRole: 'party_a' });
    const revokedLink = await issue(revoked, 'party_b');
    await inOrg(revoked.orgId, (tx) => revokeConfirmationLink(tx, revokedLink.confirmationId));

    const used = await newPaperTask(kit, { hostRole: 'party_a' });
    const usedLink = await issue(used, 'party_b');
    await confirm(usedLink.code);

    const ended = await newPaperTask(kit, { hostRole: 'party_a' });
    const endedLink = await issue(ended, 'party_b');
    await setTaskStatus(ended.orgId, ended.taskId, 'voided');

    const unknown = 'Z'.repeat(43);
    for (const code of [unknown, expiredLink.code, revokedLink.code, usedLink.code, endedLink.code]) {
      expect(await view(code), code).toBeNull();
      expect(await scan(code), code).toBeNull();
    }
    // 回應形狀逐位元相同：直接比函式回的列
    const raw = (code: string) => inControl((tx) => tx.query('SELECT * FROM org.paper_confirmation_view($1)', [hashConfirmationCode(code)]));
    const shapes = await Promise.all([unknown, expiredLink.code, revokedLink.code, usedLink.code, endedLink.code].map(raw));
    for (const shape of shapes) expect(shape.rows).toEqual([]);
    // 格式錯誤的雜湊也是零列
    const malformed = await inControl((tx) => tx.query(`SELECT * FROM org.paper_confirmation_view('not-a-hash')`));
    expect(malformed.rows).toEqual([]);
    // 有效的那一個仍然有效
    expect(await view(valid.code)).not.toBeNull();
  });

  it('必須在 control 脈絡呼叫：組織脈絡呼叫被拒（42501），呼叫後 app.org_id 還原為空', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    const hash = hashConfirmationCode(link.code);
    for (const sql of [
      'SELECT * FROM org.paper_confirmation_view($1)',
      `SELECT * FROM org.answer_paper_confirmation($1, 'confirmed', 'n1', 's1', NULL, repeat('a', 64))`,
      'SELECT * FROM org.read_paper_scan($1)',
    ]) {
      await expect(inOrg(task.orgId, (tx) => tx.query(sql, [hash]))).rejects.toMatchObject({ code: '42501' });
    }
    const after = await inControl(async (tx) => {
      await tx.query('SELECT * FROM org.paper_confirmation_view($1)', [hash]);
      await tx.query('SELECT * FROM org.read_paper_scan($1)', [hash]);
      return (await tx.query<{ v: string }>(`SELECT coalesce(current_setting('app.org_id', true), '') AS v`)).rows[0].v;
    });
    expect(after).toBe('');
  });

  it('偽造的路由列讀不到別的組織的資料：路由指到的列必須有相同的碼雜湊', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    const forgedHash = 'd'.repeat(64);
    await kit.asOwner((db) =>
      db.query('INSERT INTO control.paper_confirmation_routes (code_hash, org_id, confirmation_id) VALUES ($1, $2, $3)', [
        forgedHash,
        task.orgId,
        link.confirmationId,
      ]),
    );
    const raw = await inControl((tx) => tx.query('SELECT * FROM org.paper_confirmation_view($1)', [forgedHash]));
    expect(raw.rows).toEqual([]);
    // 路由指向別的組織：在別的組織脈絡裡找不到這個連結
    const crossHash = 'e'.repeat(64);
    await kit.asOwner((db) =>
      db.query('INSERT INTO control.paper_confirmation_routes (code_hash, org_id, confirmation_id) VALUES ($1, $2, $3)', [
        crossHash,
        kit.orgB,
        link.confirmationId,
      ]),
    );
    expect((await inControl((tx) => tx.query('SELECT * FROM org.paper_confirmation_view($1)', [crossHash]))).rows).toEqual([]);
    expect(await inControl((tx) => tx.query('SELECT * FROM org.answer_paper_confirmation($1, $2, $3, $4, NULL, $5)', [crossHash, 'confirmed', 'n1', 's1', 'a'.repeat(64)]))).toMatchObject({ rows: [] });
  });

  it('別的組織與承租人脈絡讀不到這兩張表，app_rw 沒有路由表的權限', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    await issue(task, 'party_b');
    for (const table of ['org.paper_signings', 'org.paper_confirmations']) {
      expect((await inOrg(kit.orgB, (tx) => tx.query(`SELECT * FROM ${table}`))).rows).toEqual([]);
    }
    await expect(inControl((tx) => tx.query('SELECT * FROM control.paper_confirmation_routes'))).rejects.toThrow(/permission denied/);
    await expect(inControl((tx) => tx.query('SELECT * FROM org.paper_confirmations'))).resolves.toMatchObject({ rows: [] });
  });
});

describe('確認與否認', () => {
  it('只有一位對方：確認後送完成事件，紀錄含告知版本、確認文字版本、時間與使用者代理的雜湊', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    const result = await confirm(link.code, { userAgent: 'Mozilla/5.0 test' });
    expect(result).toMatchObject({
      confirmationId: link.confirmationId,
      outcome: 'confirmed',
      taskRef: task.taskRef,
      eventType: 'completed',
      eventKey: `${link.confirmationId}:completed`,
    });
    const row = await rowOf(task.orgId, link.confirmationId);
    expect(row).toMatchObject({
      outcome: 'confirmed',
      notice_version: PAPER_NOTICE_VERSION,
      statement_version: PAPER_STATEMENT_VERSION,
      decline_reason: null,
      request_ua_sha256: userAgentSha256('Mozilla/5.0 test'),
    });
    expect(row.outcome_at).toBeTruthy();
    // 不存 IP，也不存使用者代理原文
    expect(JSON.stringify(row)).not.toContain('Mozilla');
  });

  it('代管租賃兩位對方：各自確認，第二位確認後才送完成事件', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a'] });
    const tenant = await issue(task, 'party_b');
    const owner = await issue(task, 'party_a');

    const first = await confirm(tenant.code);
    expect(first).toMatchObject({ outcome: 'confirmed', eventType: null, eventKey: null });
    const second = await confirm(owner.code);
    expect(second).toMatchObject({ outcome: 'confirmed', eventType: 'completed', eventKey: `${owner.confirmationId}:completed` });
  });

  it('只發了一位的連結，另一位還沒確認：不送完成事件（對方席位由簽署人決定，不是由已發的連結決定）', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a'] });
    const tenant = await issue(task, 'party_b');
    expect(await confirm(tenant.code)).toMatchObject({ eventType: null });
    const seats = await inOrg(task.orgId, (tx) => listCounterpartSeats(tx, task.signingId));
    expect(seats.map((s) => s.role)).toEqual(['party_b', 'party_a']);
  });

  it('一位否認：送拒簽事件，原因只存在確認紀錄', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a'] });
    const tenant = await issue(task, 'party_b');
    const owner = await issue(task, 'party_a');
    const first = await decline(tenant.code, '  這不是我簽的  ');
    expect(first).toMatchObject({ outcome: 'declined', eventType: 'declined', eventKey: `${tenant.confirmationId}:declined` });
    const row = await rowOf(task.orgId, tenant.confirmationId);
    expect(row).toMatchObject({ outcome: 'declined', decline_reason: '這不是我簽的', statement_version: null });
    // 另一位之後確認：不會變成完成
    expect(await confirm(owner.code)).toMatchObject({ outcome: 'confirmed', eventType: null });
  });

  it('同一個碼用相同的答案再送一次是冪等：不新增資料，回相同的結果與去重鍵', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a'] });
    const tenant = await issue(task, 'party_b');
    const owner = await issue(task, 'party_a');
    await confirm(tenant.code);
    const finished = await confirm(owner.code);
    const before = await rowOf(task.orgId, owner.confirmationId);

    const again = await confirm(owner.code);
    expect(again).toEqual(finished);
    // 先確認的那一位重送，去重鍵與最後一位確認的相同
    const tenantAgain = await confirm(tenant.code);
    expect(tenantAgain).toMatchObject({ eventType: 'completed', eventKey: finished!.eventKey });
    expect(await rowOf(task.orgId, owner.confirmationId)).toEqual(before);
    expect(await inOrg(task.orgId, (tx) => tx.query('SELECT 1 FROM org.paper_confirmations'))).toMatchObject({ rowCount: 2 });
  });

  it('答案不能改：確認過的碼否認、否認過的碼確認，都回零列，紀錄不變', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a'] });
    const tenant = await issue(task, 'party_b');
    const owner = await issue(task, 'party_a');
    await confirm(tenant.code);
    await decline(owner.code);
    expect(await decline(tenant.code)).toBeNull();
    expect(await confirm(owner.code)).toBeNull();
    expect((await rowOf(task.orgId, tenant.confirmationId)).outcome).toBe('confirmed');
    expect((await rowOf(task.orgId, owner.confirmationId)).outcome).toBe('declined');
  });

  it('逾期不視為確認：過期的連結不接受回答，不寫任何東西，也不送事件', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    await ageConfirmation(kit, task.orgId, link.confirmationId, 8);
    expect(await confirm(link.code)).toBeNull();
    expect(await decline(link.code)).toBeNull();
    const row = await rowOf(task.orgId, link.confirmationId);
    expect(row).toMatchObject({ outcome: null, outcome_at: null, notice_version: null, statement_version: null });
    const seats = await inOrg(task.orgId, (tx) => listSeatConfirmations(tx, task.signingId));
    expect(seats.map((s) => s.status)).toEqual(['expired']);
  });

  it('任務已結束（撤回）後不接受第一次回答', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    await setTaskStatus(task.orgId, task.taskId, 'voided');
    expect(await confirm(link.code)).toBeNull();
  });

  it('輸入形狀不對丟 22023，在查碼之前檢查，與碼是否有效無關', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    for (const code of [link.code, 'Z'.repeat(43)]) {
      await expect(confirm(code, { noticeVersion: 'bad version' })).rejects.toMatchObject({ code: '22023' });
      await expect(confirm(code, { statementVersion: undefined })).rejects.toMatchObject({ code: '22023' });
      await expect(decline(code, 'x'.repeat(201))).rejects.toMatchObject({ code: '22023' });
    }
  });

  it('兩位對方同時確認：完成事件只出現一次（鎖紙本簽署列，依序處理）', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a'] });
    const tenant = await issue(task, 'party_b');
    const owner = await issue(task, 'party_a');
    const results = await Promise.all([confirm(tenant.code), confirm(owner.code)]);
    expect(results.filter((r) => r?.eventType === 'completed')).toHaveLength(1);
    expect(new Set(results.filter((r) => r?.eventType === 'completed').map((r) => r!.eventKey)).size).toBe(1);
  });

  it('業者端看每位對方的狀態：沒有連結、待確認、已確認、已否認', async () => {
    const task = await newPaperTask(kit, { hostRole: null, seats: ['party_b', 'party_a', 'practitioner'] });
    expect((await inOrg(task.orgId, (tx) => listSeatConfirmations(tx, task.signingId))).map((s) => s.status)).toEqual(['no_link', 'no_link']);
    const tenant = await issue(task, 'party_b');
    const owner = await issue(task, 'party_a');
    expect((await inOrg(task.orgId, (tx) => listSeatConfirmations(tx, task.signingId))).map((s) => s.status)).toEqual(['pending', 'pending']);
    await confirm(tenant.code);
    await decline(owner.code);
    const seats = await inOrg(task.orgId, (tx) => listSeatConfirmations(tx, task.signingId));
    expect(seats.map((s) => [s.role, s.status, s.noticeVersion])).toEqual([
      ['party_b', 'confirmed', PAPER_NOTICE_VERSION],
      ['party_a', 'declined', PAPER_NOTICE_VERSION],
    ]);
  });
});

describe('對方讀掃描檔', () => {
  it('有效的連結：回位置、雜湊與大小，每次讀取在簽署任務所屬組織的鏈寫一筆 vault.read', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    const first = await scan(link.code);
    expect(first).toEqual({ objectKey: task.scanKey, sha256: 'a'.repeat(64), byteSize: 10 });
    await scan(link.code);
    const reads = (await auditActions(task.orgId)).filter((e) => e.action === 'vault.read');
    expect(reads).toHaveLength(2);
    expect(reads[0]).toMatchObject({
      object_type: 'paper_signing',
      payload: { confirmation_id: link.confirmationId, reader: 'counterparty' },
    });
    expect(JSON.stringify(reads)).not.toContain(task.scanKey);
    // 別的組織的鏈沒有這些事件
    expect((await auditActions(kit.orgB)).filter((e) => e.action === 'vault.read')).toEqual([]);
  });

  it('無效的連結不寫稽核事件', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    await inOrg(task.orgId, (tx) => revokeConfirmationLink(tx, link.confirmationId));
    expect(await scan(link.code)).toBeNull();
    expect(await scan('Z'.repeat(43))).toBeNull();
    expect((await auditActions(task.orgId)).filter((e) => e.action === 'vault.read')).toEqual([]);
  });

  it('已經回答的連結讀不到掃描檔', async () => {
    const task = await newPaperTask(kit, { hostRole: 'party_a' });
    const link = await issue(task, 'party_b');
    await confirm(link.code);
    expect(await scan(link.code)).toBeNull();
  });
});
