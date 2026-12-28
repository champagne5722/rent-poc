import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { releaseCase } from '../case-store/case-release';
import { loadPrerequisites } from '../case-store/gate-facts';
import { ATTACH_CONTRACT_SQL, LINK_CASE_SQL } from '../case-store/link-sql';
import { cancelMoveOut, startMoveOut } from '../inspection-records/move-out';
import { createListing, getListing, publishListing } from '../listings';
import { listerNameFor, loadListingEligibility } from '../listings/eligibility';
import { loadMasterLeaseSendFacts } from '../master-lease-validity/facts';
import { subleaseSendProblem } from '../master-lease-validity/rules';
import type { MovableEnv } from '../movables/movable-test-env';
import { getProperty } from '../properties';
import { MIGRATIONS_DIR } from './test-harness';
import { newUlid } from './ulid';

// 包租案件取消退租後的轉租同意（#1455，migration 0510 與 0511）。PGlite 與真實 PostgreSQL 共用這一份。
// 發起與取消退租、送簽讀的事實、發布刊登、屋主結束案件都走 route 呼叫的同一組函式。其他狀態直接寫案件，測的是資料庫自己的防線。
// 經由 route 送簽到生效的案例在 src/app/api/cases/master-lease-practice-flow.route.test.ts。

/** 台北日期的今天，由資料庫取。 */
const TODAY = `(now() AT TIME ZONE 'Asia/Taipei')::date`;
const BACKFILL = readFileSync(path.join(MIGRATIONS_DIR, '0511_sublease_consent_backfill.sql'), 'utf8');

interface AuthorityRow extends Record<string, unknown> {
  id: string;
  rental_unit_id: string;
  source_document_id: string | null;
  is_primary: boolean;
  status: string;
  lapse_reason: string | null;
}

interface MasterLease {
  caseId: string;
  units: string[];
  documentIds: string[];
}

export function describeConsentAfterCancelledMoveOut(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    });
    afterAll(() => env?.close());

    /** 應用程式的角色（app_rw），業者的組織脈絡。 */
    const app = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => env.as(env.practice, (tx) => tx.query<T>(sql, params).then((r) => r.rows));
    /** 資料表的擁有者（app_owner），業者的組織脈絡。守門的觸發器對它同樣有效。 */
    const owner = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => env.ownerQuery<T>(sql, params, env.practice.orgId);

    /**
     * 生效中的包租案件：units 個租賃單位、consents 份依序完成的附件二，租期是前後各一年。
     * from 是屋主送出並已接受的住宅包租申請，沒有給時案件沒有來源申請，租賃單位由業者自己登錄。
     */
    async function masterLease(options: { units?: number; consents?: number; from?: { requestId: string; unitId: string } } = {}): Promise<MasterLease> {
      const caseId = newUlid();
      const units = options.from ? [options.from.unitId] : Array.from({ length: options.units ?? 1 }, () => newUlid());
      const documentIds = Array.from({ length: options.consents ?? 1 }, () => newUlid());
      const anchorId = newUlid();
      if (!options.from) await app('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, units[0], '取消退租測試地址']);
      for (const [i, unitId] of units.slice(1).entries()) {
        await owner(`INSERT INTO registry.rental_units (id, anchor_id, suffix, unit_type, created_by_org) VALUES ($1, $2, $3, 'sublet', $4)`, [unitId, anchorId, String(i + 1).padStart(4, '0'), env.practice.orgId]);
      }
      await app(
        `INSERT INTO org.cases (id, org_id, case_kind, state, title, rental_unit_id, source_request_id, term_start, term_end)
         VALUES ($1, $2, 'master_lease', 'draft', '包租案件', $3, $4, ${TODAY} - 365, ${TODAY} + 365)`,
        [caseId, env.practice.orgId, units[0], options.from?.requestId ?? null],
      );
      for (const unitId of units.slice(1)) await app(`INSERT INTO org.case_targets (org_id, case_id, rental_unit_id) VALUES ($1, $2, $3)`, [env.practice.orgId, caseId, unitId]);
      await setState(caseId, 'signing');
      for (const id of documentIds) {
        await app(`INSERT INTO org.documents (id, org_id, case_id, document_type) VALUES ($1, $2, $3, 'sublease_consent')`, [id, env.practice.orgId, caseId]);
        await app(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [id]);
        await app(`UPDATE org.documents SET status = 'completed', completed_at = now() WHERE id = $1`, [id]);
      }
      await setState(caseId, 'active');
      return { caseId, units, documentIds };
    }

    const setState = (caseId: string, state: string) => app(`UPDATE org.cases SET state = $2, updated_at = now() WHERE id = $1`, [caseId, state]);
    const start = async (caseId: string) => {
      // 租期是前後各一年，離到期還很久，所以用雙方同意提前終止（#1603：到期前 30 天起才能以到期發起退租）
      const agreedToday = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const endReason = { kind: 'mutual_termination', terminationDate: agreedToday, reason: '雙方談妥', agreedOn: agreedToday } as const;
      const result = await env.as(env.practice, (tx) => startMoveOut(tx, { caseId, actorPartyId: env.practice.partyId, endReason }));
      expect(result).toMatchObject({ ok: true, state: 'move_out' });
    };
    const cancel = async (caseId: string) => {
      const result = await env.as(env.practice, (tx) => cancelMoveOut(tx, { caseId, actorPartyId: env.practice.partyId }));
      expect(result).toEqual({ ok: true, state: 'active' });
    };
    const consents = (caseId: string) => app<AuthorityRow>(`SELECT * FROM org.leasing_authorities WHERE source_case_id = $1 ORDER BY registered_at, id`, [caseId]);
    const statuses = async (caseId: string) => (await consents(caseId)).map((a) => a.lapse_reason ?? a.status);
    const inForce = async (caseId: string) => (await app<{ ok: boolean }>('SELECT org.sublease_consent_in_force($1) AS ok', [caseId]))[0].ok;
    const lapse = (caseId: string, reason: string) =>
      app(`UPDATE org.leasing_authorities SET status = 'lapsed', lapsed_at = now(), lapse_reason = $2 WHERE source_case_id = $1 AND status <> 'lapsed'`, [caseId, reason]);
    /** 直接新增一筆有效的轉租同意，內容和系統登錄的相同。 */
    const insertConsent = (run: typeof app, m: MasterLease) =>
      run(
        `INSERT INTO org.leasing_authorities (id, org_id, rental_unit_id, kind, is_primary, status, source_case_id, source_document_id, registered_at)
         VALUES ($1, $2, $3, 'sublease_consent', false, 'verified', $4, $5, now())`,
        [newUlid(), env.practice.orgId, m.units[0], m.caseId, m.documentIds[0]],
      );
    /** 屋主送出、業者已接受的住宅包租申請，指定屋主已核對的一個租賃單位。 */
    const acceptedRequest = async () => {
      const { unitId } = await env.ownerUnit();
      return { unitId, requestId: await env.kit.seedRequest('accepted', [unitId], { kind: 'master_lease' }) };
    };
    const codeOf = (action: Promise<unknown>) =>
      action.then(
        () => 'ok',
        (error: { code?: string }) => error.code,
      );

    describe('取消退租後重新登錄', () => {
      it('新登錄一筆已驗證的，登錄時間是取消退租的時間；原本失效的那一筆一個欄位都不改', async () => {
        const m = await masterLease();
        await start(m.caseId);
        expect(await inForce(m.caseId)).toBe(false);
        const [lapsed] = await consents(m.caseId);
        expect(lapsed).toMatchObject({ status: 'lapsed', lapse_reason: 'case_ended' });

        await cancel(m.caseId);
        expect(await inForce(m.caseId)).toBe(true);
        const [first, second, ...rest] = await consents(m.caseId);
        expect(rest).toEqual([]);
        expect(first).toEqual(lapsed);
        expect(second).toMatchObject({ rental_unit_id: m.units[0], source_document_id: m.documentIds[0], is_primary: true, status: 'verified', lapsed_at: null, lapse_reason: null });
        // 事件看得出這段期間發生過退租與取消，新的一筆的時間就是取消的那一筆事件
        const events = await app<{ type: string; occurred_at: Date }>('SELECT type, occurred_at FROM org.case_events WHERE case_id = $1 ORDER BY id', [m.caseId]);
        expect(events.map((e) => e.type)).toEqual(['move_out_started', 'move_out_cancelled']);
        expect(second.registered_at).toEqual(events[1].occurred_at);
      });

      it('發起、取消、再發起、再取消：每一輪都成立，同一時間最多一筆有效', async () => {
        const m = await masterLease();
        await start(m.caseId);
        await cancel(m.caseId);
        expect(await statuses(m.caseId)).toEqual(['case_ended', 'verified']);
        await start(m.caseId);
        expect(await statuses(m.caseId)).toEqual(['case_ended', 'case_ended']);
        await cancel(m.caseId);
        expect(await statuses(m.caseId)).toEqual(['case_ended', 'case_ended', 'verified']);
      });

      it('業者在這個單位已有其他有效的主要權源：登錄成非主要的', async () => {
        const m = await masterLease();
        await start(m.caseId);
        await app(`INSERT INTO org.leasing_authorities (id, org_id, rental_unit_id, kind, is_primary, registered_at) VALUES ($1, $2, $3, 'ownership', true, now())`, [newUlid(), env.practice.orgId, m.units[0]]);
        await cancel(m.caseId);
        expect((await consents(m.caseId)).at(-1)).toMatchObject({ status: 'verified', is_primary: false });
      });

      it('多個租賃單位、重簽過的附件二：每一份在每個單位各恢復一筆，每個單位只有一筆主要的', async () => {
        const m = await masterLease({ units: 2, consents: 2 });
        const valid = async () =>
          (await consents(m.caseId))
            .filter((a) => a.status === 'verified')
            .map((a) => `${m.units.indexOf(a.rental_unit_id)}/${m.documentIds.indexOf(a.source_document_id!)}/${a.is_primary}`)
            .sort();
        const before = ['0/0/true', '0/1/false', '1/0/true', '1/1/false'];
        expect(await valid()).toEqual(before);
        await start(m.caseId);
        expect(await valid()).toEqual([]);
        await cancel(m.caseId);
        expect(await valid()).toEqual(before);
      });

      it.each(['user', 'upstream', 'handover', 'merged'])('因為其他原因失效的同意（%s）不恢復，中間恢復過一次也一樣', async (reason) => {
        const m = await masterLease();
        await start(m.caseId);
        await cancel(m.caseId);
        await lapse(m.caseId, reason);
        await start(m.caseId);
        await cancel(m.caseId);
        expect(await statuses(m.caseId)).toEqual(['case_ended', reason]);
        expect(await inForce(m.caseId)).toBe(false);
      });
    });

    describe('轉租送簽讀的事實', () => {
      it('發起退租前與取消退租後成立；退租中、結算中、已結案不成立', async () => {
        const m = await masterLease();
        const [subleaseId, contractId] = [newUlid(), newUlid()];
        await app(`INSERT INTO org.cases (id, org_id, case_kind, state, title, rental_unit_id) VALUES ($1, $2, 'sublease', 'draft', '轉租案件', $3)`, [subleaseId, env.practice.orgId, m.units[0]]);
        await app(LINK_CASE_SQL, [subleaseId, 'sublet_under', m.caseId]);
        const [{ today }] = await app<{ today: string }>(`SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS today`);
        const fields = { startDate: today, endDate: today };
        await app(
          `INSERT INTO org.contracts (id, org_id, contract_type, status, fields, signature_fields, case_id) VALUES ($1, $2, 'sublease', 'draft', $3::jsonb, '[]'::jsonb, $4)`,
          [contractId, env.practice.orgId, JSON.stringify(fields), subleaseId],
        );
        await app(ATTACH_CONTRACT_SQL, [subleaseId, contractId]);

        /** 送簽用的判斷（連結、包租狀態、轉租同意）與前提關係的函式（連結、包租狀態、涵蓋的租賃單位）。 */
        const read = () =>
          env.as(env.practice, async (tx) => {
            const facts = (await loadMasterLeaseSendFacts(tx, { id: contractId, contract_type: 'sublease', fields: fields as never }))!;
            return {
              state: facts.master?.state,
              consent: facts.subleaseConsent,
              problem: subleaseSendProblem(facts, today)?.code ?? null,
              prerequisites: (await loadPrerequisites(tx, [subleaseId], today)).get(subleaseId),
            };
          });
        const holds = { state: 'active', consent: true, problem: null, prerequisites: [{ link: 'sublet_under', effective: true }] };
        // 退租中能取消，取消之後會再生效，所以不算已經結束（#1675）
        const fails = (state: string) => ({ state, consent: false, problem: 'no_valid_master_lease', prerequisites: [{ link: 'sublet_under', effective: false, ...(state === 'move_out' ? {} : { ended: true }) }] });

        expect(await read()).toEqual(holds);
        await start(m.caseId);
        expect(await read()).toEqual(fails('move_out'));
        await cancel(m.caseId);
        expect(await read()).toEqual(holds);
        await start(m.caseId);
        for (const state of ['settling', 'closed']) {
          await setState(m.caseId, state);
          expect(await read()).toEqual(fails(state));
        }
      });
    });

    describe('取消退租後的刊登', () => {
      it('發起退租時下架，取消後仍是下架；業者重新發布後恢復刊登', async () => {
        const [entity] = await env.ownerQuery<{ id: string }>('SELECT id FROM registry.practice_entities WHERE org_id = $1', [env.practice.orgId]);
        await env.ownerQuery(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state) VALUES ($1, $2, 'master_lease', 'verified')`, [newUlid(), entity.id]);
        const from = await acceptedRequest();
        const m = await masterLease({ from });
        const propertyId = newUlid();
        // 和接受申請時建立的物件列相同，記著來源申請。沒有來源的會被當成業者自己的物件，不靠包租案件就能刊登
        await owner(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, '包租物件', '臺北市大安區某路 1 號', $4)`, [propertyId, env.practice.orgId, from.unitId, from.requestId]);
        const inPractice = <T>(fn: Parameters<typeof env.as<T>>[1]) => env.as(env.practice, fn);
        const listingId = await inPractice(async (tx) =>
          createListing(tx, env.practice.orgId, (await getProperty(tx, propertyId))!, {
            title: '轉租刊登', description: '', rent: 25000, deposit: 50000, management_fee: 0, available_from: null, building_age: null, legal_use: null,
          }),
        );
        const eligibility = () => inPractice(async (tx) => loadListingEligibility(tx, (await getProperty(tx, propertyId))!));
        /** 發布 route 的同一組步驟：有刊登權才發布，憑的是包租案件。 */
        const publish = () =>
          inPractice(async (tx) => {
            const right = await loadListingEligibility(tx, (await getProperty(tx, propertyId))!);
            if (!right.eligible) throw new Error(`沒有刊登權：${right.reason}`);
            return publishListing(tx, listingId, { sourceCaseId: right.caseId, listerLabel: await listerNameFor(tx, right), brokerEmploymentId: null });
          });
        const status = async () => {
          const listing = (await inPractice((tx) => getListing(tx, listingId)))!;
          const front = await env.withTx({ kind: 'control' }, (tx) => tx.query('SELECT 1 FROM control.published_listings WHERE listing_id = $1', [listingId]));
          return { status: listing.status, reason: listing.unlisted_reason, onFrontSite: front.rows.length === 1 };
        };
        const published = { status: 'published', reason: null, onFrontSite: true };
        const unlisted = { status: 'unlisted', reason: 'case_ended', onFrontSite: false };

        expect(await publish()).toBe(true);
        expect(await status()).toEqual(published);
        await start(m.caseId);
        expect(await status()).toEqual(unlisted);
        expect(await eligibility()).toEqual({ eligible: false, reason: 'no_listing_right' });
        await cancel(m.caseId);
        expect(await status()).toEqual(unlisted);
        expect(await eligibility()).toMatchObject({ eligible: true, caseId: m.caseId });
        expect(await publish()).toBe(true);
        expect(await status()).toEqual(published);
      });
    });

    describe('應用程式的角色不能讓已失效的同意變回有效', () => {
      it('自己新增一筆、改回有效、呼叫恢復的函式，全部被擋下', async () => {
        const m = await masterLease();
        // case_ended 是恢復的條件，生效中也是：只剩「誰在寫」能擋
        await lapse(m.caseId, 'case_ended');
        expect(await codeOf(insertConsent(app, m))).toBe('42501');
        expect(await codeOf(app(`UPDATE org.leasing_authorities SET status = 'verified', lapsed_at = NULL, lapse_reason = NULL WHERE source_case_id = $1`, [m.caseId]))).toBe('42501');
        expect(await codeOf(app('SELECT org.restore_sublease_consent_authority($1, $2, now())', [env.practice.orgId, m.caseId]))).toBe('42501');
        expect(await inForce(m.caseId)).toBe(false);
      });

      it('使用者停用的同意，資料表的擁有者也不能再登錄', async () => {
        const m = await masterLease();
        await lapse(m.caseId, 'user');
        expect(await codeOf(insertConsent(app, m))).toBe('42501');
        expect(await codeOf(insertConsent(owner, m))).toBe('42501');
      });

      it('附件二還沒完成、屬於別件案件、租賃單位不是標的：資料表的擁有者也不能登錄', async () => {
        const [m, other] = [await masterLease(), await masterLease()];
        const unfinished = newUlid();
        await app(`INSERT INTO org.documents (id, org_id, case_id, document_type) VALUES ($1, $2, $3, 'sublease_consent')`, [unfinished, env.practice.orgId, m.caseId]);
        await app(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [unfinished]);
        expect(await codeOf(insertConsent(owner, { ...m, documentIds: [unfinished] })), '還沒完成').toBe('42501');
        expect(await codeOf(insertConsent(owner, { ...other, caseId: m.caseId })), '屬於別件案件').toBe('42501');
        expect(await codeOf(insertConsent(owner, { ...m, units: other.units })), '不是標的').toBe('42501');
      });

      it('已有一筆有效時，同一份附件二不能在同一個單位再登錄一筆', async () => {
        const m = await masterLease();
        expect(await codeOf(insertConsent(owner, m))).toBe('23505');
      });
    });

    describe('結束或放棄的包租案件沒有有效的轉租同意', () => {
      it('退租中、結算中、已結案：沒有有效的，任何角色都新增不了', async () => {
        const m = await masterLease();
        await start(m.caseId);
        await cancel(m.caseId);
        await start(m.caseId);
        for (const state of ['move_out', 'settling', 'closed']) {
          if (state !== 'move_out') await setState(m.caseId, state);
          expect(await inForce(m.caseId), state).toBe(false);
          expect(await codeOf(insertConsent(app, m)), state).toBe('42501');
          expect(await codeOf(insertConsent(owner, m)), state).toBe('42501');
        }
      });

      it('恢復之後，屋主記錄結束此案件（生效中直接到已結案）：新的一筆失效，舊的一筆沒有被改寫', async () => {
        const m = await masterLease({ from: await acceptedRequest() });
        await start(m.caseId);
        await cancel(m.caseId);
        const [before] = await consents(m.caseId);
        expect(await statuses(m.caseId)).toEqual(['case_ended', 'verified']);
        // 屋主只能在租期過了之後結束
        await app(`UPDATE org.cases SET term_end = ${TODAY} - 1 WHERE id = $1`, [m.caseId]);
        // 和 withCaseMemberTx 授權之後的脈絡相同：業者的組織、屋主本人。授權在 route 的測試
        const released = await env.as({ orgId: env.practice.orgId, partyId: env.owner.partyId }, (tx) => releaseCase(tx, m.caseId, { actorPartyId: env.owner.partyId, by: 'lessor' }));
        expect(released).toMatchObject({ ok: true, state: 'closed' });

        const events = await app<{ type: string }>('SELECT type FROM org.case_events WHERE case_id = $1 ORDER BY id', [m.caseId]);
        expect(events.map((e) => e.type), '沒有再經過退租中').toEqual(['move_out_started', 'move_out_cancelled', 'closed']);
        expect(await statuses(m.caseId)).toEqual(['case_ended', 'case_ended']);
        expect((await consents(m.caseId))[0]).toEqual(before);
        expect(await inForce(m.caseId)).toBe(false);
      });

      it('簽署中放棄：同意失效，新增不了；放棄之後才完成的附件二不登錄，回寫也不失敗', async () => {
        const m = await masterLease();
        await setState(m.caseId, 'signing');
        const late = newUlid();
        await app(`INSERT INTO org.documents (id, org_id, case_id, document_type) VALUES ($1, $2, $3, 'sublease_consent')`, [late, env.practice.orgId, m.caseId]);
        await app(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [late]);
        expect(await codeOf(setState(m.caseId, 'aborted')), '附件二在簽署中，資料庫擋下放棄（#1667）').toBe('CS003');
        // 擋下之前（migration 0528）放棄的舊資料
        await owner('ALTER TABLE org.cases DISABLE TRIGGER cases_sublease_consent_sending_guard');
        try {
          await setState(m.caseId, 'aborted');
        } finally {
          await owner('ALTER TABLE org.cases ENABLE TRIGGER cases_sublease_consent_sending_guard');
        }
        expect(await codeOf(insertConsent(owner, m))).toBe('42501');
        await app(`UPDATE org.documents SET status = 'completed', completed_at = now() WHERE id = $1`, [late]);
        expect(await statuses(m.caseId)).toEqual(['case_ended']);
        expect(await inForce(m.caseId)).toBe(false);
      });
    });

    describe('既有資料的補登（migration 0511）', () => {
      const backfill = () => env.ownerQuery(BACKFILL);
      /** 修正之前取消退租：案件回到生效中，轉租同意沒有恢復。 */
      const cancelBeforeFix = async (caseId: string) => {
        await owner('ALTER TABLE org.cases DISABLE TRIGGER cases_restore_sublease_consent');
        try {
          await cancel(caseId);
        } finally {
          await owner('ALTER TABLE org.cases ENABLE TRIGGER cases_restore_sublease_consent');
        }
      };

      it('修正之前取消過退租、目前生效中的補登一筆，時間是最後一次取消；重跑不多登錄', async () => {
        const m = await masterLease();
        await start(m.caseId);
        await cancelBeforeFix(m.caseId);
        await start(m.caseId);
        await cancelBeforeFix(m.caseId);
        expect(await statuses(m.caseId)).toEqual(['case_ended']);
        await backfill();
        await backfill();
        expect(await statuses(m.caseId)).toEqual(['case_ended', 'verified']);
        const [row] = await app<{ same: boolean }>(
          `SELECT a.registered_at = (SELECT max(e.occurred_at) FROM org.case_events e WHERE e.case_id = $1 AND e.type = 'move_out_cancelled') AS same
             FROM org.leasing_authorities a WHERE a.source_case_id = $1 AND a.status = 'verified'`,
          [m.caseId],
        );
        expect(row.same).toBe(true);
        // 補登之後照常：再發起退租時失效
        await start(m.caseId);
        expect(await inForce(m.caseId)).toBe(false);
      });

      it('使用者停用的不恢復；退租中、結算中、已結案的不恢復；沒有取消過退租的不恢復', async () => {
        const disabled = await masterLease();
        await lapse(disabled.caseId, 'user');
        await start(disabled.caseId);
        await cancelBeforeFix(disabled.caseId);
        const ended: string[] = [];
        for (const state of ['move_out', 'settling', 'closed']) {
          const m = await masterLease();
          await start(m.caseId);
          await cancelBeforeFix(m.caseId);
          await start(m.caseId);
          if (state !== 'move_out') await setState(m.caseId, state);
          ended.push(m.caseId);
        }
        const neverCancelled = await masterLease();
        await lapse(neverCancelled.caseId, 'case_ended');
        await backfill();
        expect(await statuses(disabled.caseId)).toEqual(['user']);
        for (const caseId of ended) expect(await statuses(caseId)).toEqual(['case_ended']);
        expect(await statuses(neverCancelled.caseId)).toEqual(['case_ended']);
      });
    });
  });
}
