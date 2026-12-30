import { newUlid } from '../pg/ulid';
import type { ControlTx, Tx } from '../pg/with-tx';
import type { SigningEvent, SigningEventType, SigningProviderId } from './provider';

// webhook 的 inbox 儲存（ADR-0020 決議 5、9，MIL-86）。表與狀態的意義見 db/migrations/0010_accounts_and_audit.sql。
// 這裡只管資料列的狀態轉移，不套用事件。處理在 module.ts，排程重試（drain-inbox）在 src/lib/jobs。

export type InboxStatus = 'pending' | 'processing' | 'done' | 'ignored' | 'dead';

/** 首次處理之外最多再重試的次數。用完轉 dead，進人工處理清單（ADR-0020 決議 6）。 */
export const INBOX_MAX_RETRIES = 5;

/** 認領後超過這段時間沒有結果，視為處理中斷（程序終止、連線中斷）。 */
export const INBOX_STALE_MS = 10 * 60 * 1000;

export interface InboxRow {
  id: string;
  provider: SigningProviderId;
  taskRef: string;
  event: SigningEvent;
  status: InboxStatus;
  attempts: number;
  lastError: string | null;
}

interface Row {
  id: string;
  provider: SigningProviderId;
  provider_task_ref: string;
  event_type: SigningEventType;
  event_email: string | null;
  event_reason: string | null;
  occurred_at: Date | string | null;
  status: InboxStatus;
  attempts: number;
  last_error: string | null;
}

const COLUMNS =
  'id, provider, provider_task_ref, event_type, event_email, event_reason, occurred_at, status, attempts, last_error';

const toRow = (r: Row): InboxRow => {
  const event: SigningEvent = { type: r.event_type };
  if (r.event_email !== null) event.email = r.event_email;
  if (r.event_reason !== null) event.reason = r.event_reason;
  if (r.occurred_at !== null) event.occurredAt = new Date(r.occurred_at).toISOString();
  return {
    id: r.id,
    provider: r.provider,
    taskRef: r.provider_task_ref,
    event,
    status: r.status,
    attempts: r.attempts,
    lastError: r.last_error,
  };
};

/**
 * 寫入一個標準化的事件。相同服務商與 body 雜湊（服務商重送的 body 一字不差）只留第一次：
 * 已存在時不新增，created 為 false。原始 body 不寫入，呼叫端只傳雜湊。
 */
export async function insertInbox(
  tx: Pick<Tx, 'query'>,
  input: { provider: SigningProviderId; bodySha256: string; taskRef: string; event: SigningEvent },
): Promise<{ id: string; created: boolean }> {
  const id = newUlid();
  // 只經資料庫函式寫入（#856）：app_rw 沒有這張表的 INSERT。occurred_at 存服務商原值，received_at 由資料庫寫 now()
  const { rows } = await tx.query<{ id: string }>('SELECT * FROM control.inbox_insert($1, $2, $3, $4, $5, $6, $7, $8)', [
    id,
    input.provider,
    input.bodySha256,
    input.taskRef,
    input.event.type,
    input.event.email ?? null,
    input.event.reason ?? null,
    input.event.occurredAt ?? null,
  ]);
  return rows[0] ? { id, created: true } : { id: '', created: false };
}

/**
 * 認領一列：pending 轉 processing，次數加一。回 null 的情況，呼叫端不得處理：
 * - 別的交易正在認領同一列（FOR UPDATE SKIP LOCKED），或這一列不是 pending。
 * - 同一個服務商任務有較早的事件還沒處理完（pending 或 processing）。事件要依到達順序套用，
 *   否則較晚的「第二位簽署」會先到而被 email 守門永久忽略（ADR-0010 決議 9）。等待不算一次處理。
 */
export async function claimInbox(tx: Pick<Tx, 'query'>, id: string): Promise<InboxRow | null> {
  const { rows } = await tx.query<Row>('SELECT * FROM control.inbox_transition($1, $2)', [id, 'processing']);
  return rows[0] ? toRow(rows[0]) : null;
}

/** 待處理的列，最舊的先。drain-inbox 逐列認領，一次最多 limit 列。providers 是模組啟用的全部服務商。 */
export async function listPendingInbox(
  tx: ControlTx,
  providers: SigningProviderId | readonly SigningProviderId[],
  limit: number,
): Promise<Array<Pick<InboxRow, 'id'>>> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM control.inbox_messages WHERE provider = ANY($1::text[]) AND status = 'pending' ORDER BY id LIMIT $2`,
    [typeof providers === 'string' ? [providers] : [...providers], limit],
  );
  return rows;
}

/** 人工處理清單：重試用完的列。 */
export async function listDeadInbox(tx: ControlTx): Promise<InboxRow[]> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM control.inbox_messages WHERE status = 'dead' ORDER BY id`);
  return rows.map(toRow);
}

export async function getInbox(tx: ControlTx, id: string): Promise<InboxRow | null> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM control.inbox_messages WHERE id = $1`, [id]);
  return rows[0] ? toRow(rows[0]) : null;
}

/**
 * 標記處理結果。可以在組織交易內呼叫，這樣事件的效果與「已處理」同一個交易提交，不會只做一半。
 * app_rw 對 control.inbox_messages 只有 SELECT（#856）：狀態轉移經定義者函式 control.inbox_transition，不是直接 UPDATE。
 */
export async function finishInbox(
  tx: Pick<Tx, 'query'>,
  id: string,
  result: { status: 'done' | 'ignored'; note?: string },
): Promise<void> {
  await tx.query('SELECT * FROM control.inbox_transition($1, $2, $3)', [id, result.status, result.note ?? null]);
}

/**
 * 記一次失敗。還有重試次數就回 pending（等下一次排程），用完轉 dead。回傳轉成的狀態。
 * 找不到路由列也走這條：建立任務的交易可能還沒提交，等下次再看，但不能永遠等。
 */
export async function failInbox(
  tx: ControlTx,
  row: Pick<InboxRow, 'id' | 'attempts'>,
  error: string,
): Promise<InboxStatus> {
  const { rows } = await tx.query<{ status: InboxStatus }>('SELECT status FROM control.inbox_transition($1, $2, $3, $4)', [row.id, 'failed', error, INBOX_MAX_RETRIES]);
  // 不是 processing 的列不轉移（已被別的交易處理），維持原判斷
  return rows[0]?.status ?? (row.attempts > INBOX_MAX_RETRIES ? 'dead' : 'pending');
}

/** processing 超過期限的列當成失敗處理，排程才會再撿起來。 */
export async function recoverStaleInbox(tx: ControlTx): Promise<number> {
  const { rows } = await tx.query<Row>(
    `SELECT ${COLUMNS} FROM control.inbox_messages
      WHERE status = 'processing' AND updated_at < now() - ($1::int * interval '1 millisecond')`,
    [INBOX_STALE_MS],
  );
  for (const r of rows) await failInbox(tx, toRow(r), '處理中斷，沒有收到結果');
  return rows.length;
}
