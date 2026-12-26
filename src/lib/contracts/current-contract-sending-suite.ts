import { describe, expect, it } from 'vitest';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import type { ConcurrentRouteDb } from '../pg/concurrent-route-test-kit';
import { ABANDONED, SENDS, SENT, useAbandonKit, type Draft, type Reply } from './abandon-sending-suite';

// 同一件案件只能送簽目前的那一份合約（#1276）的測試本體。PGlite 版是 current-contract-sending.test.ts，
// 真實 PostgreSQL 版是 current-contract-sending.pg.test.ts（另有兩個交易真的重疊的案例）。
// 複製、送簽、送簽前檢查、刪除與放棄都從使用者的入口（route）走。建立合約與掛勾用 abandon-sending-suite 的同一套，使用的測試檔要做同樣的 vi.mock。

/** 還沒送出的草稿：合約留在草稿，沒有簽署任務，也沒有送簽紀錄。 */
export const NOT_SENT = { case: 'draft', contract: 'draft', tasks: 0, outbox: [] };
/** 送出的不是目前的那一份：說明目前的那一份在哪裡。 */
export const notCurrent = (current: Draft, message: string) => ({ status: 409, body: { error: message, code: 'not_current_contract', contract_id: current.contractId } });
/** 既有資料：目前的那一份被另一份合約擋下。 */
export const otherOpen = (other: Draft, message: string) => ({ status: 409, body: { error: message, code: 'other_contract_open', contract_id: other.contractId } });
export const WITHDRAW_OTHER_FIRST = '案件的另一份合約正在簽署中，請先撤回那一份，再送簽';
export const OTHER_COMPLETED = '案件的另一份合約已由雙方簽完，不能再送簽這一份';
const COPY_AFTER_COMPLETED = { status: 409, body: { error: '案件的合約已由雙方簽完，不能再複製新草稿', code: 'contract_completed' } };
export const SEND_CURRENT_INSTEAD = '這一份不是案件目前的合約，請改送目前的那一份';
export const COPY_WHILE_SENDING = { status: 409, body: { error: '案件的合約正在送簽，暫時不能複製新草稿，請稍後重新整理再試', code: 'contract_sending' } };
export const COPY_WHILE_SIGNING = { status: 409, body: { error: '案件有合約正在簽署中，請先撤回那一份，再複製新草稿', code: 'contract_in_signing' } };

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

      it('產生 PDF 之後、開始建立任務之前複製出另一份：送簽不成立並說明，不呼叫服務商；新的那一份能送簽', async () => {
        const source = await s.d.withdrawn(kind, method);
        const sending = await s.d.copy(source);
        let newest!: Draft;
        const sent = await s.d.send(sending, { method, afterRender: async () => void (newest = await s.d.copy(source)) });
        expect(sent).toEqual(notCurrent(newest, SEND_CURRENT_INSTEAD));
        expect(createTaskHook.created).toEqual([]);
        expect(await s.d.stateOf(sending)).toEqual(NOT_SENT);
        expect(await s.d.send(newest, { method })).toMatchObject({ status: 200 });
      });

      it('送簽處理中與簽署中不能從舊合約複製：說明原因，案件目前的那一份不變；撤回之後能複製', async () => {
        const source = await s.d.withdrawn(kind, method);
        const signing = await s.d.copy(source);
        let during!: Reply;
        expect(await s.d.send(signing, { method, during: async () => void (during = await s.d.pressCopy(source)) })).toMatchObject({ status: 200 });
        expect(during).toEqual(COPY_WHILE_SENDING);
        expect(await s.d.pressCopy(source)).toEqual(COPY_WHILE_SIGNING);
        expect(await s.d.currentOf(signing)).toBe(signing.contractId);
        expect(await s.d.stateOf(signing)).toEqual(SENT);

        await s.d.withdrawAnnex(signing);
        expect(await s.d.withdraw(signing)).toMatchObject({ status: 200 });
        const next = await s.d.copy(source);
        expect(await s.d.currentOf(next)).toBe(next.contractId);
      });

      it('送簽中斷超過 10 分鐘後能複製；那一次晚回來時不成立，服務商的任務撤回，新的那一份能送簽', async () => {
        const source = await s.d.withdrawn(kind, method);
        const interrupted = await s.d.copy(source);
        let newest!: Draft;
        const late = await s.d.send(interrupted, {
          method,
          during: async () => {
            await s.d.startedAgo(interrupted, 9);
            expect(await s.d.pressCopy(source)).toEqual(COPY_WHILE_SENDING);
            await s.d.startedAgo(interrupted, 11);
            newest = await s.d.copy(source);
          },
        });
        expect(late).toEqual(notCurrent(newest, SEND_CURRENT_INSTEAD));
        expect(createTaskHook.created).toHaveLength(1);
        expect(createTaskHook.voided).toEqual(createTaskHook.created);
        expect(await s.d.stateOf(interrupted)).toEqual({ ...NOT_SENT, outbox: ['failed'] });
        expect(await s.d.send(newest, { method })).toMatchObject({ status: 200 });
        expect(await s.d.stateOf(newest)).toEqual(SENT);
      });

      it('既有資料：另一份合約在簽署中，目前的那一份不得送簽並說明要先撤回哪一份；撤回之後能送簽', async () => {
        const { sent, current } = await s.d.sentWithoutBeingCurrent(kind, method);
        expect(await s.d.send(current, { method })).toEqual(otherOpen(sent, WITHDRAW_OTHER_FIRST));
        expect(createTaskHook.created).toEqual([]);
        const check = (await s.d.sendCheck(current)).body.data as { sendable: boolean; reasons: unknown[] };
        expect(check.sendable).toBe(false);
        // 包租的紙本，附件二和契約書一起在簽，後面還會列附件二
        expect(check.reasons[0]).toMatchObject({ code: 'other_contract_open', contractId: sent.contractId });

        expect(await s.d.withdraw(sent)).toMatchObject({ status: 200 });
        expect(await s.d.send(current, { method })).toMatchObject({ status: 200 });
        expect(await s.d.stateOf(current)).toEqual(SENT);
      });

    });

    it('文件頁：較早的草稿列出原因並連到目前的那一份，沒有送簽按鈕；目前的那一份送出後，已撤回的舊合約沒有複製按鈕', async () => {
      const source = await s.d.withdrawn('self_managed_lease', 'online');
      const older = await s.d.copy(source);
      const newest = await s.d.copy(source);
      const page = await s.d.docPage(older);
      expect(page.actions).not.toContain('send');
      expect(page.sendPlan).toMatchObject({ blockers: [SEND_CURRENT_INSTEAD], links: [`/contracts/${newest.contractId}`], linkLabels: ['前往那一份合約'] });
      expect((await s.d.docPage(newest)).actions).toContain('send');
      expect(await s.d.docPage(source)).toMatchObject({ actions: ['copy', 'preview_pdf'], nextStep: { headline: '已撤回，要修改請複製為新草稿' } });

      expect(await s.d.send(newest)).toMatchObject({ status: 200 });
      expect((await s.d.docPage(older)).sendPlan).toMatchObject({ blockers: ['這一份不是案件目前的合約，目前的那一份正在簽署中'], links: [`/contracts/${newest.contractId}`] });
      expect(await s.d.docPage(source)).toMatchObject({ actions: ['preview_pdf'], nextStep: { headline: '已撤回，案件的另一份合約正在簽署中' } });

      expect(await s.d.withdraw(newest)).toMatchObject({ status: 200 });
      expect((await s.d.docPage(older)).sendPlan).toMatchObject({ blockers: ['這一份不是案件目前的合約，請從目前的那一份複製新草稿'], links: [`/contracts/${newest.contractId}`] });
      expect((await s.d.docPage(source)).actions).toEqual(['copy', 'preview_pdf']);
    });

    it('簽完之後：較早的草稿與已撤回的舊合約，都說明目前的那一份已簽署完成', async () => {
      const source = await s.d.withdrawn('self_managed_lease', 'online');
      const older = await s.d.copy(source);
      const newest = await s.d.copy(source);
      expect(await s.d.send(newest)).toMatchObject({ status: 200 });
      expect(await s.d.advance(newest, 'completed')).toMatchObject({ status: 200 });
      expect(await s.d.stateOf(newest)).toMatchObject({ case: 'active', contract: 'completed' });
      expect(await s.d.send(older)).toEqual(notCurrent(newest, '這一份不是案件目前的合約，目前的那一份已簽署完成'));
      expect(await s.d.docPage(source)).toMatchObject({ actions: ['preview_pdf'], nextStep: { headline: '已撤回，案件的另一份合約已簽署完成' } });
      // 案件已生效，複製的回應和沒有權限相同
      expect(await s.d.pressCopy(source)).toMatchObject({ status: 404 });
    });

    it('已拒簽的舊合約：能複製時只寫已拒簽；案件的另一份在簽署中時沒有複製按鈕，並說明', async () => {
      const declined = await s.d.build.self_managed_lease();
      expect(await s.d.send(declined)).toMatchObject({ status: 200 });
      expect(await s.d.advance(declined, 'declined')).toMatchObject({ status: 200 });
      const before = await s.d.docPage(declined);
      expect(before.actions).toEqual(['copy', 'preview_pdf']);
      expect(before.nextStep.headline).toMatch(/已拒簽/);
      expect(before.nextStep.headline).not.toMatch(/另一份/);
      expect(await s.d.send(await s.d.copy(declined))).toMatchObject({ status: 200 });
      const page = await s.d.docPage(declined);
      expect(page.actions).toEqual(['preview_pdf']);
      expect(page.nextStep.headline).toMatch(/已拒簽，案件的另一份合約正在簽署中$/);
    });

    it('既有資料：目前的那一份已撤回，另一份在簽署中，較早的草稿說明要先撤回那一份，不叫人去複製', async () => {
      const { sent, current: draft, source } = await s.d.sentWithoutBeingCurrent('self_managed_lease', 'online');
      expect(await s.d.send(draft)).toEqual(otherOpen(sent, WITHDRAW_OTHER_FIRST));
      await s.d.makeCurrent(source);
      expect(await s.d.send(draft)).toEqual(otherOpen(sent, '案件的另一份合約正在簽署中，請先撤回那一份，再複製新草稿'));
    });

    it('刪除目前的草稿：還有較早的草稿時，它變成目前的那一份，能送簽', async () => {
      const source = await s.d.withdrawn('self_managed_lease', 'online');
      const oldest = await s.d.copy(source);
      const middle = await s.d.copy(source);
      const newest = await s.d.copy(source);
      // 刪除的不是目前的那一份：目前的那一份不變
      expect(await s.d.discard(oldest)).toMatchObject({ status: 200 });
      expect(await s.d.currentOf(newest)).toBe(newest.contractId);

      expect(await s.d.discard(newest)).toMatchObject({ status: 200 });
      expect(await s.d.currentOf(middle)).toBe(middle.contractId);
      expect(await s.d.send(middle)).toMatchObject({ status: 200 });
      expect(await s.d.stateOf(middle)).toEqual(SENT);
    });

    it('刪除唯一的草稿，還有已撤回的合約：案件保留，能再複製並送簽', async () => {
      const source = await s.d.withdrawn('self_managed_lease', 'online');
      expect(await s.d.discard(await s.d.copy(source))).toMatchObject({ status: 200 });
      expect(await s.d.currentOf(source)).toBeNull();
      const next = await s.d.copy(source);
      expect(await s.d.send(next)).toMatchObject({ status: 200 });
      expect(await s.d.stateOf(next)).toEqual(SENT);
    });

    it('對方拒簽之後複製的草稿能送簽', async () => {
      const declined = await s.d.build.self_managed_lease();
      expect(await s.d.send(declined)).toMatchObject({ status: 200 });
      expect(await s.d.advance(declined, 'declined')).toMatchObject({ status: 200 });
      const next = await s.d.copy(declined);
      expect(await s.d.send(next)).toMatchObject({ status: 200 });
      expect(await s.d.stateOf(next)).toEqual(SENT);
    });

    // 紙本不能模擬簽完，只用線上的
    describe.each(SENDS.filter((x) => x.method === 'online'))('$name', ({ kind, method }) => {
      it('既有資料：另一份合約已由雙方簽完，案件停在草稿：不得再送簽或複製；放棄案件要確認雙方已同意終止並寫原因', async () => {
        const { sent, current, source } = await s.d.sentWithoutBeingCurrent(kind, method);
        expect(await s.d.advance(sent, 'completed')).toMatchObject({ status: 200, body: { data: { status: 'completed' } } });
        expect(await s.d.stateOf(sent)).toMatchObject({ case: 'draft', contract: 'completed' });

        expect(await s.d.send(current, { method })).toEqual(otherOpen(sent, OTHER_COMPLETED));
        expect(await s.d.pressCopy(source)).toEqual(COPY_AFTER_COMPLETED);
        expect(await s.d.abandonEntry(sent)).toEqual({ mode: 'abandon_completed' });
        expect(await s.d.abandon(sent)).toMatchObject({ status: 409, body: { code: 'completed_contract_needs_agreement' } });
        expect(await s.d.stateOf(sent)).toMatchObject({ case: 'draft' });
        expect(await s.d.abandon(sent, { contract_ended_by_agreement: true, reason: '雙方談妥不租了' })).toEqual(ABANDONED);
        expect(await s.d.stateOf(sent)).toMatchObject({ case: 'aborted', contract: 'completed' });
      });
    });
  });
}
