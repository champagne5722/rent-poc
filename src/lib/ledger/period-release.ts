// 應收期別取消時，配在它上面的租金轉回預收租金（#1784，#1721 拆出）。
//
// 為什麼要有這一步：入帳時租金配到期別，分錄記的是租金收入。期別後來因為提前終止而取消，那筆錢不再是這一期的租金，
// 是多收、該退或該另外處理的錢。不轉回去的話，已取消的期別上還掛著有效配置，預收租金是 0，該退的金額看不到；
// 而且「先入帳再取消」與「先取消再入帳」同一組事實會得到兩種帳。
//
// 做法：這些配置標成失效，並寫分錄把金額由租金收入轉到預收租金。之後這筆預收和入帳時超額的預收沒有差別。
//   rent_released_to_prepaid   借 income.rent.{案件}，貸 liability.prepaid_rent.{案件}
//
// 分錄的生效日取原本那筆款項的入帳日，不取終止日：
// - 「先取消再入帳」時，超額的預收記在入帳日。「先入帳再取消」要得到同一份帳，轉回預收也必須記在入帳日。
// - 取終止日的話，入帳日晚於終止日的款項，轉回預收會早於入帳本身，中間幾天的租金收入是負的。
// 一次取消牽涉到入帳日不同的幾筆款項時，每個入帳日各寫一筆分錄。
// 來源是預收抵充（prepaid）的配置取抵充那筆分錄的生效日；找不到來源時用呼叫端給的日期（終止日）。
// 目前沒有流程會寫預收抵充的配置，這兩條只是不讓它丟錯。
//
// 介面的規則：
// - tx 是呼叫端的組織交易，函式不開交易。呼叫端必須先鎖住案件（lockCase），並在取消期別之前呼叫：
//   取消之後才失效配置的話，中間有一瞬間有效的配置指向已取消的期別。
// - 權限由呼叫端負責。唯一的呼叫端是 case-ledger 的取消應收期別。
// - 沒有要轉的配置時什麼都不寫，回 0。

import { appendAudit } from '../audit';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { prepaidRentAccount, rentIncomeAccount } from './accounts';
import { defaultLedgerRegistry } from './events';
import { asRecord, readAmount } from './payload';
import { postJournal } from './post';
import { defineLedgerEvent, extendLedgerRegistry, type ParseResult } from './registry';

export interface RentReleasedPayload {
  amount: number;
}

function parsePayload(raw: unknown): ParseResult<RentReleasedPayload> {
  const errors: string[] = [];
  const source = asRecord(raw, errors);
  if (!source) return { ok: false, errors };
  const amount = readAmount(source, 'amount', errors, { positive: true });
  return errors.length === 0 ? { ok: true, value: { amount } } : { ok: false, errors };
}

/** 已取消期別的租金轉回預收租金。 */
export const rentReleasedToPrepaid = defineLedgerEvent<RentReleasedPayload>({
  type: 'rent_released_to_prepaid',
  label: '已取消期別的租金轉回預收',
  parsePayload,
  template: ({ amount }, { caseId }) => [
    { account: rentIncomeAccount(caseId), debit: amount, credit: 0 },
    { account: prepaidRentAccount(caseId), debit: 0, credit: amount },
  ],
});

export const periodReleaseRegistry = extendLedgerRegistry(defaultLedgerRegistry, [rentReleasedToPrepaid]);

export interface PeriodRelease {
  /** 轉回預收租金的金額。沒有要轉的配置時是 0。 */
  released: number;
  /** 標成失效的配置筆數。 */
  allocationCount: number;
}

/**
 * 把指定期別上的有效配置標成失效，金額由租金收入轉到預收租金。
 * periodIds 是這次要取消的期別。之前就已取消的期別不在內：既有資料要不要補正由使用者決定（#1721）。
 * fallbackDate 只在配置找不到來源時當分錄的生效日（正常不會發生），傳終止日。
 */
export async function releasePeriodAllocations(tx: OrgTx, caseId: string, periodIds: readonly string[], fallbackDate: string): Promise<PeriodRelease> {
  if (periodIds.length === 0) return { released: 0, allocationCount: 0 };
  // 鎖住要失效的配置：同一筆配置不會被兩個交易各轉一次。生效日：入帳確認的入帳日，或預收抵充那筆分錄的生效日
  const { rows } = await tx.query<{ id: string; amount: string; effective_date: string | null }>(
    `SELECT a.id, a.amount::text AS amount,
            to_char(CASE a.source
                      WHEN 'receipt' THEN (SELECT r.value_date FROM org.receipt_confirmations r WHERE r.org_id = a.org_id AND r.id = a.source_id)
                      ELSE (SELECT j.effective_date FROM org.ledger_journals j
                             WHERE j.org_id = a.org_id AND j.case_id = a.case_id AND j.business_event_id = a.source_id ORDER BY j.seq LIMIT 1)
                    END, 'YYYY-MM-DD') AS effective_date
       FROM org.receipt_allocations a
      WHERE a.case_id = $1 AND a.org_id = current_setting('app.org_id', true) AND a.period_id = ANY($2::text[]) AND a.active
      ORDER BY a.id FOR UPDATE OF a`,
    [caseId, [...periodIds]],
  );
  if (rows.length === 0) return { released: 0, allocationCount: 0 };

  const byDate = new Map<string, { amount: number; count: number }>();
  for (const row of rows) {
    const date = row.effective_date ?? fallbackDate;
    const group = byDate.get(date) ?? { amount: 0, count: 0 };
    byDate.set(date, { amount: group.amount + Number(row.amount), count: group.count + 1 });
  }
  const released = [...byDate.values()].reduce((sum, group) => sum + group.amount, 0);
  if (!Number.isSafeInteger(released)) throw new RangeError(`轉回預收的金額超出安全整數範圍（案件 ${caseId}）`);

  const journals: { journalId: string; count: number }[] = [];
  for (const [effectiveDate, { amount, count }] of [...byDate.entries()].sort(([x], [y]) => (x < y ? -1 : 1))) {
    const posted = await postJournal(
      tx,
      { eventType: rentReleasedToPrepaid.type, eventId: newUlid(), caseId, effectiveDate, payload: { amount } satisfies RentReleasedPayload },
      periodReleaseRegistry,
    );
    // 金額大於 0、科目由案件編號組出，純函式不會拒絕。拒絕代表程式有誤：丟錯讓整個交易回滾，不留下只失效、沒轉帳的配置
    if (!posted.ok) throw new Error(`轉回預收的分錄寫不進去：${posted.errors.map((e) => e.message).join('；')}`);
    journals.push({ journalId: posted.value.journalId, count });
  }

  await tx.query(
    `UPDATE org.receipt_allocations SET active = false, invalidated_at = now()
      WHERE id = ANY($1::text[]) AND org_id = current_setting('app.org_id', true) AND active`,
    [rows.map((row) => row.id)],
  );
  // payload 只放 ID 與筆數，不放金額：canonical 寫入後刪不掉（ADR-0019 決議 5）。金額在分錄裡
  for (const { journalId, count } of journals) {
    await appendAudit(tx, {
      action: 'ledger.entry',
      object: { type: 'case', id: caseId },
      payload: { event: rentReleasedToPrepaid.type, journal_id: journalId, released_allocation_count: count },
    });
  }
  return { released, allocationCount: rows.length };
}
