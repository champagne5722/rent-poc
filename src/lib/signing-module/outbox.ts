import { newUlid } from '../pg/ulid';
import { keepTxWrites, type OrgTx } from '../pg/with-tx';
import type { SigningSubject, SigningSubjectType } from './provider';

// outbox 的儲存（ADR-0020 決議 5、6，MIL-85）。表與狀態的意義見 db/migrations/0050_signing.sql。
// 這裡只管資料列的狀態轉移，不呼叫服務商。派送在 module.ts，排程重試（drain-outbox）在 src/lib/jobs/jobs.ts（MIL-86）。

/**
 * outbox 的全部動作。清單必須和資料庫的 outbox_action_check 一致：
 * 新增動作時加在這裡，並重設 org.outbox 的 CHECK，清單取所有已有動作的聯集。
 */
export const OUTBOX_ACTIONS = [
  'create_sign_task',
  'void_sign_task',
  'resend_sign_task',
  'save_sign_task_files',
  'send_email',
] as const;
export type OutboxAction = (typeof OUTBOX_ACTIONS)[number];

/** 簽署模組自己派送的動作。簽署模組的 drain 只處理這些，其他動作（例如通知 email）由各自的模組派送。 */
export const SIGN_TASK_ACTIONS: readonly OutboxAction[] = [
  'create_sign_task',
  'void_sign_task',
  'resend_sign_task',
  'save_sign_task_files',
];
export type OutboxStatus = 'pending' | 'sending' | 'done' | 'failed' | 'dead' | 'skipped';

/** 首次派送之外最多再重試的次數。用完轉 dead，進人工處理清單（ADR-0020 決議 6）。 */
export const OUTBOX_MAX_RETRIES = 5;

/**
 * 認領後超過這段時間沒有結果，視為派送中斷（程序終止、連線中斷）。
 * 資料庫的 org.sending_time_limit()（migration 0522）是同一個數字：送簽處理中不得改草稿、不得換說明書的檔案、暫時佔用期間都用它。改一邊必須改另一邊，測試會比對。
 */
export const OUTBOX_STALE_MS = 10 * 60 * 1000;

/** 建立簽署任務失敗不自動重試：點點簽沒有冪等鍵，重試會多建任務。 */
const RETRYABLE: Record<OutboxAction, boolean> = {
  create_sign_task: false,
  void_sign_task: true,
  resend_sign_task: true,
  // 保存文件是向服務商下載再寫入 FileStore，重做不會有副作用（已保存的種類會略過）
  save_sign_task_files: true,
  // 寄信失敗可以重試。寄出後平台沒記下來時可能重複寄（至少一次，MIL-120）
  send_email: true,
};

/** 排進 outbox 的對象。簽署動作是簽署標的，其他動作（例如 send_email）由各自的模組決定 type。 */
export interface OutboxSubject {
  type: string;
  id: string;
}

export interface OutboxRow {
  id: string;
  action: OutboxAction;
  subject: SigningSubject;
  status: OutboxStatus;
  attempts: number;
  lastError: string | null;
  providerTaskRef: string | null;
  // 重寄的收件人 email（小寫）。只有 resend_sign_task 列有值，排入時記下，重試時比對當前簽署人
  targetEmail: string | null;
}

interface Row {
  id: string;
  action: OutboxAction;
  subject_type: SigningSubjectType;
  subject_id: string;
  status: OutboxStatus;
  attempts: number;
  last_error: string | null;
  provider_task_ref: string | null;
  target_email: string | null;
}

const COLUMNS = 'id, action, subject_type, subject_id, status, attempts, last_error, provider_task_ref, target_email';

const toRow = (r: Row): OutboxRow => ({
  id: r.id,
  action: r.action,
  subject: { type: r.subject_type, id: r.subject_id },
  status: r.status,
  attempts: r.attempts,
  lastError: r.last_error,
  providerTaskRef: r.provider_task_ref,
  targetEmail: r.target_email,
});


/** outbox 與它的觸發器寫的表：送簽的暫時佔用（registry.case_term_holds，migration 0522）。 */
const OUTBOX_TABLES = ['org.outbox', 'registry.case_term_holds'] as const;

/**
 * 保留寫入（#1720）：outbox 是對外呼叫（簽署服務商、存檔）的嘗試紀錄，不是業務資料。
 * 請求最後回 4xx、5xx 時這些列仍然必須留下：失敗的列記下原因與次數、暫時佔用的期間由同一列放開、
 * 排入的工作由排程重試。回滾的話失敗的嘗試沒有紀錄，服務商那邊已建立的任務也沒有人撤回。
 * 每一個寫 outbox 的函式都呼叫它；業務資料（合約、文件、案件）的表不在這裡，仍然受檢。
 */
function keepOutboxWrites(): void {
  keepTxWrites('簽署模組的 outbox 是對外呼叫的嘗試紀錄：失敗的原因、次數與暫時佔用的放開都記在這裡，請求失敗時必須留下', OUTBOX_TABLES);
}

/**
 * 排一列。同一個簽署標的、同一種動作同時只有一列在進行（pending 或 sending）：
 * 已有的話不新增，回傳那一列，created 為 false。
 * 以 pending 排入，之後再認領。建立簽署任務用 enqueueSignTaskCreation。
 */
export async function enqueueOutbox(
  tx: OrgTx,
  input: { action: Exclude<OutboxAction, 'create_sign_task'>; subject: OutboxSubject; targetEmail?: string },
): Promise<{ row: OutboxRow; created: boolean }> {
  keepOutboxWrites();
  const { rows } = await tx.query<Row>(
    `INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id, status, attempts, target_email, updated_at)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, 'pending', 0, $5, now())
     ON CONFLICT DO NOTHING
     RETURNING ${COLUMNS}`,
    [newUlid(), input.action, input.subject.type, input.subject.id, input.targetEmail ?? null],
  );
  if (rows[0]) return { row: toRow(rows[0]), created: true };

  const open = await tx.query<Row>(
    `SELECT ${COLUMNS} FROM org.outbox
      WHERE subject_type = $1 AND subject_id = $2 AND action = $3 AND status IN ('pending', 'sending')`,
    [input.subject.type, input.subject.id, input.action],
  );
  return { row: toRow(open.rows[0]), created: false };
}

/**
 * 排一列建立簽署任務，直接是 sending：呼叫端馬上派送，第一次派送算一次。回傳新的一列的 ID。
 * 同一個簽署標的已有一列在進行時回 null。不讀回那一列：它可能剛好在這時寫回失敗，就讀不到了（#1686）。
 */
export async function enqueueSignTaskCreation(tx: OrgTx, subject: OutboxSubject): Promise<string | null> {
  keepOutboxWrites();
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id, status, attempts, updated_at)
     VALUES ($1, current_setting('app.org_id', true), 'create_sign_task', $2, $3, 'sending', 1, now())
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [newUlid(), subject.type, subject.id],
  );
  return rows[0]?.id ?? null;
}

/** 進行中的重寄改對準新的收件人（已有一列在重試、當前簽署人已換人時）。 */
export async function retargetOutbox(tx: OrgTx, id: string, targetEmail: string): Promise<void> {
  keepOutboxWrites();
  await tx.query('UPDATE org.outbox SET target_email = $2, updated_at = now() WHERE id = $1', [id, targetEmail]);
}

/**
 * 認領一列：pending 轉 sending，次數加一。別的交易正在處理同一列（FOR UPDATE SKIP LOCKED）、
 * 或這一列不是 pending 時回 null，呼叫端不得派送。
 */
export async function claimOutbox(tx: OrgTx, id: string): Promise<OutboxRow | null> {
  keepOutboxWrites();
  const { rows } = await tx.query<Row>(
    `UPDATE org.outbox SET status = 'sending', attempts = attempts + 1, updated_at = now()
      WHERE id = (SELECT id FROM org.outbox WHERE id = $1 AND status = 'pending' FOR UPDATE SKIP LOCKED)
      RETURNING ${COLUMNS}`,
    [id],
  );
  return rows[0] ? toRow(rows[0]) : null;
}

/** 同一個簽署標的、同一種動作正在進行（pending 或 sending）的列。沒有時回 null。 */
export async function findOpenOutbox(tx: OrgTx, subject: SigningSubject, action: OutboxAction): Promise<OutboxRow | null> {
  const { rows } = await tx.query<Row>(
    `SELECT ${COLUMNS} FROM org.outbox
      WHERE subject_type = $1 AND subject_id = $2 AND action = $3 AND status IN ('pending', 'sending')`,
    [subject.type, subject.id, action],
  );
  return rows[0] ? toRow(rows[0]) : null;
}

/**
 * 到期的 pending 列，最舊的先。drain-outbox 逐列認領處理，一次最多 limit 列。
 * 各模組只取自己派送的動作（actions），不得搶別的模組的列。
 */
export async function listDueOutbox(tx: OrgTx, limit: number, actions: readonly OutboxAction[]): Promise<OutboxRow[]> {
  const { rows } = await tx.query<Row>(
    `SELECT ${COLUMNS} FROM org.outbox
      WHERE status = 'pending' AND next_attempt_at <= now() AND action = ANY($2::text[]) ORDER BY id LIMIT $1`,
    [limit, [...actions]],
  );
  return rows.map(toRow);
}

/** 人工處理清單：重試用完的列，與沒有撤回成功的服務商任務（recordUnrecordedTask）。 */
export async function listDeadOutbox(tx: OrgTx): Promise<OutboxRow[]> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.outbox WHERE status = 'dead' ORDER BY id`);
  return rows.map(toRow);
}

export async function getOutbox(tx: OrgTx, id: string): Promise<OutboxRow | null> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.outbox WHERE id = $1`, [id]);
  return rows[0] ? toRow(rows[0]) : null;
}

/** 鎖住一列再讀。別的交易正在改這一列時等到它結束，讀到的是確定的結果。 */
export async function lockOutbox(tx: OrgTx, id: string): Promise<OutboxRow | null> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.outbox WHERE id = $1 FOR UPDATE`, [id]);
  return rows[0] ? toRow(rows[0]) : null;
}

/**
 * 服務商的任務已建立而平台沒有記下來（#1589）：記下任務編號、原因與撤回的結果。
 * 還沒確認撤回時是 dead，留在人工處理清單；確認撤回之後是 failed，使用者能重新送簽。
 */
export async function recordUnrecordedTask(tx: OrgTx, id: string, input: { providerTaskRef: string; note: string; reclaimed: boolean }): Promise<void> {
  keepOutboxWrites();
  await tx.query(
    `UPDATE org.outbox SET status = $2, last_error = $3, provider_task_ref = $4, updated_at = now(), completed_at = now() WHERE id = $1`,
    [id, input.reclaimed ? 'failed' : 'dead', input.note, input.providerTaskRef],
  );
}

/** 標記完成。providerTaskRef 在建立簽署任務成功時一併記下。 */
export async function completeOutbox(
  tx: OrgTx,
  id: string,
  result: { status: 'done' | 'skipped'; note?: string; providerTaskRef?: string },
): Promise<void> {
  keepOutboxWrites();
  await tx.query(
    `UPDATE org.outbox
        SET status = $2, last_error = $3, provider_task_ref = COALESCE($4, provider_task_ref),
            updated_at = now(), completed_at = now()
      WHERE id = $1`,
    [id, result.status, result.note ?? null, result.providerTaskRef ?? null],
  );
}

/**
 * 記一次失敗。可重試的動作還有重試次數就回 pending（等下一次派送），用完轉 dead。
 * 不可重試的動作（建立簽署任務）直接轉 failed。回傳轉成的狀態。
 */
export async function failOutbox(
  tx: OrgTx,
  row: Pick<OutboxRow, 'id' | 'action' | 'attempts'>,
  error: string,
  // false：這次失敗不值得自動重試（例如服務商限制頻率），直接轉 failed，由使用者稍後自己再按
  retry = true,
): Promise<OutboxStatus> {
  keepOutboxWrites();
  const status: OutboxStatus = !RETRYABLE[row.action] || !retry
    ? 'failed'
    : row.attempts > OUTBOX_MAX_RETRIES
      ? 'dead'
      : 'pending';
  await tx.query(
    `UPDATE org.outbox
        SET status = $2, last_error = $3,
            updated_at = now(), completed_at = CASE WHEN $2 = 'pending' THEN NULL ELSE now() END
      WHERE id = $1`,
    [row.id, status, error],
  );
  return status;
}

/**
 * 派送中斷的列（sending 超過 OUTBOX_STALE_MS）當成失敗處理，不再卡住同一個簽署標的的新操作。
 * 建立簽署任務的結果不明（服務商可能已建立任務），轉 failed 並寫明，由使用者重新送簽。
 * 傳 subject 時只處理那個簽署標的（送簽前順手清）；不傳時處理整個組織（排程）。
 */
export async function recoverStaleOutbox(tx: OrgTx, subject?: SigningSubject): Promise<number> {
  keepOutboxWrites();
  const { rows } = await tx.query<Row>(
    `SELECT ${COLUMNS} FROM org.outbox
      WHERE status = 'sending' AND updated_at < now() - ($1::int * interval '1 millisecond')
        AND ($2::text IS NULL OR (subject_type = $2 AND subject_id = $3))
      FOR UPDATE SKIP LOCKED`,
    [OUTBOX_STALE_MS, subject?.type ?? null, subject?.id ?? null],
  );
  for (const r of rows) {
    const error =
      r.action === 'create_sign_task'
        ? '建立簽署任務沒有回應，結果不明。服務商可能已建立任務，請確認後重新送簽'
        : '派送中斷，沒有收到結果';
    await failOutbox(tx, toRow(r), error);
  }
  return rows.length;
}
