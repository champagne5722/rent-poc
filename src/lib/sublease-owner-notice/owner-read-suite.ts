import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { newUlid } from '@/lib/pg/ulid';
import type { Actor, MovableEnv } from '@/lib/movables/movable-test-env';
import { partRangeText } from '@/lib/lease-notice/premises-clause';
import { leaseScopeOf, premisesPlaceOf } from '@/lib/lease-premises/scope';
import type { LeasePremisesTerms, SubleaseContractFields } from '@/lib/types';
import { getSubleaseNoticeForOwner } from './owner-read';

// 屋主讀轉租通知四項的定義者函式 org.owner_sublease_notice（migration 0327、0524、0525，#1025、#1317、#1492）。安全相關：跨組織讀取。
// PGlite 與真實 PostgreSQL 共用這一份。案件、合約與通知列直接以管理者連線寫入，觸發器照常生效。
// 每個判定條件各有一個不成立的案例，結果都是 null，與案件不存在相同。
// 經由 route 產生通知、合約全文被拒的案例在 src/app/api/cases/case-sublease-owner-notice-owner-read.route.test.ts。

const SUBTENANT = '李小姐';
const SUBTENANT_ADDRESS = '新北市板橋區文化路一段 100 號';
const REGISTERED_ADDRESS = '桃園市中壢區中正路 1 號';
const SUBTENANT_PHONE = '0912-345-678';
const SUBTENANT_ID_NO = 'A123456789';
const SUBTENANT_EMAIL = 'miss-li@example.com';
const PROPERTY_ADDRESS = '臺北市大安區和平東路一段 1 號 3 樓';

interface SeedOptions {
  /** 轉租契約的 terms.scope。 */
  scope?: 'whole' | 'part' | 'other';
  scopeNote?: string;
  partyB?: Record<string, string>;
  /** 轉租契約綁的範本版本。沒帶時欄位沒有這個鍵。型別放寬，才能寫入形狀不對的值。 */
  templateVersion?: unknown;
  /** 轉租契約書 v5 起的租賃範圍（#1317）。型別放寬，理由同上。 */
  premisesTerms?: unknown;
  /** 登記標示（#1492）。型別放寬，理由同上。 */
  premises?: unknown;
  /** 成為 owner 成員的人，預設是屋主。 */
  ownerParty?: string;
}

interface SubleaseCase {
  caseId: string;
  contractId: string;
}

export function describeSubleaseOwnerRead(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    });
    afterAll(() => env?.close());

    const hostOrg = () => env.practice.orgId;
    const inHost = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => env.ownerQuery<T>(sql, params, hostOrg());
    const emailOf = async (partyId: string) => (await env.ownerQuery<{ email: string }>('SELECT email FROM control.parties WHERE id = $1', [partyId]))[0].email;

    /** 業者組織的轉租案件：一份已簽完的轉租合約，指定的人是 owner 成員。還沒有通知。 */
    async function subleaseCase(options: SeedOptions = {}): Promise<SubleaseCase> {
      const caseId = newUlid();
      const contractId = newUlid();
      const fields = {
        propertyAddress: PROPERTY_ADDRESS,
        startDate: '2027-02-01',
        endDate: '2028-01-31',
        tenantName: SUBTENANT,
        tenantEmail: SUBTENANT_EMAIL,
        tenantPhone: SUBTENANT_PHONE,
        tenantIdNo: SUBTENANT_ID_NO,
        rent: 20000,
        deposit: 40000,
        ...(options.templateVersion === undefined ? {} : { templateVersion: options.templateVersion }),
        ...(options.premisesTerms === undefined ? {} : { premisesTerms: options.premisesTerms }),
        ...(options.premises === undefined ? {} : { premises: options.premises }),
        terms: {
          ...(options.scope === undefined ? {} : { scope: options.scope }),
          ...(options.scopeNote === undefined ? {} : { scopeNote: options.scopeNote }),
          partyB: options.partyB ?? { mailingAddress: SUBTENANT_ADDRESS, phone: SUBTENANT_PHONE },
        },
      };
      await inHost(`INSERT INTO org.cases (id, org_id, state, case_kind, business_type, title) VALUES ($1, $2, 'draft', 'sublease', NULL, '轉租案件')`, [caseId, hostOrg()]);
      await inHost(
        `INSERT INTO org.contracts (id, org_id, property_id, contract_type, status, fields, signature_fields, case_id) VALUES ($1, $2, NULL, 'sublease', 'draft', $3::jsonb, '[]'::jsonb, $4)`,
        [contractId, hostOrg(), JSON.stringify(fields), caseId],
      );
      await inHost(ATTACH_CONTRACT_SQL, [caseId, contractId]);
      await inHost(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contractId]);
      await inHost(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'owner')`, [newUlid(), hostOrg(), caseId, options.ownerParty ?? env.owner.partyId]);
      return { caseId, contractId };
    }

    /** 平台排入的通知：一封信加一列留存。信還沒寄出。 */
    async function queueEmailNotice(s: SubleaseCase, ownerParty = env.owner.partyId): Promise<string> {
      const emailId = newUlid();
      const to = await emailOf(ownerParty);
      await inHost(
        `INSERT INTO org.notification_emails (id, org_id, kind, to_email, from_name, subject, body_text) VALUES ($1, $2, 'sublease.owner_notice', $3, '業者', '轉租通知', '內文')`,
        [emailId, hostOrg(), to],
      );
      await inHost(
        `INSERT INTO org.sublease_owner_notices (id, org_id, case_id, master_case_id, contract_id, owner_party_id, recipient_email, subject, body_text, notification_email_id, origin)
         VALUES ($1, $2, $3, NULL, $4, $5, $6, '轉租通知', '內文', $7, 'contract_completed')`,
        [newUlid(), hostOrg(), s.caseId, s.contractId, ownerParty, to, emailId],
      );
      return emailId;
    }
    const markSent = (emailId: string) => inHost(`UPDATE org.notification_emails SET sent_at = now() WHERE id = $1`, [emailId]);
    /** 業者記錄系統外的書面通知。觸發器要求記錄人等於目前請求的使用者，所以同一句裡先設 app.party_id。 */
    const recordExternal = (s: SubleaseCase) =>
      inHost(
        `WITH s AS (SELECT set_config('app.party_id', $1::text, true))
         INSERT INTO org.sublease_owner_notices (id, org_id, case_id, master_case_id, contract_id, origin, requested_by_party_id, notified_on, notice_method)
         SELECT $2, $3, $4, NULL, $5, 'external_record', $1::text, (now() AT TIME ZONE 'Asia/Taipei')::date - 1, 'registered_mail' FROM s`,
        [env.practice.partyId, newUlid(), hostOrg(), s.caseId, s.contractId],
      );
    /** 已寄出的通知。 */
    async function sentNotice(options: SeedOptions = {}): Promise<SubleaseCase> {
      const s = await subleaseCase(options);
      await markSent(await queueEmailNotice(s, options.ownerParty));
      return s;
    }

    const readAs = (actor: Actor, caseId: string) => env.as(actor, (tx) => getSubleaseNoticeForOwner(tx, caseId));
    const readAsOwner = (caseId: string) => readAs(env.owner, caseId);

    const FOUR_ITEMS = {
      propertyAddress: PROPERTY_ADDRESS,
      scope: 'whole',
      scopeNote: null,
      startDate: '2027-02-01',
      endDate: '2028-01-31',
      subtenantName: SUBTENANT,
      subtenantAddress: SUBTENANT_ADDRESS,
    };

    it('自己物件上、已寄出的通知：讀得到範圍、期間、次承租人姓名與通訊地址，只有這四項', async () => {
      const s = await sentNotice({ scope: 'whole' });
      const notice = await readAsOwner(s.caseId);
      expect(notice).toEqual(FOUR_ITEMS);
      const text = JSON.stringify(notice);
      for (const secret of [SUBTENANT_PHONE, SUBTENANT_ID_NO, SUBTENANT_EMAIL, '20000', '40000']) expect(text, secret).not.toContain(secret);
    });

    it('業者記錄了系統外的書面通知：也讀得到', async () => {
      const s = await subleaseCase({ scope: 'whole' });
      await recordExternal(s);
      expect(await readAsOwner(s.caseId)).toEqual(FOUR_ITEMS);
    });

    it('範圍：一部才帶位置說明，其他情形的位置說明是 null，與通知內容一致', async () => {
      const part = await readAsOwner((await sentNotice({ scope: 'part', scopeNote: '三樓東側房間' })).caseId);
      expect(part).toMatchObject({ scope: 'part', scopeNote: '三樓東側房間' });
      // 全部：就算契約殘留位置說明，也不回傳
      const whole = await readAsOwner((await sentNotice({ scope: 'whole', scopeNote: '三樓東側房間' })).caseId);
      expect(whole).toMatchObject({ scope: 'whole', scopeNote: null });
      // 沒填範圍，或填了不認得的值：視為全部
      for (const scope of [undefined, 'other'] as const) {
        const other = await readAsOwner((await sentNotice({ scope, scopeNote: '三樓東側房間' })).caseId);
        expect(other, String(scope)).toMatchObject({ scope: 'whole', scopeNote: null });
      }
    });

    it('轉租契約書 v5 起讀租賃標的的範圍（#1317），不讀舊的欄位；位置說明和通知信、附件二的寫法逐字相同', async () => {
      const PARTS: LeasePremisesTerms[] = [
        { scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20 },
        { scope: 'part', partFloor: ' 三層 ', partRoomKind: 'unit', partUnitNo: '301 室', partArea: 12.5 },
        { scope: 'part', partFloor: 'B1', partRoomKind: 'unit', partUnitNo: 'A', partArea: 33.333 },
        { scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 1, partArea: 1.005 },
        { scope: 'part', partFloor: '層', partRoomKind: 'unit' },
        { scope: 'part' },
      ];
      for (const premisesTerms of PARTS) {
        const notice = await readAsOwner((await sentNotice({ templateVersion: 5, premisesTerms, scope: 'whole', scopeNote: '舊的位置' })).caseId);
        expect(notice, JSON.stringify(premisesTerms)).toMatchObject({ scope: 'part', scopeNote: partRangeText(premisesTerms) });
      }
      const whole = await readAsOwner((await sentNotice({ templateVersion: 5, premisesTerms: { scope: 'whole', partFloor: '3' }, scope: 'part', scopeNote: '舊的位置' })).caseId);
      expect(whole).toMatchObject({ scope: 'whole', scopeNote: null });
    });

    /** 資料庫函式與 leaseScopeOf 對同一份欄位的結果相同，而且讀得到（不是資料庫錯誤）。 */
    async function expectSameAsScope(templateVersion: unknown, premisesTerms: unknown): Promise<void> {
      const old = { scope: 'part', scopeNote: '舊的位置' } as const;
      const range = leaseScopeOf('sublease', { templateVersion, premisesTerms, terms: old } as unknown as SubleaseContractFields);
      const notice = await readAsOwner((await sentNotice({ templateVersion, premisesTerms, ...old })).caseId);
      const expected = range.scope === 'part' ? { scope: 'part', scopeNote: range.note } : { scope: 'whole', scopeNote: null };
      expect(notice, JSON.stringify({ templateVersion, premisesTerms })).toMatchObject(expected);
    }

    it('合約欄位的值形狀不對：照樣讀得到，結果和通知信、附件二的取值規則相同', async () => {
      const PART = { scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20 };
      for (const version of ['5', ' 5 ', '4', '', '五', 'v5', '5abc', '+5', '5.', '.5', '5e0', '-5', '12345678901', 5.5, 1e300, true, null, {}]) await expectSameAsScope(version, PART);
      for (const bad of ['', ' ', '二', '2', null, true, [], {}, -1, 0, 0.005, 1e-7, 1e-300, 1.005, -0.005, -2.675, 1e13 + 0.123, 45035996273704.97, 123456789012345.67, 2 ** 53 + 2, 12345678901234567890, 1e20, 1e21, 1.5e22, 1e299]) await expectSameAsScope(5, { ...PART, partRooms: bad, partArea: bad });
      for (const bad of ['', 3, null, true, {}]) {
        await expectSameAsScope(5, { ...PART, partFloor: bad });
        await expectSameAsScope(5, { ...PART, partRoomKind: 'unit', partUnitNo: bad });
      }
      for (const terms of [null, 'part', [], { scope: 'half' }, { scope: 1 }, { ...PART, partRoomKind: 'other' }]) await expectSameAsScope(5, terms);
    });

    it('樓層與室號的空白：全形空白、不換行空白、定位字元與換行都和 TypeScript 的 trim() 一樣去掉，不看資料庫的語系', async () => {
      // String.prototype.trim() 去掉的每一個字元
      const SPACES = [0x9, 0xa, 0xb, 0xc, 0xd, 0x20, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff];
      const all = String.fromCodePoint(...SPACES);
      expect(all.trim()).toBe('');
      const values = [all, ...['\u3000', '\u00a0', '\t', '\n', all].flatMap((s) => [`3${s}層`, `${s}3${s}層${s}`, `${s}層`, `3${s}4${s}`])];
      for (const value of values) {
        await expectSameAsScope(5, { scope: 'part', partFloor: value, partRoomKind: 'unit', partUnitNo: value.replace('層', '室'), partArea: 20 });
      }
      const notice = await readAsOwner((await sentNotice({ templateVersion: 5, premisesTerms: { scope: 'part', partFloor: '3\u3000層', partArea: 20 } })).caseId);
      expect(notice?.scopeNote).toBe('第3層，面積20平方公尺');
    });

    it('沒有門牌的物件（#1492）：v5 起是房屋稅籍編號，和通知信、附件二、契約本文相同；有門牌與 v4 以下照舊是地址', async () => {
      const place = async (templateVersion: number, premises: unknown) => (await readAsOwner((await sentNotice({ templateVersion, premises, premisesTerms: { scope: 'whole' } })).caseId))?.propertyAddress;
      const expected = (templateVersion: number, premises: unknown) => premisesPlaceOf('sublease', { templateVersion, premises, propertyAddress: PROPERTY_ADDRESS } as unknown as SubleaseContractFields);
      expect(await place(5, { noDoorplate: true, houseTaxNo: '12345678' })).toBe('房屋稅籍編號：12345678');
      expect(await place(4, { noDoorplate: true, houseTaxNo: '12345678' })).toBe(PROPERTY_ADDRESS);
      const SHAPES = [{ noDoorplate: true, houseTaxNo: '\u3000 123 456 \t' }, { noDoorplate: true }, { noDoorplate: true, houseTaxNo: ' ' }, { noDoorplate: true, houseTaxNo: 123 }, { noDoorplate: 'true', houseTaxNo: '1' }, { noDoorplate: false, houseTaxNo: '1' }, { houseTaxNo: '1' }, {}, [], 'x'];
      for (const premises of SHAPES) for (const version of [4, 5]) expect(await place(version, premises), JSON.stringify({ version, premises })).toBe(expected(version, premises));
    });

    it('轉租契約書 v4 以下照舊讀舊的欄位，欄位裡有新的鍵也不讀', async () => {
      const notice = await readAsOwner((await sentNotice({ templateVersion: 4, premisesTerms: { scope: 'whole' }, scope: 'part', scopeNote: '三樓東側房間' })).caseId);
      expect(notice).toMatchObject({ scope: 'part', scopeNote: '三樓東側房間' });
    });

    it('次承租人通訊地址：先取通訊地址，沒有時取戶籍地址，都沒有時是空字串', async () => {
      expect((await readAsOwner((await sentNotice({ partyB: { mailingAddress: SUBTENANT_ADDRESS, registeredAddress: REGISTERED_ADDRESS } })).caseId))?.subtenantAddress).toBe(SUBTENANT_ADDRESS);
      expect((await readAsOwner((await sentNotice({ partyB: { mailingAddress: '', registeredAddress: REGISTERED_ADDRESS } })).caseId))?.subtenantAddress).toBe(REGISTERED_ADDRESS);
      expect((await readAsOwner((await sentNotice({ partyB: {} })).caseId))?.subtenantAddress).toBe('');
    });

    it('沒有記錄的通知：不回傳。沒有通知列、通知還沒寄出都是 null', async () => {
      const s = await subleaseCase();
      expect(await readAsOwner(s.caseId)).toBeNull();
      const emailId = await queueEmailNotice(s);
      expect(await readAsOwner(s.caseId)).toBeNull();
      await markSent(emailId);
      expect(await readAsOwner(s.caseId)).not.toBeNull();
    });

    it('別人看不到：另一位屋主、承租人、業者組織的人員都是 null，與案件不存在逐值相同', async () => {
      const s = await sentNotice();
      const ghost = await readAsOwner(newUlid());
      expect(ghost).toBeNull();
      expect(await readAs(env.stranger, s.caseId)).toEqual(ghost);
      const lessee = await env.newOrg();
      await inHost(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), hostOrg(), s.caseId, lessee.partyId]);
      expect(await readAs(lessee, s.caseId)).toEqual(ghost);
      // 業者組織的人員不是案件的 owner 成員，也走不通這個入口
      expect(await readAs(env.practice, s.caseId)).toEqual(ghost);
    });

    it('兩位屋主各有案件：各讀各的，互相讀不到', async () => {
      const a = await sentNotice();
      const b = await sentNotice({ ownerParty: env.stranger.partyId });
      expect(await readAsOwner(a.caseId)).not.toBeNull();
      expect(await readAsOwner(b.caseId)).toBeNull();
      expect(await readAs(env.stranger, b.caseId)).not.toBeNull();
      expect(await readAs(env.stranger, a.caseId)).toBeNull();
    });

    it('屋主的成員關係已結束：讀不到', async () => {
      const s = await sentNotice();
      expect(await readAsOwner(s.caseId)).not.toBeNull();
      await inHost(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now()) WHERE case_id = $1 AND relation = 'owner'`, [s.caseId]);
      expect(await readAsOwner(s.caseId)).toBeNull();
    });

    it('函式只有 app_rw 能執行：PUBLIC 不能，固定 search_path，執行完不改變呼叫者的組織脈絡', async () => {
      const [fn] = await env.ownerQuery<{ secdef: boolean; pub: boolean; rw: boolean; cfg: string[] | null }>(
        `SELECT p.prosecdef AS secdef, has_function_privilege('public', p.oid, 'EXECUTE') AS pub, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, p.proconfig AS cfg
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'org' AND p.proname = 'owner_sublease_notice'`,
      );
      expect(fn).toMatchObject({ secdef: true, pub: false, rw: true });
      expect(fn.cfg?.some((c) => c.startsWith('search_path=') && c.endsWith('pg_temp'))).toBe(true);
      const s = await sentNotice();
      const after = await env.as(env.owner, async (tx) => {
        await getSubleaseNoticeForOwner(tx, s.caseId);
        return (await tx.query<{ v: string }>(`SELECT current_setting('app.org_id', true) AS v`)).rows[0].v;
      });
      expect(after).toBe(env.owner.orgId);
    });
  });
}
