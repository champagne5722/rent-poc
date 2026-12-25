import { describe, expect, it } from 'vitest';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import type { ConcurrentRouteDb } from '../pg/concurrent-route-test-kit';
import { newUlid } from '../pg/ulid';
import { OLD_FILE, OTHER_BROKER, SENDING_BLOCKED, useDisclosureKit, type DisclosureKit, type Lease, type Reply } from './disclosure-sending-suite';

// 不動產說明書送簽處理中，簽署人被換掉、案件被放棄或租約草稿被刪除（#1654）的測試本體。
// PGlite 版是 disclosure-signers.test.ts，真實 PostgreSQL 版是 disclosure-signers.pg.test.ts（另有兩個交易真的重疊的案例）。
// 從使用者的入口（route）走，只有「簽署中換經紀人的席位」直接寫資料庫：route 會先擋下，走不到席位的守門。使用的測試檔要做的 vi.mock 和 disclosure-sending-suite.ts 相同。

/** 這次送簽不成立：讀取之後，簽署人、案件或租約草稿變了。message 說明是哪一種。 */
const refused = (message: string) => ({ status: 409, body: { error: message, code: 'disclosure_changed' } });

export interface SignerChange {
  name: string;
  run: (d: DisclosureKit, lease: Lease) => Promise<Reply>;
  /** 送簽不成立時的回應。 */
  refused: ReturnType<typeof refused>;
  /** 改了之後的樣子（leaseOf 的一部分）。 */
  after: Record<string, unknown>;
  /** 改了之後再送一次，三位簽署人依序是誰。案件或草稿已經不在時不能再送，是 null。 */
  signers: string[] | null;
  /** 並行測試用：修改的一方停在哪一條查詢之後。 */
  pause: RegExp;
  /** 並行測試用：等到送簽寫回結果之後才進來時，看到的說明代碼。 */
  lateCode: string;
}

const PARTIES_CHANGED = refused('租約草稿的出租人或承租人剛被改過，這次沒有送出。請確認後重新送簽');
const [BROKER, OWNER, TENANT] = ['周經紀 broker@example.com', '林屋主 owner@example.com', '王小明 lessee@example.com'];

export const SIGNER_CHANGES: readonly SignerChange[] = [
  { name: '改承租人的姓名', run: (d, l) => d.saveFields(l, { tenantName: '陳大華' }), refused: PARTIES_CHANGED, after: { draft: { tenantName: '陳大華' } }, signers: [BROKER, OWNER, '陳大華 lessee@example.com'], pause: /UPDATE org\.contracts SET fields/, lateCode: 'disclosure_locked' },
  { name: '改承租人的 Email', run: (d, l) => d.saveFields(l, { tenantEmail: 'new-lessee@example.com' }), refused: PARTIES_CHANGED, after: { draft: { tenantEmail: 'new-lessee@example.com' } }, signers: [BROKER, OWNER, '王小明 new-lessee@example.com'], pause: /UPDATE org\.contracts SET fields/, lateCode: 'disclosure_locked' },
  { name: '改出租人的 Email', run: (d, l) => d.saveFields(l, { landlordEmail: 'new-owner@example.com' }), refused: PARTIES_CHANGED, after: { draft: { landlordEmail: 'new-owner@example.com' } }, signers: [BROKER, '林屋主 new-owner@example.com', TENANT], pause: /UPDATE org\.contracts SET fields/, lateCode: 'disclosure_locked' },
  { name: '改派經紀人', run: (d, l) => d.assignBroker(l, OTHER_BROKER), refused: refused('經紀業者剛改派經紀人，這次沒有送出。請確認後重新送簽'), after: { broker: '鄭經紀' }, signers: ['鄭經紀 other-broker@example.com', OWNER, TENANT], pause: /org\.assign_broker/, lateCode: 'disclosure_sending' },
  { name: '放棄案件', run: (d, l) => d.abandon(l), refused: refused('案件剛被放棄，不動產說明書沒有送出'), after: { caseState: 'aborted' }, signers: null, pause: /UPDATE org\.cases SET state/, lateCode: 'document_in_signing' },
  { name: '刪除租約草稿', run: (d, l) => d.deleteDraft(l), refused: refused('租約草稿剛被刪除，不動產說明書沒有送出'), after: { draft: null }, signers: null, pause: /DELETE FROM org\.contracts/, lateCode: 'document_in_signing' },
];

/** readyToSend 備好的樣子：沒有人改。 */
export const UNCHANGED = { caseState: 'draft', broker: '周經紀', draft: { tenantName: '王小明', tenantEmail: 'lessee@example.com', landlordName: '林屋主', landlordEmail: 'owner@example.com', rent: 20000 } };

export function describeDisclosureSigners(label: string, open: () => Promise<ConcurrentRouteDb>): void {
  describe(label, () => {
    const s = useDisclosureKit(open);

    describe.each(SIGNER_CHANGES)('$name', (change) => {
      it('服務商建立任務的期間：擋下並說明，不動產說明書送給原來的人，案件與草稿不變', async () => {
        const lease = await s.d.readyToSend();
        let blocked!: Reply;
        const sent = await s.d.send(lease, { during: async () => void (blocked = await change.run(s.d, lease)) });
        expect(blocked).toEqual(SENDING_BLOCKED);
        expect(sent).toMatchObject({ status: 200, sentFile: OLD_FILE });
        expect(await s.d.leaseOf(lease)).toEqual({ ...UNCHANGED, caseState: 'signing' });
        expect(await s.d.signersOf(lease)).toEqual([BROKER, OWNER, TENANT]);
        expect(await s.d.stateOf(lease)).toMatchObject({ status: 'signing', outbox: ['done'] });
        expect(createTaskHook.voided).toEqual([]);
      });

      it('讀取之後、開始建立任務之前：不呼叫服務商，說明是哪一種改變', async () => {
        const lease = await s.d.readyToSend();
        const sent = await s.d.send(lease, { afterRead: async () => expect(await change.run(s.d, lease)).toMatchObject({ status: 200 }) });
        expect(sent).toEqual({ ...change.refused, sentFile: null });
        expect(await s.d.leaseOf(lease)).toMatchObject(change.after);
        expect(await s.d.stateOf(lease)).toMatchObject({ status: 'draft', outbox: [] });
      });

      it('送簽中斷超過 10 分鐘後能做；那一次晚回來時不成立，服務商的任務撤回，之後能再送一次', async () => {
        const lease = await s.d.readyToSend();
        const late = await s.d.send(lease, {
          during: async () => {
            await s.d.startedAgo(lease, 9);
            expect(await change.run(s.d, lease)).toEqual(SENDING_BLOCKED);
            await s.d.startedAgo(lease, 11);
            expect(await change.run(s.d, lease)).toMatchObject({ status: 200 });
          },
        });
        expect(late).toEqual({ ...change.refused, sentFile: OLD_FILE });
        expect(createTaskHook.created).toHaveLength(1);
        expect(createTaskHook.voided).toEqual(createTaskHook.created);
        expect(await s.d.leaseOf(lease)).toMatchObject(change.after);
        expect(await s.d.stateOf(lease)).toMatchObject({ status: 'draft', outbox: ['failed'] });

        if (change.signers === null) return;
        expect(await s.d.send(lease)).toMatchObject({ status: 200 });
        expect(await s.d.signersOf(lease)).toEqual(change.signers);
        expect(await s.d.stateOf(lease)).toMatchObject({ status: 'signing', outbox: ['failed', 'done'] });
      });

      it('服務商拒絕建立任務之後：能做', async () => {
        const lease = await s.d.readyToSend();
        const failed = await s.d.send(lease, { during: () => Promise.reject(new Error('服務商拒絕')) });
        expect(failed.status).toBe(502);
        expect(await change.run(s.d, lease)).toMatchObject({ status: 200 });
        expect(await s.d.leaseOf(lease)).toMatchObject(change.after);
      });
    });

    it('送簽處理中改租約草稿的租金：照常成功，不動產說明書照常送出', async () => {
      const lease = await s.d.readyToSend();
      const sent = await s.d.send(lease, { during: async () => expect(await s.d.saveFields(lease, { rent: 25000 })).toMatchObject({ status: 200 }) });
      expect(sent).toMatchObject({ status: 200 });
      expect(await s.d.leaseOf(lease)).toMatchObject({ caseState: 'signing', draft: { rent: 25000 } });
    });

    it('草稿存的出租人姓名是舊的：送簽處理中改租金照常成功，不當成換人；送簽結束後存檔才帶入核對過的姓名', async () => {
      const lease = await s.d.readyToSend();
      await s.d.inHost(`UPDATE org.contracts SET fields = jsonb_set(fields, '{landlordName}', '"舊的姓名"') WHERE id = $1`, [lease.contractId]);
      const sent = await s.d.send(lease, {
        during: async () => {
          expect(await s.d.saveFields(lease, { rent: 25000 })).toMatchObject({ status: 200 });
          expect(await s.d.leaseOf(lease)).toMatchObject({ draft: { rent: 25000, landlordName: '舊的姓名' } });
        },
      });
      expect(sent).toMatchObject({ status: 200 });
      expect(await s.d.signersOf(lease)).toEqual([BROKER, OWNER, TENANT]);
      expect(await s.d.saveFields(lease, { rent: 26000 })).toMatchObject({ status: 200 });
      expect(await s.d.leaseOf(lease)).toMatchObject({ draft: { rent: 26000, landlordName: '林屋主' } });
    });

    it('送簽處理中在請求裡改出租人的姓名：存檔一律用核對過的姓名，請求的值不生效，所以不會換人', async () => {
      const lease = await s.d.readyToSend();
      const sent = await s.d.send(lease, { during: async () => expect(await s.d.saveFields(lease, { landlordName: '別的姓名' })).toMatchObject({ status: 200 }) });
      expect(sent).toMatchObject({ status: 200 });
      expect(await s.d.leaseOf(lease)).toEqual({ ...UNCHANGED, caseState: 'signing' });
      expect(await s.d.signersOf(lease)).toEqual([BROKER, OWNER, TENANT]);
    });

    it('草稿存的出租人姓名是舊的：送簽處理中記錄交付日會帶入新的姓名，所以擋下並說明', async () => {
      const lease = await s.d.readyToSend();
      await s.d.inHost(`UPDATE org.contracts SET fields = jsonb_set(fields, '{landlordName}', '"舊的姓名"') WHERE id = $1`, [lease.contractId]);
      let blocked!: Reply;
      const sent = await s.d.send(lease, { during: async () => void (blocked = await s.d.recordDelivery(lease)) });
      expect(blocked).toEqual(SENDING_BLOCKED);
      expect(sent).toMatchObject({ status: 200 });
    });

    it('讀取之後重新指派同一位經紀人：簽署人沒有變，送簽照常成立', async () => {
      const lease = await s.d.readyToSend();
      const sent = await s.d.send(lease, { afterRead: async () => expect(await s.d.assignBroker(lease, s.d.broker)).toMatchObject({ status: 200 }) });
      expect(sent).toMatchObject({ status: 200 });
      expect(await s.d.signersOf(lease)).toEqual([BROKER, OWNER, TENANT]);
    });

    it.each([
      { what: 'Email', table: 'control.parties', column: 'email', key: 'id', to: 'moved-broker@example.com', from: 'broker@example.com', signer: '周經紀 moved-broker@example.com' },
      { what: '證書的有效期限', table: 'registry.practitioners', column: 'valid_until', key: 'party_id', to: '2037-03-01', from: '2036-03-01', signer: BROKER },
    ])('讀取之後同一位經紀人的登錄變了（$what）：這次不成立並說明，重新送簽送的是新的', async ({ table, column, key, to, from, signer }) => {
      const lease = await s.d.readyToSend();
      const set = (value: string) => s.d.kit.asOwner((x) => x.query(`UPDATE ${table} SET ${column} = $2 WHERE ${key} = $1`, [s.d.broker.partyId, value]));
      try {
        const sent = await s.d.send(lease, { afterRead: async () => void (await set(to)) });
        expect(sent).toEqual({ ...refused('經紀人的登錄資料剛有變更，這次沒有送出。請確認後重新送簽'), sentFile: null });
        expect(await s.d.send(lease)).toMatchObject({ status: 200 });
        expect(await s.d.signersOf(lease)).toEqual([signer, OWNER, TENANT]);

        // 建立任務的期間才變：寫回之前比對出來，任務撤回
        await set(from);
        const other = await s.d.readyToSend();
        const late = await s.d.send(other, { during: async () => void (await set(to)) });
        expect(late).toEqual({ ...refused('經紀人的登錄資料剛有變更，這次沒有送出。請確認後重新送簽'), sentFile: OLD_FILE });
        expect(createTaskHook.voided).toHaveLength(1);
      } finally {
        await set(from);
      }
    });

    it('送簽處理中在案件成員更正承租人的 Email：更正成功；寫回結果前比對出來，這次不成立並撤回任務，重新送簽送給更正後的 Email', async () => {
      const lease = await s.d.readyToSend();
      const memberId = await s.d.joinLessee(lease);
      const sent = await s.d.send(lease, { during: async () => expect(await s.d.correctLesseeEmail(lease, memberId, 'corrected-lessee@example.com')).toMatchObject({ status: 200 }) });
      expect(sent).toEqual({ ...PARTIES_CHANGED, sentFile: OLD_FILE });
      expect(createTaskHook.created).toHaveLength(1);
      expect(createTaskHook.voided).toEqual(createTaskHook.created);
      expect(await s.d.leaseOf(lease)).toEqual(UNCHANGED);
      expect(await s.d.stateOf(lease)).toMatchObject({ status: 'draft', outbox: ['failed'] });

      expect(await s.d.send(lease)).toMatchObject({ status: 200 });
      expect(await s.d.signersOf(lease)).toEqual([BROKER, OWNER, '王小明 corrected-lessee@example.com']);
    });

    // 改派的函式先看案件是不是草稿，之後才寫席位。中間送簽成立時，只剩席位的守門擋得住（並行的案例在 disclosure-signers.pg.test.ts）
    it.each([
      { what: '新增', sql: `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id) SELECT $2, org_id, case_id, party_id, relation, slot, entity_id, employment_id FROM org.case_members WHERE case_id = $1 AND slot = 'lease.broker'`, values: () => [newUlid()] },
      { what: '更換', sql: `UPDATE org.case_members SET party_id = $2 WHERE case_id = $1 AND slot = 'lease.broker'`, values: () => [OTHER_BROKER.partyId] },
      { what: '移除', sql: `DELETE FROM org.case_members WHERE case_id = $1 AND slot = 'lease.broker'`, values: () => [] },
    ])('不動產說明書簽署中：資料庫擋下經紀人席位的$what；撤回之後能改派', async ({ sql, values }) => {
      const lease = await s.d.readyToSend();
      expect(await s.d.send(lease)).toMatchObject({ status: 200 });
      await expect(s.d.inHost(sql, [lease.caseId, ...values()])).rejects.toMatchObject({ code: 'CS002' });
      expect(await s.d.leaseOf(lease)).toEqual({ ...UNCHANGED, caseState: 'signing' });
      expect(await s.d.withdraw(lease)).toMatchObject({ status: 200 });
      expect(await s.d.assignBroker(lease, OTHER_BROKER)).toMatchObject({ status: 200 });
    });

    it('中斷的那一次晚回來時，第二次送簽已經成立：第一次不成立並撤回，第二次的任務不受影響', async () => {
      const lease = await s.d.readyToSend();
      const late = await s.d.send(lease, {
        during: async () => {
          await s.d.startedAgo(lease, 11);
          expect(await s.d.send(lease)).toMatchObject({ status: 200 });
        },
      });
      expect(late).toMatchObject({ status: 409, body: { error: '簽署標的或服務商任務編號已有簽署任務' } });
      expect(createTaskHook.created).toHaveLength(2);
      expect(createTaskHook.voided).toEqual([createTaskHook.created[1]]);
      expect(await s.d.leaseOf(lease)).toEqual({ ...UNCHANGED, caseState: 'signing' });
      expect(await s.d.signersOf(lease)).toEqual([BROKER, OWNER, TENANT]);
      expect(await s.d.withdraw(lease)).toMatchObject({ status: 200 });
    });

    it('沒有人改：回應與狀態不變，三位簽署人依序是經紀人、出租人、承租人', async () => {
      const lease = await s.d.readyToSend();
      expect(await s.d.send(lease)).toEqual({ status: 200, body: { data: { id: expect.any(String) } }, sentFile: OLD_FILE });
      expect(await s.d.leaseOf(lease)).toEqual({ ...UNCHANGED, caseState: 'signing' });
      expect(await s.d.signersOf(lease)).toEqual([BROKER, OWNER, TENANT]);
      expect(await s.d.stateOf(lease)).toEqual({ status: 'signing', keptFile: OLD_FILE, outbox: ['done'] });
      expect(createTaskHook.voided).toEqual([]);
    });
  });
}
