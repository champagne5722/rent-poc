import { describe, expect, it } from 'vitest';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import type { ConcurrentRouteDb } from '../pg/concurrent-route-test-kit';
import { SENDS, SENT, useAbandonKit, type Draft } from './abandon-sending-suite';

// 同一件案件只能送簽目前的那一份合約（#1276）的測試本體。PGlite 版是 current-contract-sending.test.ts，
// 真實 PostgreSQL 版是 current-contract-sending.pg.test.ts（另有兩個交易真的重疊的案例）。
// 複製、送簽、送簽前檢查、刪除與放棄都從使用者的入口（route）走。建立合約與掛勾用 abandon-sending-suite 的同一套，使用的測試檔要做同樣的 vi.mock。

/** 還沒送出的草稿：合約留在草稿，沒有簽署任務，也沒有送簽紀錄。 */
export const NOT_SENT = { case: 'draft', contract: 'draft', tasks: 0, outbox: [] };
/** 送出的不是目前的那一份：說明目前的那一份在哪裡。 */
export const notCurrent = (current: Draft, message: string) => ({ status: 409, body: { error: message, code: 'not_current_contract', contract_id: current.contractId } });
export const SEND_CURRENT_INSTEAD = '這一份不是案件目前的合約，請改送目前的那一份';

export function describeCurrentContractSending(label: string, open: () => Promise<ConcurrentRouteDb>): void {
  describe(label, () => {
    const s = useAbandonKit(open);

    describe.each(SENDS)('$name', ({ kind, method }) => {
      it('同一份合約複製兩次，送出較早的那一份：建立任務之前擋下並說明；送簽前檢查列同一個原因；最新的那一份能送簽', async () => {
        const source = await s.d.withdrawn(kind, method);
        const older = await s.d.copy(source);
        const newest = await s.d.copy(source);

        expect(await s.d.send(older, { method })).toEqual(notCurrent(newest, SEND_CURRENT_INSTEAD));
        expect(createTaskHook.created).toEqual([]);
        expect(await s.d.stateOf(older)).toEqual(NOT_SENT);
        expect(await s.d.sendCheck(older)).toMatchObject({
          status: 200,
          body: { data: { sendable: false, reasons: [{ code: 'not_current_contract', message: SEND_CURRENT_INSTEAD, contractId: newest.contractId }] } },
        });

        expect(await s.d.send(newest, { method })).toMatchObject({ status: 200 });
        expect(await s.d.stateOf(newest)).toEqual(SENT);
      });
    });
  });
}
