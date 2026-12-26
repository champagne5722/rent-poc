import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { authorize, Forbidden } from '../../../authorize';
import { buildObjectKey, getFileStore, sha256Hex, type ObjectKey } from '../../../file-store';
import { confirmReceipt, findConfirmationByKey, type ReceiptEvidence } from '../../../ledger/receipts';
import { listPeriods } from '../../../case-ledger';
import { findActiveMemberIdentity } from '../../../case-store/repository';
import { listPaymentAccounts, registerPaymentAccount } from '../../../payment-accounts';
import { withTx } from '../../../pg/database';
import { newUlid } from '../../../pg/ulid';
import type { OrgTx } from '../../../pg/with-tx';
import { splitPeriods } from '../../../receivables';
import type { CaseRec, ManagementCase } from '../cases';
import type { CaseCode } from '../codes';
import { addDays, shiftDate, SPEC_BASE_DATE, type SpecDate } from '../dates';
import { blocked, orgOf, record, type SeedCtx } from './ctx';
import { readyAtOf } from './move-in';
import { asHost, at, moveOutDateOf, type MoveOutRec } from './move-out';
import { discardFile, hostAuthorize, StepBlocked } from './support';

// 租賃與轉租案件的入帳確認（#1205）。呼叫正式的入帳確認函式（confirmReceipt），和 POST /api/cases/[id]/receipts 同一個入口：
// 先過 ledger.record_payment 的權限檢查，收款帳戶用正式的登錄函式建立，證明檔寫進 FileStore，押金的入帳日用規格的日期，租金的入帳日由期別的到期日推算（見下）。
// 登錄時間（recorded_at）固定是資料庫時間，這是帳務規則，不由種子指定（ledger/README）。
//
// 內容：
// - 押金：每件案件在租期開始日收一筆，金額照規格。
// - 租金：以資料庫應收期別的到期日為準（日曆月，付款日每月 5 日），不用規格的期別序號（規格從租期開始日起算，平移後和日曆月對不上）。
//   到執行日為止到期的期別都入帳，已結案與結算中的案件也一樣。規格有未入帳期別的案件（只有 L-05e），留最後一個已到期的期別不入帳。
// - 收款帳戶：代管案件的押金收進出租人（屋主）持有的帳戶（押金帳戶規則，ADR-0014 決議 13），租金由主辦組織代收（規格 ledger.ts 的 collectedBy），收進代管業者持有的帳戶。
//   自管與轉租收進出租人（主辦組織）持有的帳戶。
// 沒有寫入函式的帳務項目（代收交付、押金扣抵與退還、簽署的結算單）不在這裡，列在 blocked.ts。
// 能重複執行：入帳確認用固定的去重鍵，已入帳的先讀到就略過，不寫檔、不撥時鐘、不寫稽核。
// 證明檔每次用新的檔名（與 route 相同），沒入帳成功時只刪自己剛寫的檔，不會刪到已入帳的證明。

/** 入帳確認的去重鍵：由案件代碼與用途算出的固定字串，不含規格代號（使用者看得到 external_id）。 */
const opaqueId = (seed: string): string => `demo-${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`;

/** 示範合約的每月付款日：合約草稿的預設值（contract-types 的 payDay），種子沒有改它。入帳前再和資料庫期別的到期日核對。 */
const PAY_DAY = 5;

export interface RentDue {
  /** 資料庫的期別鍵（YYYY-MM）。 */
  periodKey: string;
  dueOn: SpecDate;
  /** 入帳日。 */
  valueDate: SpecDate;
}

const earlier = (a: SpecDate, b: SpecDate): SpecDate => (a < b ? a : b);
const later = (a: SpecDate, b: SpecDate): SpecDate => (a > b ? a : b);

/** 主辦組織最後能登錄入帳的日期：退租或租期結束日，代管的委託先結束時是委託結束日。案件還在進行時沒有上限（null）。 */
function lastReceiptDayOf(ctx: SeedCtx, rec: MoveOutRec): SpecDate | null {
  if (rec.state !== 'settling' && rec.state !== 'closed') return null;
  const mandate = managingMandateOf(ctx, rec);
  const ended = moveOutDateOf(rec);
  return mandate && (mandate.state === 'terminated' || mandate.state === 'expired') && mandate.termEnd ? earlier(ended, mandate.termEnd) : ended;
}

/** 代管租賃的委託管理案件。自管與轉租沒有。 */
function managingMandateOf(ctx: SeedCtx, rec: MoveOutRec): ManagementCase | undefined {
  const code = rec.links.find((l) => l.kind === 'managed_under')?.prerequisite;
  return (ctx.data.cases as readonly CaseRec[]).find((c): c is ManagementCase => c.kind === 'management' && c.code === code);
}

/**
 * 到執行日為止到期的租金期別，分成要入帳與留著未入帳的。期別用正式的切分函式算（和案件生效時建立的期別相同）。
 * 入帳日是到期日前一天，不早於租期開始，也不晚於主辦組織最後能登錄的日期。
 */
export function rentPlanOf(ctx: SeedCtx, rec: MoveOutRec): { paid: RentDue[]; unpaid: RentDue[] } {
  if (rec.rent === null || !rec.termStart || !rec.termEnd) return { paid: [], unpaid: [] };
  const today = shiftDate(SPEC_BASE_DATE, ctx.offsetDays);
  const last = lastReceiptDayOf(ctx, rec);
  const due = splitPeriods({ startDate: rec.termStart, endDate: rec.termEnd, paymentDay: PAY_DAY, monthlyRent: rec.rent })
    .filter((p) => p.dueDate <= today)
    .map((p): RentDue => {
      const dueOn = p.dueDate as SpecDate;
      const before = addDays(dueOn, -1);
      return { periodKey: p.periodKey, dueOn, valueDate: later(rec.termStart!, last ? earlier(before, last) : before) };
    });
  const keep = ctx.data.receivables.some((r) => r.case === rec.code && r.status === 'unpaid') ? 1 : 0;
  return { paid: due.slice(0, due.length - keep), unpaid: due.slice(due.length - keep) };
}

export interface ReceiptItem {
  rec: MoveOutRec;
  purpose: 'security_deposit' | 'rent';
  /** 租金的對象期別。押金沒有。 */
  period?: RentDue;
  /** 入帳日（銀行日）。 */
  valueDate: SpecDate;
  /** 押金的金額。租金取資料庫期別的應收金額。 */
  depositAmount?: number;
  /** 入帳確認的去重鍵。 */
  externalId: string;
  label: string;
}

/** 這件案件的入帳：一筆押金加上每個要入帳的期別，期別由舊到新。 */
export function receiptItemsOf(ctx: SeedCtx, rec: MoveOutRec): ReceiptItem[] {
  const deposits = ctx.data.depositLedger.filter((d) => d.case === rec.code && d.kind === 'received');
  return [
    ...deposits.map((entry): ReceiptItem => ({ rec, purpose: 'security_deposit', valueDate: entry.on, depositAmount: entry.amount, externalId: opaqueId(`${rec.code}:deposit`), label: `入帳確認：${rec.code} 押金` })),
    ...rentPlanOf(ctx, rec).paid.map((period): ReceiptItem => ({ rec, purpose: 'rent', period, valueDate: period.valueDate, externalId: opaqueId(`${rec.code}:rent:${period.periodKey}`), label: `入帳確認：${rec.code} ${period.periodKey} 租金` })),
  ];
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
  /** 租金入帳的對象期別。資料庫沒有這一期時是 null。 */
  period: { amount: number; dueDate: string } | null;
}

async function readPlan(ctx: SeedCtx, item: ReceiptItem, caseId: string): Promise<Plan> {
  const org = orgOf(ctx, item.rec.host);
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) => {
    const found = await findConfirmationByKey(tx, 'manual', item.externalId, caseId);
    const kase = await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId]);
    const ledger = await tx.query(`SELECT 1 FROM org.deposit_ledgers WHERE case_id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId]);
    const period = item.period ? (await listPeriods(tx, caseId)).find((p) => p.state === 'active' && p.periodKey === item.period!.periodKey) : undefined;
    return { existing: found !== null, ledgerOpen: ledger.rows.length > 0, caseState: kase.rows[0]?.state ?? 'missing', period: period ?? null };
  });
}

type AccountHolder = { name: string; holderKind: 'lessor' | 'manager'; holderName: string; holderPartyId: string };

/** 這筆入帳該收進誰持有的帳戶。 */
async function holderOf(ctx: SeedCtx, tx: OrgTx, item: ReceiptItem, caseId: string): Promise<AccountHolder> {
  const { rec, purpose } = item;
  const hostPartyId = orgOf(ctx, rec.host).admin.partyId;
  const hostName = ctx.data.organizations.find((o) => o.code === rec.host)!.name;
  const mandate = managingMandateOf(ctx, rec);
  if (!mandate) return { name: '示範收款帳戶', holderKind: 'lessor', holderName: hostName, holderPartyId: hostPartyId };
  if (purpose === 'rent') return { name: '示範租金代收帳戶', holderKind: 'manager', holderName: hostName, holderPartyId: hostPartyId };
  // 代管案件的出租人是委託人（屋主）：party 取案件的出租人成員，名稱取規格的當事人姓名
  const lessor = await findActiveMemberIdentity(tx, caseId, 'lessor');
  if (!lessor) throw new StepBlocked('代管案件沒有出租人，押金沒有屋主的帳戶可收');
  const holderName = ctx.data.parties.find((p) => p.code === mandate.owners[0])!.name;
  return { name: `示範押金帳戶（${holderName}）`, holderKind: 'lessor', holderName, holderPartyId: lessor.partyId };
}

/** 示範帳號末四碼：由持有人算出的固定值，不同持有人的帳戶才分得出來。 */
const last4Of = (holder: AccountHolder): string => String(parseInt(createHash('sha256').update(`${holder.holderKind}:${holder.holderName}`).digest('hex').slice(0, 8), 16) % 10_000).padStart(4, '0');

/** 持有人在主辦組織的示範收款帳戶。沒有就用正式的登錄函式建一個（權限 payment_account.manage）。 */
async function ensurePaymentAccount(ctx: SeedCtx, tx: OrgTx, item: ReceiptItem, caseId: string): Promise<string> {
  const holder = await holderOf(ctx, tx, item, caseId);
  const existing = (await listPaymentAccounts(tx)).find((a) => a.name === holder.name && a.holderKind === holder.holderKind && a.holderPartyId === holder.holderPartyId && a.active && !a.isCash);
  if (existing) return existing.id;
  try {
    await authorize(tx, 'payment_account.manage', { type: 'org' });
  } catch (error) {
    if (error instanceof Forbidden) throw new StepBlocked(`收款帳戶的登錄被權限檢查擋下（${error.reason}）`);
    throw error;
  }
  const registered = await registerPaymentAccount(tx, { ...holder, method: 'bank', bankCode: '812', accountLast4: last4Of(holder) }, null);
  if (!registered.ok) throw new StepBlocked(`登錄收款帳戶被擋下（${registered.error}）`);
  return registered.id;
}

/** 一筆入帳。已入帳的略過。做不到的記成 blocked：同一案件的同一個原因只記一次，不同的原因各記一筆。 */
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
    if (!ctx.steps.some((s) => s.step === step && s.result === 'blocked' && s.reason === reason)) blocked(ctx, step, reason);
  };
  if (!plan.ledgerOpen) {
    blockCase(`案件在「${plan.caseState}」，合約還沒全員簽署完成，沒有押金台帳與應收期別，不能入帳（案件生效後再補）`);
    return;
  }
  if (item.period && plan.period?.dueDate !== item.period.dueOn) {
    blockCase(plan.period ? `資料庫 ${item.period.periodKey} 期別的到期日是 ${plan.period.dueDate}，和種子算的 ${item.period.dueOn} 不同` : `資料庫沒有 ${item.period.periodKey} 的應收期別，不能入帳`);
    return;
  }
  const amount = (item.purpose === 'security_deposit' ? item.depositAmount : plan.period?.amount)!;

  const org = orgOf(ctx, rec.host);
  // 證明檔寫在交易外（與 route 相同）。入帳沒成功時刪掉，不留孤兒檔
  const bytes = await receiptEvidencePng(item.externalId);
  const key: ObjectKey = buildObjectKey(org.orgId, 'ledger', 'receipt-evidence', `${newUlid()}.png`);
  const store = ctx.deps.store ?? getFileStore('general');
  await store.write(key, bytes, { contentType: 'image/png' });
  const evidence: ReceiptEvidence = { objectKey: key, sha256: sha256Hex(bytes), fileName: `匯款證明-${item.period?.periodKey ?? '押金'}.png`, contentType: 'image/png' };

  let onBehalf = false;
  const authorizeRecord = hostAuthorize('ledger.record_payment', caseId);
  try {
    const result = await asHost(
      ctx,
      rec,
      when,
      'receipt.confirm',
      async (tx) => {
        onBehalf = (await authorizeRecord(tx)).onBehalf;
      },
      async (tx) => {
        const paymentAccountId = await ensurePaymentAccount(ctx, tx, item, caseId);
        const confirmed = await confirmReceipt(tx, {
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
        // 在交易內丟：被擋下時連同剛登錄的帳戶與稽核一起回滾
        if (!confirmed.ok) throw new StepBlocked(`入帳確認被擋下（${confirmed.failure.code}）`);
        return confirmed;
      },
    );
    if (result.duplicate) await discardFile(store, key);
    record(ctx, item.label, !result.duplicate);
  } catch (error) {
    await discardFile(store, key);
    if (error instanceof StepBlocked) {
      blockCase(error.message);
      return;
    }
    throw error;
  }
}
