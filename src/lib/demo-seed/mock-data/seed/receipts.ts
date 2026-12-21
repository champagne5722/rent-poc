import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { authorize, Forbidden } from '../../../authorize';
import { buildObjectKey, getFileStore, sha256Hex, type ObjectKey } from '../../../file-store';
import { confirmReceipt, findConfirmationByKey, type ReceiptEvidence } from '../../../ledger/receipts';
import { listPeriods } from '../../../case-ledger';
import { listPaymentAccounts, registerPaymentAccount } from '../../../payment-accounts';
import { withTx } from '../../../pg/database';
import type { OrgTx } from '../../../pg/with-tx';
import type { CaseCode } from '../codes';
import type { SpecDate } from '../dates';
import { blocked, orgOf, record, type SeedCtx } from './ctx';
import { readyAtOf } from './move-in';
import { asHost, at, hostAuthorize, StepBlocked, type MoveOutRec } from './move-out';

// 租賃與轉租案件的入帳確認（#1205）。呼叫正式的入帳確認函式（confirmReceipt），和 POST /api/cases/[id]/receipts 同一個入口：
// 先過 ledger.record_payment 的權限檢查，收款帳戶用正式的登錄函式建立，證明檔寫進 FileStore，入帳日用規格的日期。
// 登錄時間（recorded_at）固定是資料庫時間，這是帳務規則，不由種子指定（ledger/README）。
//
// 內容照規格的帳務（ledger.ts）：
// - 押金：每件案件在租期開始日收一筆。
// - 租金：規格標為已付的期別，依期別序號逐期入帳，金額是資料庫期別的應收金額。L-05e 的 12 月期別規格是未入帳，所以不入帳。
// 沒有寫入函式的帳務項目（代收交付、押金扣抵與退還、簽署的結算單）不在這裡，列在 blocked.ts。
// 能重複執行：入帳確認用固定的去重鍵，已入帳的先讀到就略過，不寫檔、不撥時鐘、不寫稽核。

/** 示範的收款帳戶名稱。每個主辦組織一個，銀行代碼與末四碼是示範值。 */
export const DEMO_PAYMENT_ACCOUNT_NAME = '示範收款帳戶';

/** 入帳確認的去重鍵與證明檔名：由案件代碼與用途算出的固定字串，不含規格代號（使用者看得到 external_id）。 */
const opaqueId = (seed: string): string => `demo-${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`;

export interface ReceiptItem {
  rec: MoveOutRec;
  purpose: 'security_deposit' | 'rent';
  /** 規格的應收期別序號（從 1 起算）。押金沒有。 */
  periodIndex?: number;
  /** 入帳日（銀行日）。 */
  valueDate: SpecDate;
  /** 押金的金額。租金取資料庫期別的應收金額。 */
  depositAmount?: number;
  /** 入帳確認的去重鍵。 */
  externalId: string;
  label: string;
}

/** 這件案件規格上的入帳：一筆押金加上每個已付期別。 */
export function receiptItemsOf(ctx: SeedCtx, rec: MoveOutRec): ReceiptItem[] {
  const items: ReceiptItem[] = [];
  for (const entry of ctx.data.depositLedger.filter((d) => d.case === rec.code && d.kind === 'received')) {
    items.push({ rec, purpose: 'security_deposit', valueDate: entry.on, depositAmount: entry.amount, externalId: opaqueId(`${rec.code}:deposit`), label: `入帳確認：${rec.code} 押金` });
  }
  for (const due of ctx.data.receivables.filter((r) => r.case === rec.code && r.status === 'paid' && r.paidOn).sort((a, b) => a.index - b.index)) {
    items.push({ rec, purpose: 'rent', periodIndex: due.index, valueDate: due.paidOn!, externalId: opaqueId(`${rec.code}:rent:${due.index}`), label: `入帳確認：${rec.code} 第 ${due.index} 期租金` });
  }
  return items;
}

/** 入帳的時間：入帳日下午 2 點。合約在入帳日之後才完成時，順延到完成之後（沒有押金台帳就不能入帳）。 */
export function receiptAtOf(ctx: SeedCtx, item: ReceiptItem): Date {
  return new Date(Math.max(at(item.valueDate, 14).getTime(), readyAtOf(ctx, item.rec).getTime() + 3_600_000));
}

/** 證明檔：每筆入帳不同的小圖（色塊與線條，沒有文字、帳號或姓名），輸入相同輸出相同。 */
export async function receiptEvidencePng(seed: string): Promise<Uint8Array> {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const channel = (shift: number) => 150 + (((h >>> shift) & 0x3f) % 90);
  const color = `rgb(${channel(0)},${channel(6)},${channel(12)})`;
  const bars = Array.from({ length: 5 }, (_, i) => `<rect x="40" y="${70 + i * 34}" width="${120 + (((h >>> (i * 3)) & 0xff) % 180)}" height="14" rx="4" fill="#9aa3ad"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320" viewBox="0 0 480 320"><rect width="480" height="320" fill="#f6f7f8"/><rect x="24" y="24" width="432" height="32" rx="6" fill="${color}"/>${bars}<rect x="40" y="260" width="180" height="28" rx="6" fill="${color}" fill-opacity="0.6"/></svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

interface Plan {
  existing: boolean;
  ledgerOpen: boolean;
  caseState: string;
  /** 租金入帳的對象期別應收金額。找不到期別時是 null。 */
  periodAmount: number | null;
}

async function readPlan(ctx: SeedCtx, item: ReceiptItem, caseId: string): Promise<Plan> {
  const org = orgOf(ctx, item.rec.host);
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) => {
    const found = await findConfirmationByKey(tx, 'manual', item.externalId);
    const kase = await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId]);
    const ledger = await tx.query(`SELECT 1 FROM org.deposit_ledgers WHERE case_id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId]);
    let periodAmount: number | null = null;
    if (item.purpose === 'rent' && item.periodIndex !== undefined) {
      const periods = (await listPeriods(tx, caseId)).filter((p) => p.state === 'active').sort((a, b) => a.periodStart.localeCompare(b.periodStart));
      periodAmount = periods[item.periodIndex - 1]?.amount ?? null;
    }
    return { existing: found !== null, ledgerOpen: ledger.rows.length > 0, caseState: kase.rows[0]?.state ?? 'missing', periodAmount };
  });
}

/** 主辦組織的示範收款帳戶。沒有就用正式的登錄函式建一個（權限 payment_account.manage）。 */
async function ensurePaymentAccount(ctx: SeedCtx, tx: OrgTx, rec: MoveOutRec): Promise<string> {
  const existing = (await listPaymentAccounts(tx)).find((a) => a.name === DEMO_PAYMENT_ACCOUNT_NAME && a.active && !a.isCash);
  if (existing) return existing.id;
  const org = orgOf(ctx, rec.host);
  try {
    await authorize(tx, 'payment_account.manage', { type: 'org' });
  } catch (error) {
    if (error instanceof Forbidden) throw new StepBlocked(`收款帳戶的登錄被權限檢查擋下（${error.reason}）`);
    throw error;
  }
  const holderName = ctx.data.organizations.find((o) => o.code === rec.host)?.name ?? '示範組織';
  const registered = await registerPaymentAccount(tx, { name: DEMO_PAYMENT_ACCOUNT_NAME, holderKind: 'lessor', holderName, method: 'bank', bankCode: '812', accountLast4: '0001' }, org.admin.partyId);
  if (!registered.ok) throw new StepBlocked(`登錄收款帳戶被擋下（${registered.error}）`);
  return registered.id;
}

/** 一筆入帳。已入帳的略過。做不到的記成 blocked（同一案件的同一個原因只記一次）。 */
export async function runReceipt(ctx: SeedCtx, item: ReceiptItem): Promise<void> {
  const { rec } = item;
  const caseId = ctx.cases.get(rec.code as CaseCode);
  if (!caseId) return;
  const plan = await readPlan(ctx, item, caseId);
  if (plan.existing) {
    record(ctx, item.label, false);
    return;
  }
  const when = receiptAtOf(ctx, item);
  const blockCase = (reason: string) => {
    const step = `入帳確認：${rec.code}`;
    if (!ctx.steps.some((s) => s.step === step && s.result === 'blocked')) blocked(ctx, step, reason);
  };
  if (!plan.ledgerOpen) {
    blockCase(`案件在「${plan.caseState}」，合約還沒全員簽署完成，沒有押金台帳與應收期別，不能入帳（案件生效後再補）`);
    return;
  }
  const amount = item.purpose === 'security_deposit' ? item.depositAmount : plan.periodAmount;
  if (amount === null || amount === undefined) {
    blockCase(`資料庫沒有第 ${item.periodIndex} 期應收期別，不能依規格入帳`);
    return;
  }

  const org = orgOf(ctx, rec.host);
  // 證明檔寫在交易外（與 route 相同）。入帳沒成功時刪掉，不留孤兒檔
  const bytes = await receiptEvidencePng(item.externalId);
  const key: ObjectKey = buildObjectKey(org.orgId, 'ledger', 'receipt-evidence', `${item.externalId}.png`);
  const store = ctx.deps.store ?? getFileStore('general');
  await store.write(key, bytes, { contentType: 'image/png' });
  const evidence: ReceiptEvidence = { objectKey: key, sha256: sha256Hex(bytes), fileName: `匯款證明-${item.purpose === 'rent' ? `第${item.periodIndex}期` : '押金'}.png`, contentType: 'image/png' };

  let onBehalf = false;
  const authorizeRecord = hostAuthorize('ledger.record_payment', caseId);
  try {
    const result = await asHost(
      ctx,
      rec,
      when,
      'receipt',
      async (tx) => {
        onBehalf = (await authorizeRecord(tx)).onBehalf;
      },
      async (tx) => {
        const paymentAccountId = await ensurePaymentAccount(ctx, tx, rec);
        return confirmReceipt(tx, {
          source: 'manual',
          externalId: item.externalId,
          caseId,
          purpose: item.purpose,
          amount,
          valueDate: item.valueDate,
          paymentAccountId,
          recordedByPartyId: org.admin.partyId,
          onBehalf,
          evidence,
        });
      },
    );
    if (!result.ok) throw new StepBlocked(`入帳確認被擋下（${result.failure.code}）`);
    if (result.duplicate) await store.delete(key);
    record(ctx, item.label, !result.duplicate);
  } catch (error) {
    await store.delete(key);
    if (error instanceof StepBlocked) {
      blockCase(error.message);
      return;
    }
    throw error;
  }
}
