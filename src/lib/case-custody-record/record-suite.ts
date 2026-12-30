import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACTION_IDS, ACTIONS, type ActionId, type ActionRule } from '../access';
import { Forbidden } from '../authorize';
import { openCaseLedger } from '../case-ledger';
import { setDefaultAccounts } from '../case-ledger/default-accounts';
import { insertCaseEvent, insertCaseMember, listCaseEvents, listCaseMembers, withCaseHandlerTx } from '../case-store';
import { handOver, type CaseCustodiesEnv } from '../case-store/case-custodies-suite';
import { buildCaseEvent } from '../cases';
import { getContract, listContractEvents } from '../contracts';
import { INQUIRY_TENANT_MAIL_KINDS } from '../inquiries/notice';
import { getInquiry, listInquiries, markInquiryDrafted } from '../inquiries/repository';
import { removeDraftPhoto } from '../inspection-records';
import { inquiryContactPurgeTimer } from '../jobs/timers/inquiry-contact-purge';
import { attachLayoutDiagram, deleteDraftReleasingDiagram, detachLayoutDiagram, findLayoutDiagram, releaseLayoutDiagram } from '../lease-premises/layout-diagram';
import { confirmReceipt, listReceipts } from '../ledger/receipts';
import { deactivatePaymentAccount, getPaymentAccount, listPaymentAccounts, registerPaymentAccount, updatePaymentAccount } from '../payment-accounts';
import { ORG_TABLE_CASES } from '../pg/rls-cases';
import { seedInspectionCertificate } from '../pg/rls-cases/inspection-certificate';
import { signCaseContract } from '../pg/signed-contract-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { addInternalNote, listRepairs } from '../repairs';
import type { RequestContext } from '../request-context';
import { applySigningResult } from '../transitions';
import { asRowOwner } from './boundary-suite';
import { findHandedOverFile, getHandedOverCase, listHandedOverCases } from './index';

// 前一手讀得到的紀錄（#1593）。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 接縫是 src/lib/case-custody-record 的公開介面：甲經手一件案件、換給乙、乙再做事，看甲讀到什麼、改得到什麼，與乙做得了什麼。

const TENANT = { name: '王小明', email: 'tenant-contact@example.com', phone: '0912345678' };
/** 這些字出現在紀錄裡，就推得出之後還有資料，或是不該給人看的內部欄位。 */
const FORBIDDEN_KEYS = /^(seq|postedTxid|stateVersion|updatedAt|objectKey|sha256|lastVersionId|orgId|actorPartyId|.*email.*|.*phone.*)$/i;

function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]);
}

/** 整份回傳裡的每一段文字，去掉分隔（不是字母也不是數字的字），全形換半形、換小寫。檢查用，不經過要測的程式。 */
function squashed(value: unknown): string[] {
  if (typeof value === 'string') return [value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')];
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap(squashed);
}

/** 一件案件的聯絡資料：每一個都存在不同的地方。squashed 是去掉分隔、國碼與開頭的 0 之後的樣子。 */
const KNOWN = {
  /** 承租人：簽署人與契約的 tenantEmail、partyB */
  tenant: { email: TENANT.email, phone: TENANT.phone },
  /** 出租人：契約的 partyA，電話帶分機 */
  landlordPhone: '(02)2345-6789#123',
  /** 管理人員：契約內層的 terms.manager */
  manager: { email: 'Manager.Lin@Example.com', phone: '+886 2 8765-4321' },
  /** 換手前改掉的電話：只在契約較早的版本 */
  replacedPhone: '0933-222-111',
  /** 只是案件成員，沒有簽署，也不在契約上 */
  memberEmail: 'co.lessee@example.org',
  /** 只是簽署人 */
  signerEmail: 'signer_only@example.net',
  squashed: ['912345678', '223456789', '23456789', '287654321', '933222111', 'tenantcontactexamplecom', 'managerlinexamplecom', 'colesseeexampleorg', 'signeronlyexamplenet'],
};

export function describeHandedOverRecord(label: string, open: () => Promise<CaseCustodiesEnv>): void {
  describe(label, () => {
    let env: CaseCustodiesEnv;
    const party = newUlid();
    beforeAll(async () => {
      env = await open();
      await env.asOwner((query) => query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [party, TENANT.email, TENANT.name]));
    }, 120_000);
    afterAll(() => env?.close());

    const inOrg = <T,>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId }, fn);
    /** 以現在的經手方處理甲的案件（withCaseHandlerTx 設的三個值）。 */
    const asHandler = <T,>(handler: string, caseId: string, fn: (tx: OrgTx) => Promise<T>) =>
      inOrg(handler, async (tx) => {
        await tx.query(`SELECT set_config('app.actor_org_id', $1, true), set_config('app.actor_case_id', $2, true), set_config('app.org_id', $3, true)`, [handler, caseId, env.orgA]);
        return fn(tx);
      });
    const giveTo = (to: string, caseId: string) => env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId, to }));
    /** 晚跑的排程：現在才填過去的迄日，交給乙。 */
    const endAt = (caseId: string, at: Date) =>
      env.asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
        await query(`UPDATE org.case_custodies SET ended_at = $2 WHERE case_id = $1`, [caseId, at]);
        await query(
          `INSERT INTO org.case_custodies (org_id, case_id, handler_org_id, basis, basis_id, started_at)
           SELECT org_id, case_id, $2, 'mandate_ended', $3, ended_at FROM org.case_custodies WHERE case_id = $1`,
          [caseId, env.orgB, newUlid()],
        );
      });
    const recordOf = (orgId: string, caseId: string) => inOrg(orgId, (tx) => getHandedOverCase(tx, caseId));
    async function newOrg(): Promise<string> {
      const id = newUlid();
      await env.asOwner((query) => query(`INSERT INTO control.orgs (id, name) VALUES ($1, '丙')`, [id]));
      return id;
    }
    /** `businessType` 傳 managed：出租人是屋主本人的代管租賃。預設的自管租賃，出租人是主辦組織自己的人（migration 0610）。 */
    async function newCase(businessType: 'self_managed' | 'managed' = 'self_managed'): Promise<string> {
      const id = newUlid();
      await inOrg(env.orgA, (tx) =>
        tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', $3, '換手前的標題')`, [id, env.orgA, businessType]),
      );
      return id;
    }
    /** 能登錄入帳的案件：合約雙方已簽完、帳務已開（#1721）。 */
    async function leaseCase(businessType: 'self_managed' | 'managed' = 'self_managed'): Promise<string> {
      const id = await newCase(businessType);
      await inOrg(env.orgA, async (tx) => {
        await signCaseContract(tx, id);
        await openCaseLedger(tx, id, { deposit: 60000, startDate: '2026-11-01', endDate: '2027-01-31', payDay: 5, rent: 30000 });
      });
      return id;
    }
    const addEvent = async (tx: OrgTx, caseId: string, note: string) => {
      await insertCaseEvent(tx, caseId, { event: buildCaseEvent('member_added', new Date(), { note }), actorPartyId: null });
      return true;
    };

    /** 各寫一筆事件、押金收款、點交、修繕。tag 標記是誰、什麼時候寫的。回傳每一筆的編號。 */
    async function work(tx: OrgTx, caseId: string, tag: string, amount: number): Promise<string[]> {
      const host = env.orgA;
      const [journal, account, receipt, inspection, repair, photo, internalNote] = Array.from({ length: 7 }, () => newUlid());
      await addEvent(tx, caseId, `事件 ${tag}`);
      await tx.query(
        `INSERT INTO org.payment_accounts (id, org_id, name, holder_kind, holder_name, account_kind, bank_code, account_last4) VALUES ($1, $2, '帳戶', 'other', 'x', 'general', '812', '0123')`,
        [account, host],
      );
      await tx.query(
        `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date) VALUES ($1, $2, $3, 'receipt_confirmed', $1, '2026-11-08')`,
        [journal, host, caseId],
      );
      await tx.query(
        `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES
           ($1, $2, $3, $4, 1, $5, $6::int, 0), ($7, $2, $3, $4, 2, $8, 0, $6::int)`,
        [newUlid(), host, caseId, journal, `asset.bank.${account}`, amount, newUlid(), `liability.deposit.${caseId}`],
      );
      await tx.query(
        `INSERT INTO org.receipt_confirmations (id, org_id, case_id, purpose, amount, value_date, payment_account_id, source, external_id, journal_id)
         VALUES ($1, $2, $3, 'security_deposit', $4, '2026-11-08', $5, 'manual', $1, $6)`,
        [receipt, host, caseId, amount, account, journal],
      );
      await tx.query(
        `INSERT INTO org.inspection_records (id, org_id, case_id, kind, equipment_rows, note, created_by_party_id) VALUES ($1, $2, $3, $4, '[]'::jsonb, $5, $6)`,
        [inspection, host, caseId, tag === '換手前' ? 'move_in' : 'move_out', `點交 ${tag}`, party],
      );
      await tx.query(
        `INSERT INTO org.repair_records (id, org_id, case_id, reporter_party_id, reporter_relation, description, created_by_party_id) VALUES ($1, $2, $3, $4, 'host', $5, $4)`,
        [repair, host, caseId, party, `修繕 ${tag}`],
      );
      await tx.query(
        `INSERT INTO org.repair_photos (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'image/jpeg', 10, 'a.jpg', $7)`,
        [photo, host, caseId, repair, `org/${host}/repair/${repair}/${photo}.jpg`, 'a'.repeat(64), party],
      );
      await tx.query(`INSERT INTO org.repair_internal_notes (id, org_id, case_id, record_id, author_party_id, body) VALUES ($1, $2, $3, $4, $5, $6)`, [
        internalNote,
        host,
        caseId,
        repair,
        party,
        `備註 ${tag}`,
      ]);
      return [journal, receipt, inspection, repair, photo, internalNote];
    }

    it('換手前後各寫一筆事件、收款、點交、修繕：前一手只讀得到換手前的，件數與押金餘額是換手前的', async () => {
      const caseId = await leaseCase();
      const before = await inOrg(env.orgA, (tx) => work(tx, caseId, '換手前', 1000));
      expect(await recordOf(env.orgA, caseId), '還在經手時讀現在的資料，沒有前一手的紀錄').toBeNull();
      await giveTo(env.orgB, caseId);
      const atHandOver = await recordOf(env.orgA, caseId);
      const after = await asHandler(env.orgB, caseId, async (tx) => {
        const made = await work(tx, caseId, '換手後', 20000);
        await tx.query(`UPDATE org.cases SET title = '換手後的標題', state = 'move_out' WHERE id = $1`, [caseId]);
        await tx.query(`UPDATE org.repair_records SET state = 'in_progress', started_at = now() WHERE id = $1`, [before[3]]);
        return made;
      });

      const record = (await recordOf(env.orgA, caseId))!;
      expect(record).toEqual(atHandOver);
      expect(record).toMatchObject({ title: '換手前的標題', state: 'active', deposit: { expectedAmount: 60000, balance: 1000 } });
      expect(record.events.map((e) => e.note)).toEqual(['事件 換手前']);
      expect(record.receipts.map((r) => r.amount)).toEqual([1000]);
      expect(record.journals).toHaveLength(1);
      expect(record.inspections.map((i) => i.note)).toEqual(['點交 換手前']);
      expect(record.repairs.map((r) => [r.description, r.state, r.internalNotes.map((n) => n.body)])).toEqual([['修繕 換手前', 'reported', ['備註 換手前']]]);
      expect(record.files.map((f) => f.id)).toEqual([before[4]]);
      const body = JSON.stringify(record);
      for (const id of after) expect(body).not.toContain(id);
      expect(body).not.toContain('換手後');

      const file = (id: string) => inOrg(env.orgA, (tx) => findHandedOverFile(tx, caseId, 'repair_photo', id));
      expect(await file(before[4])).toMatchObject({ id: before[4], recordId: before[3] });
      expect([await file(after[4]), await file(newUlid())]).toEqual([null, null]);
    });

    it('紀錄裡沒有流水號、版本與最後修改時間，也沒有承租人的聯絡資料；前一手讀不到成員與合約上的聯絡資料', async () => {
      const caseId = await leaseCase();
      const contractId = newUlid();
      await inOrg(env.orgA, async (tx) => {
        await work(tx, caseId, '換手前', 1000);
        await insertCaseMember(tx, caseId, { partyId: party, relation: 'lessee' }, new Date());
        await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, fields) VALUES ($1, $2, $3, $4)`, [
          contractId,
          env.orgA,
          caseId,
          JSON.stringify({ tenantName: TENANT.name, tenantEmail: TENANT.email, partyB: { phone: TENANT.phone }, rent: 20000 }),
        ]);
      });
      const contacts = () =>
        inOrg(env.orgA, async (tx) => ({ members: (await listCaseMembers(tx, caseId)).length, contract: await getContract(tx, contractId).then((c) => c !== null && c !== undefined) }));
      expect(await contacts()).toEqual({ members: 1, contract: true });
      await giveTo(env.orgB, caseId);
      expect(await contacts()).toEqual({ members: 0, contract: false });

      const record = (await recordOf(env.orgA, caseId))!;
      expect(record.contracts.find((c) => c.id === contractId)).toMatchObject({ parties: { partyB: TENANT.name }, rent: 20000 });
      expect(keysOf(record).filter((k) => FORBIDDEN_KEYS.test(k))).toEqual([]);
      expect(JSON.stringify(record)).not.toContain(TENANT.email);
      expect(JSON.stringify(record)).not.toContain(TENANT.phone);
    });

    it('整份紀錄的文字裡沒有簽署人與案件成員的 Email 與電話：送簽、拒簽、撤回的歷程與自己打的原因都拿掉，事件與角色保留；現在的經手方看到的不變', async () => {
      const caseId = await leaseCase();
      const [sentThenDeclined, sentThenVoided] = [newUlid(), newUlid()];
      const contact = `${TENANT.email} 電話 ${TENANT.phone}`;
      const photo = await inOrg(env.orgA, async (tx) => {
        const made = await work(tx, caseId, `請聯絡 ${contact}`, 1000);
        await insertCaseEvent(tx, caseId, { event: buildCaseEvent('terminated', new Date(), { reason: `改寄 ${contact}` }), actorPartyId: null });
        await tx.query('UPDATE org.cases SET title = $2 WHERE id = $1', [caseId, `松仁路套房 ${contact}`]);
        const named = newUlid();
        await tx.query(
          `INSERT INTO org.repair_photos (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
           VALUES ($1, $2, $3, $4, $5, $6, 'image/jpeg', 10, $7, $8)`,
          [named, env.orgA, caseId, made[3], `org/${env.orgA}/repair/${made[3]}/${named}.jpg`, 'a'.repeat(64), `${TENANT.phone} 漏水.jpg`, party],
        );
        for (const id of [sentThenDeclined, sentThenVoided]) {
          await tx.query(`INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)`, [id, env.orgA, caseId]);
          await applySigningResult(tx, id, { type: 'sent', first: { role: 'party_b', name: TENANT.name, email: TENANT.email } });
        }
        await applySigningResult(tx, sentThenDeclined, { type: 'declined', signer: { role: 'party_b', name: TENANT.name, email: TENANT.email }, reason: `請改寄 ${contact}` });
        await applySigningResult(tx, sentThenVoided, { type: 'voided' }, { note: `撤回原因：Email 打錯，應為 ${contact}` });
        return named;
      });
      const written = await inOrg(env.orgA, (tx) => listContractEvents(tx, sentThenDeclined));
      expect(written.map((e) => e.note)).toEqual([`寄送給承租人 ${TENANT.email}`, `請改寄 ${contact}`]);
      await giveTo(env.orgB, caseId);

      const record = (await recordOf(env.orgA, caseId))!;
      const historyOf = (id: string) => record.contracts.find((c) => c.id === id)!.events.map((e) => [e.type, e.note]);
      expect(historyOf(sentThenDeclined)).toEqual([['sent', '寄送給承租人'], ['declined', '請改寄 電話']]);
      expect(historyOf(sentThenVoided)).toEqual([['sent', '寄送給承租人'], ['voided', '撤回原因：Email 打錯，應為 電話']]);
      const file = await inOrg(env.orgA, (tx) => findHandedOverFile(tx, caseId, 'repair_photo', photo));
      const listed = (await inOrg(env.orgA, listHandedOverCases)).filter((c) => c.caseId === caseId);
      expect(listed.map((c) => c.title)).toEqual(['松仁路套房 電話']);
      const body = JSON.stringify([record, listed, file]);
      for (const secret of [TENANT.email, TENANT.phone]) expect(body).not.toContain(secret);
      expect(await asHandler(env.orgB, caseId, (tx) => listContractEvents(tx, sentThenDeclined))).toEqual(written);
    });

    it.each([
      ['Email 前後緊接中文', '請寄到a.b+c@mail.example.com謝謝', '請寄到謝謝'],
      ['Email 含中文', '寄給 王小明@例子.tw 了', '寄給 了'],
      ['全形的 Email 與電話', '找 a＠example.com 或 ０９１２－３４５－６７８', '找 或'],
      ['手機分段', '打 0912-345-678 或 0912 345 678', '打 或'],
      ['國碼', '打 +886 912-345-678 或 886912345678', '打 或'],
      ['市話與分機', '打 (02)2345-6789#123 或 037-123456 分機 5', '打 或'],
      ['分隔有空白、長橫線或斜線', '打 0912 - 345 - 678、0912—345—678 或 02/2345-6789', '打 、 或'],
      ['國碼後面多一個 0', '打 8860912345678 或 +886(0)2-2345-6789', '打 或'],
      ['號碼接在號碼或日期後面', '0912-345-678/02-2345-6789，2026-12-26-0912345678', '/，2026-12-26-'],
      ['Email 的句點是全形', '寄給 a＠example．com', '寄給'],
      ['民國日期、月日、電號與單價不動', '114-01-05 1250000 元，01-10 25000 元，2026-08 1500 2000，電號 07-12-3456-78-9，租金@1200.5元/坪', '114-01-05 1250000 元，01-10 25000 元，2026-08 1500 2000，電號 07-12-3456-78-9，租金@1200.5元/坪'],
      ['日期、時間、金額與門牌不動', '2026-01-02 2026-02-03 09:30 退 30000 元，松仁路 7 號 09 樓，單價 2@500', '2026-01-02 2026-02-03 09:30 退 30000 元，松仁路 7 號 09 樓，單價 2@500'],
      ['編號不動', '合約 #01KDC0912345678ABCDEFGHJKM', '合約 #01KDC0912345678ABCDEFGHJKM'],
    ])('備註裡的聯絡資料：%s', async (_name, written, read) => {
      const caseId = await leaseCase();
      await inOrg(env.orgA, (tx) => addEvent(tx, caseId, written));
      await giveTo(env.orgB, caseId);
      expect((await recordOf(env.orgA, caseId))!.events.map((e) => e.note)).toEqual([read]);
    });

    it.each(['e076d772-0969-4146-87e5-01e976bea49a', 'P-0912-345-678', '0223456789'])('資料庫沒有限制格式的編號 %s：原樣回傳；備註裡夾著的 UUID 也不變', async (assetId) => {
      const caseId = newUlid();
      const uuid = '32278bd8-4c2d-43f2-8f03-2492269bc2cd';
      await inOrg(env.orgA, async (tx) => {
        await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type) VALUES ($1, $2, 'lease', 'draft', 'self_managed')`, [caseId, env.orgA]);
        await tx.query(`INSERT INTO org.case_targets (id, org_id, case_id, asset_type, asset_id) VALUES ($1, $2, $3, 'movable', $4)`, [newUlid(), env.orgA, caseId, assetId]);
        await addEvent(tx, caseId, `單號 ${uuid}，電話 ${TENANT.phone}`);
      });
      await giveTo(env.orgB, caseId);
      const record = (await recordOf(env.orgA, caseId))!;
      expect(record.targets.map((t) => t.assetId)).toEqual([assetId]);
      expect(record.events.map((e) => e.note)).toEqual([`單號 ${uuid}，電話`]);
    });

    /** 一件案件，聯絡資料寫在成員、簽署人與契約（KNOWN）。write 在換手前再寫別的東西。 */
    async function caseWithContacts(title: string, write: (tx: OrgTx, caseId: string) => Promise<void> = async () => {}): Promise<{ caseId: string; contractId: string }> {
      const caseId = await leaseCase();
      const [contractId, taskId, member] = [newUlid(), newUlid(), newUlid()];
      await env.asOwner((query) => query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '共同承租人') ON CONFLICT (email) DO NOTHING`, [member, KNOWN.memberEmail]));
      await inOrg(env.orgA, async (tx) => {
        await tx.query('UPDATE org.cases SET title = $2 WHERE id = $1', [caseId, title]);
        const { rows } = await tx.query<{ id: string }>('SELECT id FROM control.parties WHERE email = $1', [KNOWN.memberEmail]);
        await insertCaseMember(tx, caseId, { partyId: rows[0].id, relation: 'co_lessee' }, new Date());
        const fields = (phone: string) =>
          JSON.stringify({ tenantName: TENANT.name, tenantEmail: KNOWN.tenant.email, partyA: { phone: KNOWN.landlordPhone }, partyB: { phone }, terms: { manager: KNOWN.manager } });
        await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, fields) VALUES ($1, $2, $3, $4)`, [contractId, env.orgA, caseId, fields(KNOWN.replacedPhone)]);
        await tx.query(`UPDATE org.contracts SET fields = $2 WHERE id = $1`, [contractId, fields(KNOWN.tenant.phone)]);
        await tx.query(`INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $1, 'contract', $3)`, [taskId, env.orgA, contractId]);
        await tx.query(`INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email) VALUES ($1, $2, $3, 0, 'party_b', 'x', $4)`, [newUlid(), env.orgA, taskId, KNOWN.signerEmail]);
        await write(tx, caseId);
      });
      return { caseId, contractId };
    }
    const expectNoKnownContact = (value: unknown) => {
      const texts = squashed(value);
      for (const secret of KNOWN.squashed) expect(texts.filter((t) => t.includes(secret)), secret).toEqual([]);
    };

    /** 案件成員與簽署人的聯絡資料，不論前後接什麼、用什麼分隔。 */
    const WRITINGS: Array<[written: string, read: string]> = [
      ['5樓之1/02-2345-6789', '5樓之1/'],
      ['1.02-2345-6789', '1.'],
      ['02-2345-6789#123/02-8765-4321', '/'],
      ['找 wangxiaoming0912345678', '找 wangxiaoming'],
      ['打 0912_345_678', '打'],
      ['打 +886-912-345-678、00886912345678、886 (0)912 345 678 或 ８８６９１２３４５６７８', '打 、、 或'],
      ['打 ０９１２－３４５－６７８ 或 (02) 2345 6789 分機 5', '打 或'],
      ['打 0912\u00a0345\u2011678 或 0912\u200b345\u200b678', '打 或'],
      ['打 0912、345、678 或 0912 ... 345 ★ 678', '打 或'],
      ['夾在編號裡 AB1230912345678CD', '夾在編號裡 AB1230CD'],
      ['市話 2345-6789 沒有區碼', '市話 沒有區碼'],
      ['一段包著一段 0912 0912-345-678 345678', '一段包著一段'],
      ['以前的 0933、222、111', '以前的'],
      ['信箱 TENANT-CONTACT@EXAMPLE.COM', '信箱'],
      ['信箱 ｔｅｎａｎｔ－ｃｏｎｔａｃｔ＠ｅｘａｍｐｌｅ．ｃｏｍ', '信箱'],
      ['信箱 tenant-contact @ example . com 請收', '信箱 請收'],
      ['信箱 manager.lin_example.com', '信箱'],
      ['成員 co.lessee [at] 不算，co.lessee@example.org 算', '成員 co.lessee [at] 不算， 算'],
      ['簽署人 signer_only@example.net', '簽署人'],
    ];

    it('案件成員與簽署人的 Email 與電話：備註不論前後接什麼、用什麼分隔都拿掉，整份去掉分隔之後找不到任何一個；日期、金額與編號不動', async () => {
      const plain = '114-01-05 1250000 元，2026-12-26 退 912,345 元與 678 元，單號 32278bd8-4c2d-43f2-8f03-2492269bc2cd';
      const { caseId } = await caseWithContacts('松仁路套房', async (tx, id) => {
        for (const [written] of WRITINGS) await addEvent(tx, id, written);
        await addEvent(tx, id, plain);
        await work(tx, id, `找 wangxiaoming0912345678 或 ${KNOWN.manager.email}`, 1000);
      });
      await giveTo(env.orgB, caseId);
      const record = (await recordOf(env.orgA, caseId))!;
      const notes = record.events.map((e) => e.note);
      expect(notes.slice(0, WRITINGS.length)).toEqual(WRITINGS.map(([, read]) => read));
      expect(notes[WRITINGS.length]).toBe(plain);
      expect(record.repairs[0].description).toBe('修繕 找 wangxiaoming 或');
      expectNoKnownContact(record);
      expect(keysOf(record), '比對用的資料不回傳').not.toContain('contacts');
    });

    it.each([
      ['松仁路 5樓之1/02-2345-6789', '松仁路 5樓之1/'],
      ['wangxiaoming0912345678', 'wangxiaoming'],
      ['松仁路 0912_345_678', '松仁路'],
      ['松仁路 ＋８８６ ９１２ ３４５ ６７８', '松仁路'],
      ['松仁路 co.lessee_example.org', '松仁路'],
      ['松仁路 ＳＩＧＮＥＲ＿ＯＮＬＹ＠example.net', '松仁路'],
    ])('清單與紀錄的標題 %s：拿掉案件成員與簽署人的聯絡資料', async (title, read) => {
      const { caseId } = await caseWithContacts(title);
      await giveTo(env.orgB, caseId);
      const listed = (await inOrg(env.orgA, listHandedOverCases)).filter((c) => c.caseId === caseId);
      expect(listed.map((c) => c.title)).toEqual([read]);
      expect((await recordOf(env.orgA, caseId))!.title).toBe(read);
      expectNoKnownContact(listed);
      expect(Object.keys(listed[0]).sort()).toEqual(['caseId', 'caseKind', 'endedAt', 'startedAt', 'state', 'title']);
    });

    it('檔名裡案件成員與簽署人的聯絡資料：紀錄與下載用的檔名都拿掉，副檔名留著', async () => {
      const names: Record<string, string> = {
        'wangxiaoming0912345678.jpg': 'wangxiaoming.jpg',
        '0912_345_678.jpg': 'repair_photo.jpg',
        '漏水_00886-912-345-678.HEIC': '漏水_.HEIC',
        '1.02-2345-6789.png': '1..png',
        'signer_only_example.net.jpg': 'repair_photo.jpg',
        '20260105-1250000.jpg': '20260105-1250000.jpg',
      };
      const expected = new Map<string, string>();
      const { caseId } = await caseWithContacts('松仁路套房', async (tx, id) => {
        const recordId = newUlid();
        await tx.query(`INSERT INTO org.repair_records (id, org_id, case_id, reporter_party_id, reporter_relation, description, created_by_party_id) VALUES ($1, $2, $3, $4, 'host', '漏水', $4)`, [recordId, env.orgA, id, party]);
        for (const [written, read] of Object.entries(names)) {
          const photo = newUlid();
          expected.set(photo, read);
          await tx.query(
            `INSERT INTO org.repair_photos (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
             VALUES ($1, $2, $3, $4, $5, $6, 'image/jpeg', 10, $7, $8)`,
            [photo, env.orgA, id, recordId, `org/${env.orgA}/repair/${recordId}/${photo}.jpg`, 'a'.repeat(64), written, party],
          );
        }
      });
      await giveTo(env.orgB, caseId);
      const { files } = (await recordOf(env.orgA, caseId))!;
      expect(new Map(files.map((f) => [f.id, f.fileName]))).toEqual(expected);
      for (const [id, read] of expected) {
        const file = (await inOrg(env.orgA, (tx) => findHandedOverFile(tx, caseId, 'repair_photo', id)))!;
        expect(file.fileName).toBe(read);
        expectNoKnownContact(file.fileName);
      }
    });

    it('共有人、案件文件與點交證明的簽署人：聯絡資料同樣拿掉', async () => {
      const sign = async (tx: OrgTx, type: string, subjectId: string, email: string) => {
        const taskId = newUlid();
        await tx.query(`INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $1, $3, $4)`, [taskId, env.orgA, type, subjectId]);
        await tx.query(`INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email) VALUES ($1, $2, $3, 0, 'practitioner', 'x', $4)`, [newUlid(), env.orgA, taskId, email]);
      };
      const [documentId, requestId, requester] = [newUlid(), newUlid(), newUlid()];
      const { caseId, contractId } = await caseWithContacts('松仁路 0955、123、456', async (tx, id) => {
        await addEvent(tx, id, '共有人 0955、123、456 與 co_owner_example.com，經紀人 broker_example.com');
        await tx.query(`INSERT INTO org.documents (id, org_id, case_id, document_type) VALUES ($1, $2, $3, 'property_disclosure')`, [documentId, env.orgA, id]);
        await sign(tx, 'property_disclosure', documentId, 'broker@example.com');
      });
      await env.asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
        await query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, 'x')`, [requester, `requester-${requester.toLowerCase()}@example.com`]);
        await query(
          `INSERT INTO org.consent_sign_requests (id, org_id, created_by, contract_id, covered_row_no, covered_holder_masked, matter, template_version) VALUES ($1, $2, $3, $4, 1, '王*明', 'lease', 'v1')`,
          [requestId, env.orgA, requester, contractId],
        );
        await query(`INSERT INTO org.consent_sign_request_contacts (org_id, request_id, phone, email) VALUES ($1, $2, '+886955123456', 'co.owner@example.com')`, [env.orgA, requestId]);
      });
      const certificate = await inOrg(env.orgA, async (tx) => {
        const seeded = await seedInspectionCertificate(tx, env.orgA);
        await sign(tx, 'handover_certificate', seeded.id, 'inspect@example.com');
        await addEvent(tx, seeded.caseId, '點交 inspect_example.com');
        return seeded;
      });
      for (const id of [caseId, certificate.caseId]) await giveTo(env.orgB, id);
      const record = (await recordOf(env.orgA, caseId))!;
      expect([record.title, record.events[0].note]).toEqual(['松仁路', '共有人 與 ，經紀人']);
      expect((await recordOf(env.orgA, certificate.caseId))!.events.at(-1)!.note).toBe('點交');
    });

    it('換手之後改掉契約上的電話、換掉成員：前一手讀到的清單與紀錄不變，舊的聯絡資料照樣拿掉', async () => {
      const { caseId, contractId } = await caseWithContacts('松仁路 0912、345、678', (tx, id) => addEvent(tx, id, '打 0912、345、678 或 0955、666、777').then(() => {}));
      await giveTo(env.orgB, caseId);
      const read = async () => [await recordOf(env.orgA, caseId), (await inOrg(env.orgA, listHandedOverCases)).filter((c) => c.caseId === caseId)];
      const before = await read();
      await asHandler(env.orgB, caseId, async (tx) => {
        await tx.query(`UPDATE org.contracts SET fields = jsonb_build_object('partyB', jsonb_build_object('phone', '0955666777')) WHERE id = $1`, [contractId]);
        await tx.query(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), greatest(now(), lower(valid_period) + interval '1 microsecond'), '[)') WHERE case_id = $1`, [caseId]);
        await insertCaseMember(tx, caseId, { partyId: party, relation: 'lessee' }, new Date());
      });
      expect(await read()).toEqual(before);
      expect((before[0] as { events: Array<{ note: string }> }).events.map((e) => e.note)).toEqual(['打 或 0955、666、777']);
      expectNoKnownContact(before);
    });

    it('換手之後改派席位成員（刪掉再寫）：前一手讀到的清單與紀錄不變，原本那一位的 Email 照樣拿掉', async () => {
      const { caseId } = await caseWithContacts('松仁路 co、lessee_example.org', (tx, id) => addEvent(tx, id, '經紀人 co、lessee_example.org').then(() => {}));
      await giveTo(env.orgB, caseId);
      const read = async () => [await recordOf(env.orgA, caseId), (await inOrg(env.orgA, listHandedOverCases)).filter((c) => c.caseId === caseId)];
      const before = await read();
      await env.asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
        const { rows } = await query<{ id: string }>(`DELETE FROM org.case_members WHERE case_id = $1 AND relation = 'co_lessee' RETURNING id`, [caseId]);
        expect(rows).toHaveLength(1);
      });
      expect(await read()).toEqual(before);
      expectNoKnownContact(before);
    });

    it('刊登詢問的承租人、代辦申請的屋主：合約草稿還沒存到電話時，同樣拿掉；換手之後才填的不算', async () => {
      const write = async (note: string) => {
        const caseId = await newCase();
        const contractId = newUlid();
        await inOrg(env.orgA, async (tx) => {
          await tx.query(`INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)`, [contractId, env.orgA, caseId]);
          await addEvent(tx, caseId, note);
        });
        return { caseId, contractId };
      };
      const inquired = await write('小林 0912、345、678，lin_example.com');
      await inOrg(env.orgA, async (tx) => {
        const inquiryId = await ORG_TABLE_CASES['org.listing_inquiries'].seed(tx, env.orgA);
        await tx.query(`UPDATE org.listing_inquiries SET contract_id = $2, status = 'drafted' WHERE id = $1`, [inquiryId, inquired.contractId]);
      });
      const [proxied, later] = [await write('屋主 0977、888、999'), await write('屋主 0977、888、999')];
      const entityId = newUlid();
      const request = (caseId: string, confirmedAt: string) =>
        env.asOwner(async (query) => {
          const requestId = newUlid();
          await query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '測試管理公司', 'company', $2) ON CONFLICT DO NOTHING`, [entityId, env.orgA]);
          await query(
            `INSERT INTO registry.mandate_requests (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, created_at, link_expires_at, owner_org_id, claimed_at,
                proxy_owner, proxy_confirmed_at, proxy_notice_version, proxy_statement_version, proxy_ua_sha256, proxy_owner_contact)
             VALUES ($1, 'management', $2, $3, $4, md5($1) || md5($1), now() - interval '1 day', now() + interval '1 day', $5, now(),
                     '{"name":"x"}', ${confirmedAt}, 'v1', 'v1', md5($1) || md5($1),
                     '{"registeredAddress":"x","mailingAddress":"x","phone":"0977-888-999"}')`,
            [requestId, env.orgA, entityId, party, env.orgB],
          );
          await query(`INSERT INTO registry.request_cases (case_id, request_id, org_id, rental_unit_id, case_kind, state) SELECT $1, $2, $3, u.id, 'management', 'draft' FROM registry.rental_units u LIMIT 1`, [caseId, requestId, env.orgA]);
        });
      await request(proxied.caseId, `now() - interval '1 hour'`);
      for (const { caseId } of [inquired, proxied, later]) await giveTo(env.orgB, caseId);
      await request(later.caseId, 'clock_timestamp()');
      const notes = async (caseId: string) => (await recordOf(env.orgA, caseId))!.events.map((e) => e.note);
      expect(await notes(inquired.caseId)).toEqual(['小林 ，']);
      expect(await notes(proxied.caseId)).toEqual(['屋主']);
      expect(await notes(later.caseId)).toEqual(['屋主 0977、888、999']);
    });

    it('檔名裡的聯絡資料拿掉，副檔名留著；整個檔名都是聯絡資料時用種類當檔名', async () => {
      const caseId = await newCase();
      const names = { [`合約_${TENANT.email}.pdf`]: '合約.pdf', [`${TENANT.phone}.jpg`]: 'repair_photo.jpg', [TENANT.email]: 'repair_photo', 'IMG_1234@2x.png': 'IMG_1234@2x.png' };
      const expected = new Map<string, string>();
      await inOrg(env.orgA, async (tx) => {
        const recordId = newUlid();
        await tx.query(`INSERT INTO org.repair_records (id, org_id, case_id, reporter_party_id, reporter_relation, description, created_by_party_id) VALUES ($1, $2, $3, $4, 'host', '漏水', $4)`, [recordId, env.orgA, caseId, party]);
        for (const [written, read] of Object.entries(names)) {
          const id = newUlid();
          expected.set(id, read);
          await tx.query(
            `INSERT INTO org.repair_photos (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
             VALUES ($1, $2, $3, $4, $5, $6, 'image/jpeg', 10, $7, $8)`,
            [id, env.orgA, caseId, recordId, `org/${env.orgA}/repair/${recordId}/${id}.jpg`, 'a'.repeat(64), written, party],
          );
        }
      });
      await giveTo(env.orgB, caseId);
      expect(new Map((await recordOf(env.orgA, caseId))!.files.map((f) => [f.id, f.fileName]))).toEqual(expected);
      for (const [id, read] of expected) expect(await inOrg(env.orgA, (tx) => findHandedOverFile(tx, caseId, 'repair_photo', id))).toMatchObject({ fileName: read });
    });

    it('迄日早於填寫的時間（排程晚跑）：迄日之後、填寫之前寫的也讀不到', async () => {
      const caseId = await newCase();
      await inOrg(env.orgA, (tx) => addEvent(tx, caseId, '迄日前'));
      const cut = await env.asOwner(async (query) => (await query<{ at: Date }>('SELECT clock_timestamp() AS at')).rows[0].at);
      await new Promise((resolve) => setTimeout(resolve, 10));
      await inOrg(env.orgA, (tx) => addEvent(tx, caseId, '迄日後'));
      await endAt(caseId, new Date(cut.getTime() + 5));
      expect((await recordOf(env.orgA, caseId))!.events.map((e) => e.note)).toEqual(['迄日前']);
    });

    it('迄日填 00:00、之後才刪掉一列、再填迄日：還沒交出去時刪掉的列不留版本，前一手讀不到它；交出去之後才刪的照舊讀得到', async () => {
      const caseId = await newCase();
      const [deletedBefore, deletedAfter] = [newUlid(), newUlid()];
      await inOrg(env.orgA, async (tx) => {
        for (const id of [deletedBefore, deletedAfter]) await tx.query(`INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)`, [id, env.orgA, caseId]);
      });
      const cut = await env.asOwner(async (query) => (await query<{ at: Date }>('SELECT clock_timestamp() AS at')).rows[0].at);
      await new Promise((resolve) => setTimeout(resolve, 10));
      await inOrg(env.orgA, (tx) => tx.query('DELETE FROM org.contracts WHERE id = $1', [deletedBefore]));
      await endAt(caseId, new Date(cut.getTime() + 5));
      await asHandler(env.orgB, caseId, (tx) => tx.query('DELETE FROM org.contracts WHERE id = $1', [deletedAfter]));
      expect((await recordOf(env.orgA, caseId))!.contracts.map((c) => c.id)).toEqual([deletedAfter]);
    });

    it('換手之後刪掉點交草稿的照片：前一手的紀錄裡有它，檔案就留著；沒換過手或換手之後才加的照片，檔案照舊刪', async () => {
      const draft = async (caseId: string, write: <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>) => {
        const recordId = newUlid();
        await write((tx) =>
          tx.query(`INSERT INTO org.inspection_records (id, org_id, case_id, kind, equipment_rows, created_by_party_id) VALUES ($1, $2, $3, 'move_in', '[]'::jsonb, $4)`, [recordId, env.orgA, caseId, party]),
        );
        return recordId;
      };
      const addPhoto = async (tx: OrgTx, caseId: string, recordId: string) => {
        const id = newUlid();
        await tx.query(
          `INSERT INTO org.inspection_photos (id, org_id, case_id, record_id, caption, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
           VALUES ($1, $2, $3, $4, '', $5, $6, 'image/jpeg', 10, 'a.jpg', $7)`,
          [id, env.orgA, caseId, recordId, `org/${env.orgA}/inspection/${recordId}/${id}.jpg`, 'a'.repeat(64), party],
        );
        return id;
      };
      const own = <T,>(fn: (tx: OrgTx) => Promise<T>) => inOrg(env.orgA, fn);
      const kept = await newCase();
      const keptRecord = await draft(kept, own);
      const photo = await own((tx) => addPhoto(tx, kept, keptRecord));
      expect(await own((tx) => removeDraftPhoto(tx, { caseId: kept, recordId: keptRecord, photoId: photo }))).toMatchObject({ ok: true, objectKey: expect.any(String) });

      const caseId = await newCase();
      const recordId = await draft(caseId, own);
      const old = await own((tx) => addPhoto(tx, caseId, recordId));
      await giveTo(env.orgB, caseId);
      const byB = <T,>(fn: (tx: OrgTx) => Promise<T>) => asHandler(env.orgB, caseId, fn);
      const added = await byB((tx) => addPhoto(tx, caseId, recordId));
      expect(await byB((tx) => removeDraftPhoto(tx, { caseId, recordId, photoId: old }))).toEqual({ ok: true, objectKey: null });
      expect(await byB((tx) => removeDraftPhoto(tx, { caseId, recordId, photoId: added }))).toMatchObject({ ok: true, objectKey: expect.any(String) });
      expect((await recordOf(env.orgA, caseId))!.files.map((f) => f.id)).toEqual([old]);
    });

    describe('契約的位置格局示意圖', () => {
      const own = <T,>(fn: (tx: OrgTx) => Promise<T>) => inOrg(env.orgA, fn);
      const newDraft = async (caseId: string) => {
        const id = newUlid();
        await own((tx) => tx.query(`INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)`, [id, env.orgA, caseId]));
        return id;
      };
      /** 上傳一張新圖掛到草稿，和換圖的 route 同一個順序。回新圖與提交之後要刪的舊檔。 */
      const upload = async (tx: OrgTx, contractId: string) => {
        const id = newUlid();
        const file = { id, objectKey: `org/${env.orgA}/layout-diagram/${id}.jpg`, sha256: 'a'.repeat(64), width: 100, height: 80 };
        const { saved, replacedObjectKey } = await attachLayoutDiagram(tx, (await getContract(tx, contractId, 'update'))!, file);
        expect(saved).toBe(true);
        return { ...file, replacedObjectKey };
      };
      const visible = async (id: string) => (await own((tx) => findLayoutDiagram(tx, id))) !== null;
      const deletedDirectly = (id: string) => own(async (tx) => (await tx.query('DELETE FROM org.contract_layout_diagrams WHERE id = $1 RETURNING id', [id])).rows.length);
      const diagrams = async (caseId: string) => (await recordOf(env.orgA, caseId))!.files.filter((f) => f.kind === 'layout_diagram').map((f) => [f.recordId, f.id]);

      it('只被交出去的合約引用的圖、乙上傳的圖：甲讀不到也刪不掉，紀錄裡仍是當時引用的那一張；乙換掉它，檔案留著', async () => {
        const caseId = await newCase();
        const contractId = await newDraft(caseId);
        const old = await own((tx) => upload(tx, contractId));
        expect(await visible(old.id)).toBe(true);
        await giveTo(env.orgB, caseId);
        const byB = <T,>(fn: (tx: OrgTx) => Promise<T>) => asHandler(env.orgB, caseId, fn);
        expect([await visible(old.id), await deletedDirectly(old.id), await own((tx) => releaseLayoutDiagram(tx, old.id))]).toEqual([false, 0, null]);
        expect(await byB((tx) => findLayoutDiagram(tx, old.id))).toMatchObject({ id: old.id });
        expect(await diagrams(caseId)).toEqual([[contractId, old.id]]);

        // 乙換圖：舊圖在甲的紀錄裡，不刪。乙自己再換一次：沒有人引用的那一張照舊刪
        const second = await byB((tx) => upload(tx, contractId));
        expect(second.replacedObjectKey).toBeNull();
        const third = await byB((tx) => upload(tx, contractId));
        expect(third.replacedObjectKey).toBe(second.objectKey);
        expect([await visible(old.id), await visible(third.id), await deletedDirectly(old.id), await deletedDirectly(third.id)]).toEqual([false, false, 0, 0]);
        expect(await byB((tx) => findLayoutDiagram(tx, third.id))).toMatchObject({ id: third.id });
        // 甲拿乙的圖掛到自己的草稿：和圖不存在相同
        const mine = await newDraft(await newCase());
        const link = (diagramId: string) => own((tx) => tx.query(`UPDATE org.contracts SET fields = jsonb_build_object('layoutDiagramId', $2::text) WHERE id = $1`, [mine, diagramId]));
        const refusals = await Promise.all([link(third.id), link(newUlid())].map((p) => p.then(() => 'ok', (e: { code?: string; message: string }) => `${e.code} ${e.message}`)));
        expect(refusals[0]).toBe(refusals[1]);
        expect(refusals[0]).toMatch(/^23503 /);

        // 乙刪掉整份草稿：甲的紀錄不變，圖也讀得到
        expect(await byB((tx) => deleteDraftReleasingDiagram(tx, contractId))).toEqual({ result: 'deleted', releasedObjectKey: third.objectKey });
        expect(await diagrams(caseId)).toEqual([[contractId, old.id]]);
        expect(await own((tx) => findHandedOverFile(tx, caseId, 'layout_diagram', old.id))).toMatchObject({ objectKey: old.objectKey, sha256: old.sha256, contentType: 'image/jpeg' });
        expect(await visible(old.id)).toBe(false);
      });

      it('乙上傳、現在沒有合約引用的圖：甲刪不掉，和圖不存在相同；乙自己刪得掉（#1594）', async () => {
        const caseId = await newCase();
        const contractId = await newDraft(caseId);
        await giveTo(env.orgB, caseId);
        const byB = <T,>(fn: (tx: OrgTx) => Promise<T>) => asHandler(env.orgB, caseId, fn);
        const theirs = await byB((tx) => upload(tx, contractId));
        await byB((tx) => tx.query(`UPDATE org.contracts SET fields = fields - 'layoutDiagramId' WHERE id = $1`, [contractId]));
        expect(await own((tx) => releaseLayoutDiagram(tx, theirs.id))).toBeNull();
        expect(await byB((tx) => findLayoutDiagram(tx, theirs.id))).toMatchObject({ id: theirs.id });
        expect(await byB((tx) => releaseLayoutDiagram(tx, theirs.id))).toBe(theirs.objectKey);
      });

      it('甲自己還在經手的合約也引用同一張圖：甲照常使用；甲不再引用之後看不到它，檔案留給交出去的合約', async () => {
        const [caseId, kept] = [await newCase(), await newCase()];
        const [handed, mine] = [await newDraft(caseId), await newDraft(kept)];
        const file = await own((tx) => upload(tx, handed));
        await own((tx) => tx.query(`UPDATE org.contracts SET fields = jsonb_build_object('layoutDiagramId', $2::text) WHERE id = $1`, [mine, file.id]));
        await giveTo(env.orgB, caseId);
        expect(await visible(file.id)).toBe(true);
        expect(await own((tx) => releaseLayoutDiagram(tx, file.id))).toBeNull();
        const detached = await own(async (tx) => detachLayoutDiagram(tx, (await getContract(tx, mine, 'update'))!));
        expect(detached).toEqual({ saved: true, removedObjectKey: null });
        expect(await visible(file.id)).toBe(false);
        expect(await asHandler(env.orgB, caseId, (tx) => findLayoutDiagram(tx, file.id))).toMatchObject({ id: file.id });
      });
    });

    describe('收款帳戶與入帳', () => {
      const own = <T,>(fn: (tx: OrgTx) => Promise<T>) => inOrg(env.orgA, fn);
      const input = (holderName: string, method: 'bank' | 'cash' = 'bank') => ({
        name: `${holderName}的帳戶`,
        holderKind: 'other' as const,
        holderName,
        method,
        bankCode: method === 'bank' ? '812' : null,
        accountLast4: method === 'bank' ? '0123' : null,
      });
      const register = async (tx: OrgTx, holderName: string) => {
        const result = await registerPaymentAccount(tx, input(holderName), null);
        if (!result.ok) throw new Error(result.error);
        return result.id;
      };
      const receive = (tx: OrgTx, caseId: string, paymentAccountId: string, externalId: string = newUlid()) =>
        confirmReceipt(tx, { source: 'manual', externalId, caseId, purpose: 'rent', amount: 1000, valueDate: '2026-11-08', paymentAccountId, recordedByPartyId: null, onBehalf: false });
      const locked = async (ids: string[]) => {
        const accounts = await own(listPaymentAccounts);
        return ids.map((id) => accounts.find((a) => a.id === id)?.locked);
      };

      it('換手時已有入帳的帳戶與案件的預設帳戶：前一手仍看到鎖定，持有人改不動；換手之後才有的入帳不影響它看到的', async () => {
        const caseId = await leaseCase();
        const [used, rentDefault, depositDefault, later] = await own(async (tx) => {
          const ids = [await register(tx, '已入帳'), await register(tx, '租金預設'), await register(tx, '押金預設'), await register(tx, '之後才入帳')];
          expect(await receive(tx, caseId, ids[0])).toMatchObject({ ok: true });
          expect(await setDefaultAccounts(tx, caseId, { rentAccountId: ids[1], depositAccountId: ids[2] })).toEqual({ ok: true });
          return ids;
        });
        expect(await locked([used, rentDefault, depositDefault, later]), '換手前').toEqual([true, false, false, false]);
        await giveTo(env.orgB, caseId);
        expect(await locked([used, rentDefault, depositDefault, later]), '換手後').toEqual([true, true, true, false]);
        for (const id of [used, rentDefault, depositDefault]) {
          expect(await own((tx) => updatePaymentAccount(tx, id, input('改成別人')))).toEqual({ ok: false, error: 'locked' });
          await expect(own((tx) => tx.query(`UPDATE org.payment_accounts SET holder_name = '改成別人' WHERE id = $1`, [id]))).rejects.toThrow(/不得修改/);
          await expect(own((tx) => tx.query('UPDATE org.payment_accounts SET locked_at_handover = false WHERE id = $1', [id]))).rejects.toThrow(/不得/);
        }
        expect(await own((tx) => updatePaymentAccount(tx, used, { ...input('已入帳'), name: '只改名稱' }))).toEqual({ ok: true });

        // 乙收不進甲登錄、這件案件沒用過的帳戶：只回代碼，沒有產生分錄（#1594）
        const entries = (accountId: string) =>
          env.withTx({ kind: 'org', orgId: env.orgA, system: true }, async (tx) => (await tx.query('SELECT 1 FROM org.ledger_entries WHERE account = $1', [`asset.bank.${accountId}`])).rows.length);
        expect(await asHandler(env.orgB, caseId, (tx) => receive(tx, caseId, later))).toEqual({ ok: false, failure: { code: 'account_not_usable' } });
        expect(await entries(later)).toBe(0);
        // 乙收進這件案件換手前已用過的帳戶，再把案件交給丙：甲看到的都不變
        const seen = await own(listPaymentAccounts);
        expect(await asHandler(env.orgB, caseId, (tx) => receive(tx, caseId, used))).toMatchObject({ ok: true });
        expect(await entries(used)).toBe(2);
        expect(await locked([used, rentDefault, depositDefault, later]), '乙入帳之後').toEqual([true, true, true, false]);
        expect(await own(listPaymentAccounts)).toEqual(seen);
        await giveTo(await newOrg(), caseId);
        expect(await locked([used, rentDefault, depositDefault, later]), '乙交給丙之後').toEqual([true, true, true, false]);
        expect(await own(listPaymentAccounts)).toEqual(seen);
      });

      it('接手方入帳與設定預設帳戶：自己登錄的、這件案件用過的可以；前一手其他案件用過的、沒用過的不行，錯誤不含帳戶的內容（#1594）', async () => {
        const [caseId, other] = [await leaseCase(), await leaseCase()];
        const [usedHere, usedElsewhere, unused] = await own(async (tx) => {
          const ids = [await register(tx, '甲的祕密戶名一'), await register(tx, '甲的祕密戶名二'), await register(tx, '甲的祕密戶名三')];
          expect(await receive(tx, caseId, ids[0])).toMatchObject({ ok: true });
          expect(await receive(tx, other, ids[1])).toMatchObject({ ok: true });
          return ids;
        });
        // 換手前：甲自己的帳戶都能設成預設，和之前相同
        for (const id of [usedElsewhere, unused, usedHere]) expect(await own((tx) => setDefaultAccounts(tx, caseId, { rentAccountId: id }))).toEqual({ ok: true });
        await giveTo(env.orgB, caseId);
        const byB = <T,>(fn: (tx: OrgTx) => Promise<T>) => asHandler(env.orgB, caseId, fn);
        const theirs = await byB((tx) => register(tx, '乙的戶名'));
        for (const id of [theirs, usedHere]) {
          expect(await byB((tx) => receive(tx, caseId, id))).toMatchObject({ ok: true });
          expect(await byB((tx) => setDefaultAccounts(tx, caseId, { rentAccountId: id, depositAccountId: id }))).toEqual({ ok: true });
        }
        for (const id of [usedElsewhere, unused, newUlid()]) {
          expect(await byB((tx) => receive(tx, caseId, id))).toEqual({ ok: false, failure: { code: 'account_not_usable' } });
          expect(await byB((tx) => setDefaultAccounts(tx, caseId, { rentAccountId: id }))).toEqual({ ok: false, error: 'account_not_usable' });
          expect(await byB((tx) => setDefaultAccounts(tx, caseId, { depositAccountId: id }))).toEqual({ ok: false, error: 'account_not_usable' });
        }
        // 繞過程式直接寫：資料庫也擋，訊息不含帳戶的內容
        const direct = async (run: (tx: OrgTx) => Promise<unknown>) => {
          const error = await byB(run).then(() => null, (e: Error & { detail?: string }) => e);
          expect(error).toMatchObject({ code: '23514' });
          expect(`${error!.message} ${error!.detail ?? ''}`).not.toMatch(/祕密|0123/);
        };
        for (const id of [usedElsewhere, unused]) {
          await direct((tx) => tx.query('UPDATE org.cases SET default_rent_account_id = $2 WHERE id = $1', [caseId, id]));
          await direct((tx) => tx.query('UPDATE org.cases SET default_deposit_account_id = $2 WHERE id = $1', [caseId, id]));
          await direct(async (tx) => {
            const journal = newUlid();
            await tx.query(`INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date) VALUES ($1, $2, $3, 'test_posting', $1, '2026-11-08')`, [journal, env.orgA, caseId]);
            await tx.query(`INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES ($1, $2, $3, $4, 1, $5, 1, 0)`, [newUlid(), env.orgA, caseId, journal, `asset.bank.${id}`]);
          });
        }
      });

      it('帳戶記下由哪個組織登錄：前一手看不到、也用不了現在的經手方登錄的帳戶；兩邊登錄同一位持有人的現金收取不互撞', async () => {
        const [caseId, mine] = [await leaseCase(), await leaseCase()];
        await own((tx) => register(tx, '甲先登錄的人'));
        await giveTo(env.orgB, caseId);
        const byB = <T,>(fn: (tx: OrgTx) => Promise<T>) => asHandler(env.orgB, caseId, fn);
        const before = (await own(listPaymentAccounts)).map((a) => a.id);
        const theirs = await byB((tx) => register(tx, '乙先登錄的人'));
        // 甲已有這個人的現金收取，乙照樣登錄得了，得到自己的那一個
        expect(await byB((tx) => registerPaymentAccount(tx, input('甲先登錄的人'), null))).toMatchObject({ ok: true, cashAccountId: expect.any(String) });
        expect(await byB((tx) => receive(tx, caseId, theirs))).toMatchObject({ ok: true });

        expect((await own(listPaymentAccounts)).map((a) => a.id)).toEqual(before);
        expect(await own((tx) => getPaymentAccount(tx, theirs))).toBeNull();
        expect(await own((tx) => setDefaultAccounts(tx, mine, { rentAccountId: theirs }))).toEqual({ ok: false, error: 'account_not_usable' });
        expect(await own((tx) => receive(tx, mine, theirs))).toEqual({ ok: false, failure: { code: 'account_not_usable' } });
        // 甲明確登錄乙已登錄過的那個人：和沒有人登錄過相同
        expect(await own((tx) => registerPaymentAccount(tx, input('乙先登錄的人', 'cash'), null))).toMatchObject({ ok: true });

        // 案件回到甲：入帳看得到收進哪個帳戶，帳戶清單仍只有甲登錄的，乙的帳戶改不了也停用不了
        await giveTo(env.orgA, caseId);
        expect((await own((tx) => listReceipts(tx, caseId))).map((r) => r.accountName)).toEqual(['乙先登錄的人的帳戶']);
        expect((await own(listPaymentAccounts)).map((a) => a.id)).not.toContain(theirs);
        expect(await own((tx) => updatePaymentAccount(tx, theirs, input('改成別人')))).toEqual({ ok: false, error: 'not_found' });
        expect(await own((tx) => deactivatePaymentAccount(tx, theirs))).toEqual({ ok: false, error: 'not_found' });
      });

      it('接手方直接查帳戶：只有自己登錄的、這件案件用過的與設為預設的；前一手其他案件用過的與沒用過的查不到；前一手照舊全部查得到（#1594）', async () => {
        const [caseId, other] = [await leaseCase(), await leaseCase()];
        const [usedHere, rentDefault, usedElsewhere, defaultElsewhere, unused] = await own(async (tx) => {
          const ids: string[] = [];
          for (const name of ['查一', '查二', '查三', '查四', '查五']) ids.push(await register(tx, name));
          expect(await receive(tx, caseId, ids[0])).toMatchObject({ ok: true });
          expect(await receive(tx, other, ids[2])).toMatchObject({ ok: true });
          expect(await setDefaultAccounts(tx, caseId, { rentAccountId: ids[1] })).toEqual({ ok: true });
          expect(await setDefaultAccounts(tx, other, { rentAccountId: ids[3] })).toEqual({ ok: true });
          return ids;
        });
        const mine = [usedHere, rentDefault, usedElsewhere, defaultElsewhere, unused];
        const seen = async (tx: OrgTx) => (await tx.query<{ id: string }>('SELECT id FROM org.payment_accounts ORDER BY id')).rows.map((r) => r.id);
        const before = await own(seen);
        expect(before).toEqual(expect.arrayContaining(mine));
        await giveTo(env.orgB, caseId);
        const byB = <T,>(fn: (tx: OrgTx) => Promise<T>) => asHandler(env.orgB, caseId, fn);
        const theirs = await byB((tx) => registerPaymentAccount(tx, input('查六', 'cash'), null));
        if (!theirs.ok) throw new Error(theirs.error);
        // 乙另外接手過的案件也算，所以只比對這一題的帳戶
        expect((await byB(seen)).filter((id) => [...mine, theirs.id].includes(id))).toEqual([usedHere, rentDefault, theirs.id].sort());
        expect(await own(seen)).toEqual(before);
      });

      it('入帳的去重鍵：前一手填到現在的經手方用過的鍵，和沒有人用過相同；自己用過的照舊回去重衝突；案件回來後同一件案件的鍵照舊去重', async () => {
        const [caseId, mine] = [await leaseCase(), await leaseCase()];
        const account = await own((tx) => register(tx, '去重測試'));
        const key = (name: string) => `${name}-${caseId}`;
        expect(await own((tx) => receive(tx, caseId, account, key('甲用過')))).toMatchObject({ ok: true });
        await giveTo(env.orgB, caseId);
        const conflict = { ok: false, failure: { code: 'idempotency_conflict' } };
        expect(await asHandler(env.orgB, caseId, (tx) => receive(tx, caseId, account, key('乙用過')))).toMatchObject({ ok: true, duplicate: false });
        expect(await own((tx) => receive(tx, mine, account, key('乙用過')))).toMatchObject({ ok: true, duplicate: false });
        expect(await own((tx) => receive(tx, mine, account, key('甲用過')))).toEqual(conflict);
        // 反過來也一樣：乙看不出甲在自己的案件用過哪些鍵
        expect(await own((tx) => receive(tx, mine, account, key('甲在自己的案件用過')))).toMatchObject({ ok: true });
        expect(await asHandler(env.orgB, caseId, (tx) => receive(tx, caseId, account, key('甲在自己的案件用過')))).toMatchObject({ ok: true, duplicate: false });

        await giveTo(env.orgA, caseId);
        expect(await own((tx) => receive(tx, caseId, account, key('乙用過')))).toMatchObject({ ok: true, duplicate: true, confirmation: { caseId } });
      });
    });

    it('迄日填在未來：資料庫拒絕', async () => {
      const caseId = await newCase();
      const attempt = env.asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
        await query(`UPDATE org.case_custodies SET ended_at = clock_timestamp() + interval '1 hour' WHERE case_id = $1`, [caseId]);
      });
      await expect(attempt).rejects.toThrow(/迄日不得在未來/);
    });

    it('甲交給乙、乙交回甲、甲再交給丙：各自讀到自己最後一次迄日的紀錄，看不到別人寫的內部備註與原因', async () => {
      const orgC = await newOrg();
      const stranger = await newOrg();
      const caseId = await leaseCase();
      await inOrg(env.orgA, (tx) => work(tx, caseId, '換手前', 1000));
      await giveTo(env.orgB, caseId);
      await asHandler(env.orgB, caseId, (tx) => work(tx, caseId, '乙經手', 200));
      await giveTo(env.orgA, caseId);
      expect(await recordOf(env.orgA, caseId), '甲又是經手方，讀現在的資料').toBeNull();
      expect((await inOrg(env.orgA, (tx) => listCaseEvents(tx, caseId))).length).toBe(2);
      await inOrg(env.orgA, (tx) => addEvent(tx, caseId, '事件 甲第二次'));
      await giveTo(orgC, caseId);
      await asHandler(orgC, caseId, (tx) => addEvent(tx, caseId, '事件 丙經手'));

      const a = (await recordOf(env.orgA, caseId))!;
      expect(a.events.map((e) => e.note)).toEqual(['事件 換手前', null, '事件 甲第二次']);
      expect(a.repairs.flatMap((r) => r.internalNotes.map((n) => n.body))).toEqual(['備註 換手前']);
      expect(a.deposit.balance).toBe(1200);
      const b = (await recordOf(env.orgB, caseId))!;
      expect(b.events.map((e) => e.note)).toEqual([null, '事件 乙經手']);
      expect(b.repairs.flatMap((r) => r.internalNotes.map((n) => n.body))).toEqual(['備註 乙經手']);
      expect(await recordOf(orgC, caseId)).toBeNull();
      expect(await recordOf(stranger, caseId)).toBeNull();
    });

    it('修繕的內部備註：接手方讀不到前一手寫的，只讀得到自己寫的；前一手讀不到接手方寫的；收回來之後各自只看得到自己寫的（#1594）', async () => {
      const caseId = await leaseCase();
      const made = await inOrg(env.orgA, (tx) => work(tx, caseId, '換手前', 1000));
      const repairId = made[3];
      const notes = async (tx: OrgTx) => (await listRepairs(tx, caseId, 'lessor')).flatMap((r) => r.internalNotes!.map((n) => n.body));
      const add = (body: string) => (tx: OrgTx) => addInternalNote(tx, { caseId, repairId, actorPartyId: party, body });
      const byB = <T,>(fn: (tx: OrgTx) => Promise<T>) => asHandler(env.orgB, caseId, fn);
      const bySystem = <T,>(fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId: env.orgA, system: true }, fn);
      expect(await inOrg(env.orgA, notes)).toEqual(['備註 換手前']);

      await giveTo(env.orgB, caseId);
      expect(await byB(notes)).toEqual([]);
      expect(await byB(add('備註 乙寫的'))).toMatchObject({ ok: true, note: { body: '備註 乙寫的' } });
      expect(await byB(notes)).toEqual(['備註 乙寫的']);
      expect(await inOrg(env.orgA, async (tx) => (await tx.query('SELECT 1 FROM org.repair_internal_notes WHERE case_id = $1', [caseId])).rows)).toEqual([]);
      expect((await recordOf(env.orgA, caseId))!.repairs.flatMap((r) => r.internalNotes.map((n) => n.body))).toEqual(['備註 換手前']);
      expect(await bySystem(notes)).toEqual(['備註 換手前', '備註 乙寫的']);
      // 備註只增不改：兩邊都改不到、刪不到，不論是誰寫的
      for (const run of [byB, <T,>(fn: (tx: OrgTx) => Promise<T>) => inOrg(env.orgA, fn)]) {
        for (const sql of [`UPDATE org.repair_internal_notes SET body = '改' WHERE case_id = $1`, 'DELETE FROM org.repair_internal_notes WHERE case_id = $1']) {
          await expect(run((tx) => tx.query(sql, [caseId])), sql).rejects.toMatchObject({ code: '42501' });
        }
      }

      // 寫的組織不能填別人：冒充對方、或接手方記成資料所在的組織，資料庫都擋
      const forge = (run: <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>, inCase: string, inRepair: string, author: string | null) =>
        run((tx) =>
          tx.query(`INSERT INTO org.repair_internal_notes (id, org_id, case_id, record_id, author_party_id, body, author_org_id) VALUES ($1, $2, $3, $4, $5, '冒充', $6)`, [newUlid(), env.orgA, inCase, inRepair, party, author]),
        );
      await expect(forge(byB, caseId, repairId, null)).rejects.toMatchObject({ code: '23514' });
      await expect(forge(byB, caseId, repairId, env.orgA)).rejects.toMatchObject({ code: '23514' });
      const kept = await leaseCase();
      const keptRepair = (await inOrg(env.orgA, (tx) => work(tx, kept, '沒有換手', 1000)))[3];
      await expect(forge((fn) => inOrg(env.orgA, fn), kept, keptRepair, env.orgB)).rejects.toMatchObject({ code: '23514' });

      await giveTo(env.orgA, caseId);
      expect(await inOrg(env.orgA, notes)).toEqual(['備註 換手前']);
      expect((await recordOf(env.orgB, caseId))!.repairs.flatMap((r) => r.internalNotes.map((n) => n.body))).toEqual(['備註 乙寫的']);
    });

    it('修繕的內部備註：接手的屋主同時是案件的出租人，用自己的成員身分也讀不到前一手寫的（#1594）', async () => {
      const caseId = await leaseCase('managed');
      await inOrg(env.orgA, async (tx) => {
        await work(tx, caseId, '換手前', 1000);
        await insertCaseMember(tx, caseId, { partyId: party, relation: 'lessor' }, new Date());
      });
      const read = (orgId: string) =>
        env.withTx({ kind: 'org', orgId, partyId: party }, async (tx) => (await tx.query('SELECT 1 FROM org.repair_internal_notes WHERE case_id = $1', [caseId])).rows.length);
      const asPerson = () =>
        env.withTx({ kind: 'party', partyId: party }, async (tx) => (await tx.query<{ body: string }>('SELECT body FROM org.repair_internal_notes WHERE case_id = $1 ORDER BY id', [caseId])).rows.map((r) => r.body));
      expect(await read(env.orgB), '沒有換手過：成員讀得到，和之前相同').toBe(1);
      expect(await asPerson(), '沒有換手過：只用個人身分也讀得到').toEqual(['備註 換手前']);
      await giveTo(env.orgB, caseId);
      expect(await read(env.orgB)).toBe(0);
      expect(await asPerson(), '只用個人身分，沒有組織').toEqual([]);

      const { rows } = await inOrg(env.orgA, (tx) => tx.query<{ closed: boolean }>('SELECT org.internal_note_closed($1, $2, $3) AS closed', [env.orgA, caseId, env.orgB]));
      expect(rows, '前一手拿組織編號來問，問不出接手的是誰').toEqual([{ closed: true }]);
      await asHandler(env.orgB, caseId, async (tx) => {
        const { rows: repairs } = await tx.query<{ id: string }>('SELECT id FROM org.repair_records WHERE case_id = $1', [caseId]);
        await addInternalNote(tx, { caseId, repairId: repairs[0].id, actorPartyId: party, body: '備註 乙寫的' });
      });
      expect(await asPerson()).toEqual(['備註 乙寫的']);
      expect(await read(env.orgA), '前一手的人同時是案件的出租人').toBe(0);
    });

    it('經手過的案件清單：標題與狀態停在迄日那一刻；今天在經手的、別人的、從來沒有換過手的都不列', async () => {
      const orgC = await newOrg();
      const [handed, kept] = [await newCase(), await newCase()];
      await giveTo(orgC, handed);
      const dOrg = await newOrg();
      await giveTo(dOrg, handed);
      await asHandler(dOrg, handed, (tx) => tx.query(`UPDATE org.cases SET title = '丁改過' WHERE id = $1`, [handed]));
      const list = (orgId: string) => inOrg(orgId, listHandedOverCases);
      expect(await list(orgC)).toEqual([expect.objectContaining({ caseId: handed, title: '換手前的標題', state: 'active' })]);
      expect(await list(dOrg)).toEqual([]);
      const mine = (await list(env.orgA)).map((c) => c.caseId);
      expect(mine).toContain(handed);
      expect(mine).not.toContain(kept);
    });

    it('沒有換過手的案件：沒有前一手的紀錄，讀寫照舊', async () => {
      const caseId = await leaseCase();
      await inOrg(env.orgA, (tx) => work(tx, caseId, '換手前', 1000));
      expect([await recordOf(env.orgA, caseId), await recordOf(env.orgB, caseId), await recordOf(env.orgA, newUlid())]).toEqual([null, null, null]);
      expect((await inOrg(env.orgA, (tx) => listCaseEvents(tx, caseId))).length).toBe(1);
    });

    it('前一手新增任何一種案件資料都被拒；同一筆由經手方新增就收得下', async () => {
      const caseId = await leaseCase();
      await inOrg(env.orgA, (tx) => work(tx, caseId, '換手前', 1000));
      await giveTo(env.orgB, caseId);
      const tries: Array<[string, (tx: OrgTx) => Promise<unknown>]> = [
        ['事件', (tx) => addEvent(tx, caseId, '前一手')],
        ['成員', (tx) => insertCaseMember(tx, caseId, { partyId: party, relation: 'lessee' }, new Date())],
        ['合約', (tx) => tx.query(`INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)`, [newUlid(), env.orgA, caseId])],
        ['應收', (tx) =>
          tx.query(
            `INSERT INTO org.receivable_periods (id, org_id, case_id, period_key, period_start, period_end, due_date, amount) VALUES ($1, $2, $3, '2027-02', '2027-02-01', '2027-02-28', '2027-02-05', 1)`,
            [newUlid(), env.orgA, caseId],
          )],
        ['點交、收款、修繕', (tx) => work(tx, caseId, '前一手', 1)],
      ];
      for (const [name, write] of tries) {
        await expect(inOrg(env.orgA, write), name).rejects.toMatchObject({ code: '42501' });
        await expect(asHandler(env.orgB, caseId, write), name).resolves.toBeDefined();
      }
    });

    it('前一手走處理案件的入口：每一種寫入動作的拒絕都和案件不存在相同', async () => {
      const caseId = await newCase();
      await giveTo(env.orgB, caseId);
      const rc: Extract<RequestContext, { kind: 'org' }> = { kind: 'org', orgId: env.orgA, hasPracticeEntity: false, userId: newUlid(), partyId: party, role: 'admin', requestId: 't' };
      const reason = (id: string, action: ActionId) =>
        withCaseHandlerTx(rc, { caseId: id, action }, async () => undefined).then(
          () => '允許',
          (error: unknown) => {
            if (error instanceof Forbidden) return error.reason;
            throw error;
          },
        );
      const writes = ACTION_IDS.filter((id) => {
        const rule: ActionRule = ACTIONS[id];
        return rule.scope === 'case' && rule.effect === 'write';
      });
      expect(writes.length).toBeGreaterThan(10);
      for (const action of writes) {
        expect([await reason(caseId, action), await reason(newUlid(), action)], action).toEqual(['object_not_found', 'object_not_found']);
      }
    });

    describe('簽署途中換手：資料庫的守門對現在的經手方照樣有效，前一手什麼都改不到', () => {
      const UNDO = new Error('復原');
      /** 做完就復原，每一個動作看到的都是同一個狀態。回改到幾列，或資料庫的錯誤代碼。 */
      const attempt = async (as: (fn: (tx: OrgTx) => Promise<never>) => Promise<never>, sql: string, params: unknown[]) => {
        let changed = -1;
        return as(async (tx) => {
          changed = (await tx.query(sql, params)).rows.length;
          throw UNDO;
        }).catch((error: { code?: string }) => (error === UNDO ? changed : error.code));
      };
      /** 一件有租約草稿的案件，subject 是送簽的標的。attempts 依序試：放棄案件、換承租人的 Email、刪除租約草稿、新增經紀人的席位。 */
      const signingCase = async (subject: 'contract' | 'property_disclosure' | 'sublease_consent') => {
        const caseId = await newCase();
        const [contractId, documentId] = [newUlid(), newUlid()];
        await inOrg(env.orgA, async (tx) => {
          await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, fields) VALUES ($1, $2, $3, $4)`, [contractId, env.orgA, caseId, JSON.stringify({ tenantName: TENANT.name, tenantEmail: TENANT.email })]);
          if (subject !== 'contract') await tx.query(`INSERT INTO org.documents (id, org_id, case_id, document_type) VALUES ($1, $2, $3, $4)`, [documentId, env.orgA, caseId, subject]);
        });
        const attempts = async (orgId: string) => {
          const as = (fn: (tx: OrgTx) => Promise<never>) => (orgId === env.orgA ? inOrg(orgId, fn) : asHandler(orgId, caseId, fn));
          return [
            await attempt(as, `UPDATE org.cases SET state = 'aborted' WHERE id = $1 RETURNING id`, [caseId]),
            await attempt(as, `UPDATE org.contracts SET fields = fields || '{"tenantEmail":"other@example.com"}' WHERE id = $1 RETURNING id`, [contractId]),
            await attempt(as, `DELETE FROM org.contracts WHERE id = $1 RETURNING id`, [contractId]),
            await attempt(as, `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot) VALUES ($1, $2, $3, $4, 'broker', 'lease.broker') RETURNING id`, [newUlid(), env.orgA, caseId, party]),
          ];
        };
        return { caseId, contractId, documentId, attempts };
      };
      const PREVIOUS = [0, 0, 0, '42501'];
      // 席位沒帶執業主體：通過守門之後才被欄位的限制（23514）擋下，用來和守門的代碼區分
      const FREE = [1, 1, 1, '23514'];

      it.each([
        ['合約', 'contract', ['CS001', 'CS001', 'CS001', 'CS001']],
        ['不動產說明書', 'property_disclosure', ['CS002', 'CS002', 'CS002', 'CS002']],
        ['附件二', 'sublease_consent', ['CS003', 1, 1, '23514']],
      ] as const)('%s送簽處理中：該擋的擋下，送簽結束後就不擋', async (_name, subject, blocked) => {
        const { caseId, contractId, documentId, attempts } = await signingCase(subject);
        const outboxId = newUlid();
        await inOrg(env.orgA, (tx) =>
          tx.query(`INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id, status, updated_at) VALUES ($1, $2, 'create_sign_task', $3, $4, 'sending', now())`, [outboxId, env.orgA, subject, subject === 'contract' ? contractId : documentId]),
        );
        await giveTo(env.orgB, caseId);
        expect(await attempts(env.orgB)).toEqual(blocked);
        expect(await attempts(env.orgA)).toEqual(PREVIOUS);
        await asHandler(env.orgB, caseId, (tx) => tx.query(`UPDATE org.outbox SET status = 'failed' WHERE id = $1`, [outboxId]));
        expect(await attempts(env.orgB)).toEqual(FREE);
      });

      it.each([
        ['合約：不得放棄案件', 'contract', 0, 'CS001'],
        ['不動產說明書：不得改派經紀人', 'property_disclosure', 3, 'CS002'],
        ['附件二：不得放棄案件', 'sublease_consent', 0, 'CS003'],
      ] as const)('簽署中的%s', async (_name, subject, action, code) => {
        const { caseId, contractId, documentId, attempts } = await signingCase(subject);
        await inOrg(env.orgA, (tx) =>
          subject === 'contract'
            ? tx.query(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [contractId])
            : tx.query(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [documentId]),
        );
        await giveTo(env.orgB, caseId);
        expect((await attempts(env.orgB))[action]).toBe(code);
        expect(await attempts(env.orgA)).toEqual(PREVIOUS);
      });
    });

    it('案件成員與平台營運者：換手之後照舊讀得到現在的資料', async () => {
      const caseId = await newCase('managed');
      await inOrg(env.orgA, (tx) => insertCaseMember(tx, caseId, { partyId: party, relation: 'lessor' }, new Date()));
      await giveTo(env.orgB, caseId);
      await asHandler(env.orgB, caseId, (tx) => addEvent(tx, caseId, '換手後'));
      const title = (tx: { query: OrgTx['query'] }) => tx.query<{ title: string }>('SELECT title FROM org.cases WHERE id = $1', [caseId]).then((r) => r.rows.length);
      expect(await env.withTx({ kind: 'party', partyId: party }, title)).toBe(1);
      const events = await env.withTx({ kind: 'operator', operatorId: newUlid(), orgId: env.orgA, ticketId: 'T-1' }, (tx) => listCaseEvents(tx, caseId));
      expect(events).toHaveLength(1);
    });

    it('換手之後刪除合約草稿連同它的明細：前一手的紀錄不變', async () => {
      const caseId = await newCase();
      const contractId = newUlid();
      await inOrg(env.orgA, async (tx) => {
        await tx.query(`INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)`, [contractId, env.orgA, caseId]);
        await tx.query(`INSERT INTO org.contract_payee_accounts (id, org_id, contract_id, account_number) VALUES ($1, $2, $3, '00012345678')`, [newUlid(), env.orgA, contractId]);
      });
      await giveTo(env.orgB, caseId);
      const stored = () => inOrg(env.orgA, async (tx) => (await tx.query<{ r: string }>('SELECT org.handled_case_record($1)::text AS r', [caseId])).rows[0].r);
      const before = await stored();
      expect(JSON.parse(before).tables).toMatchObject({ contracts: [{ id: contractId }], contract_payee_accounts: [{ contract_id: contractId }] });
      await asHandler(env.orgB, caseId, (tx) => tx.query('DELETE FROM org.contracts WHERE id = $1', [contractId]));
      expect(await stored()).toBe(before);
    });

    it('刊登的詢問：擬成交出去的合約的那一筆，前一手讀不到、件數不含、改不了；同一個刊登的其他詢問與沒有換手的照舊（#1594）', async () => {
      const inquiry = async (listingId?: string) =>
        inOrg(env.orgA, async (tx) => {
          const id = await ORG_TABLE_CASES['org.listing_inquiries'].seed(tx, env.orgA);
          if (!listingId) return id;
          const other = newUlid();
          await tx.query(
            `INSERT INTO org.listing_inquiries (id, org_id, listing_id, name, phone, email, notice_version, consented_at) VALUES ($1, $2, $3, '小陳', '0911222333', 'lin@example.com', 'v', now())`,
            [other, env.orgA, listingId],
          );
          return other;
        });
      const drafted = async (id: string) => {
        const [caseId, contractId] = [await newCase(), newUlid()];
        await inOrg(env.orgA, async (tx) => {
          await tx.query('INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)', [contractId, env.orgA, caseId]);
          await markInquiryDrafted(tx, id, contractId);
        });
        return caseId;
      };
      const tenant = await inquiry();
      const listingId = (await inOrg(env.orgA, (tx) => getInquiry(tx, tenant)))!.listing_id;
      const [sameListing, kept] = [await inquiry(listingId), await inquiry()];
      const caseId = await drafted(tenant);
      await drafted(kept);
      const mine = async () => (await inOrg(env.orgA, listInquiries)).map((i) => i.id).filter((id) => [tenant, sameListing, kept].includes(id)).sort();
      expect(await mine()).toEqual([tenant, sameListing, kept].sort());

      await giveTo(env.orgB, caseId);
      expect(await mine()).toEqual([sameListing, kept].sort());
      expect(await inOrg(env.orgA, (tx) => getInquiry(tx, tenant))).toBeNull();
      // 接手的組織刪掉那份合約草稿之後仍然關上：重新看得到，等於說出接手之後刪了合約
      await asHandler(env.orgB, caseId, (tx) => tx.query('DELETE FROM org.contracts WHERE case_id = $1', [caseId]));
      expect(await mine()).toEqual([sameListing, kept].sort());
      expect((await inOrg(env.orgA, (tx) => tx.query('UPDATE org.listing_inquiries SET viewing_place = NULL WHERE id = $1 RETURNING id', [tenant]))).rows).toEqual([]);

      // 清除聯絡資料的排程仍看得到關上的那一筆：同一個 Email 還有沒清除的詢問，寄件紀錄先留著
      const mailId = newUlid();
      await inOrg(env.orgA, (tx) =>
        tx.query(`INSERT INTO org.notification_emails (id, org_id, kind, to_email, from_name, subject, body_text) VALUES ($1, $2, $3, 'lin@example.com', '平台', '主旨', '內文')`, [mailId, env.orgA, INQUIRY_TENANT_MAIL_KINDS[0]]),
      );
      await env.asOwner((query) =>
        asRowOwner(query, env.orgA, 'listings', () =>
          query(`UPDATE org.listings SET status = 'unlisted', unlisted_reason = 'manual', unlisted_at = now() - interval '91 days' WHERE id = $1`, [listingId]),
        ),
      );
      const purge = <T,>(fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId: env.orgA, system: true }, fn);
      const fires = await purge((tx) => inquiryContactPurgeTimer.scan(tx, '2026-12-26'));
      expect(fires.map((f) => f.subjectId)).toContain(sameListing);
      for (const fire of fires.filter((f) => f.subjectId === sameListing)) await purge((tx) => inquiryContactPurgeTimer.fire(tx, fire));
      expect(await inOrg(env.orgA, (tx) => getInquiry(tx, sameListing))).toMatchObject({ name: null, email: null });
      expect((await purge((tx) => tx.query('SELECT 1 FROM org.notification_emails WHERE id = $1', [mailId]))).rows).toHaveLength(1);
      expect((await purge((tx) => tx.query<{ email: string }>('SELECT email FROM org.listing_inquiries WHERE id = $1', [tenant]))).rows).toEqual([{ email: 'lin@example.com' }]);
    });
  });
}
