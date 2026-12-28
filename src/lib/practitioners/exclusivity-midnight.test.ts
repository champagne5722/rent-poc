import { currentNoticeVersion } from '../consent';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newUlid } from '../pg/ulid';
import { pdf, setupPracticeKit, type Account, type PracticeKit } from '../practice-entities/test-kit';
import { taiwanDate } from './dates';
import { createEmploymentFlow, recordConsentFlow, recordCredentialCheckFlow, registerCertificateFlow } from './index';

// MIL-260：專任規則的判斷用資料庫的 now() 算台北日期。測試的流程時鐘必須與資料庫用同一個時鐘。
// 登入時鐘每次登入前進 120 秒。登入時鐘的起點在台北 23:59 時，登入一次就跨日。
// 流程時鐘不受登入時鐘影響，到職日仍然是資料庫的今天，所以專任規則照常擋下。

/** 目前台北日期的 23:59（台灣沒有夏令時間，固定 UTC+8）。 */
const taipeiTonight2359 = (): Date => new Date(`${taiwanDate(new Date())}T23:59:00+08:00`);

let t: PracticeKit;
beforeAll(async () => {
  t = await setupPracticeKit({ loginClockOrigin: taipeiTonight2359() });
});
afterAll(() => t.close());
beforeEach(() => t.reset());

const certForm = () => ({
  certificateKind: 'rental_housing_manager',
  certYear: '112',
  certWord: '內授營',
  certSerial: '123456',
  issuedOn: '2024-03-01',
  validUntil: '2028-03-01',
  files: [pdf('證書.pdf')],
});
const checkForm = (over: Record<string, unknown> = {}) => ({
  channel: 'resim_manual',
  querySource: 'resim 證書查詢',
  result: 'match',
  note: '',
  validUntil: '2028-03-01',
  ...over,
});

const openItem = async (type: string, subjectId: string) =>
  (await t.registry<{ id: string }>(`SELECT id FROM registry.review_items WHERE type = $1 AND subject_id = $2 AND status = 'open'`, [type, subjectId]))[0].id;

describe('專任規則：登入時鐘起點在台北 23:59', () => {
  it('流程時鐘與資料庫的今天同日，不受登入時鐘跨日影響', async () => {
    const dbToday = (await t.registry<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Asia/Taipei')::date)::text AS d`))[0].d;
    await t.verifiedPracticeAccount('a@example.com');
    expect(taiwanDate(t.deps.now!())).toBe(dbToday);
  });

  it('甲方任職已核對後，同一個人在乙方建任職被專任規則擋下', async () => {
    const a = await t.verifiedPracticeAccount('a@example.com');
    const b = await t.verifiedPracticeAccount('b@example.com', { name: '乙公司', taxId: '22222222' });
    await recordConsentFlow(a, { decision: 'agree', version: currentNoticeVersion('certificate_pii') });
    expect(await registerCertificateFlow(a, certForm(), t.deps)).toMatchObject({ status: 'registered' });

    const op = await t.operatorAccount();
    const cert = (await t.registry<{ id: string }>(`SELECT id FROM registry.practitioners WHERE party_id = $1`, [a.partyId]))[0];
    const [emp] = await t.registry<{ id: string }>(
      `SELECT m.id FROM registry.practitioner_employments m JOIN registry.practice_entities e ON e.id = m.entity_id WHERE e.org_id = $1`,
      [a.orgId],
    );
    expect(await recordCredentialCheckFlow(op.run, await openItem('certificate', cert.id), checkForm(), t.deps)).toMatchObject({ status: 'recorded' });
    expect(await recordCredentialCheckFlow(op.run, await openItem('employment', emp.id), checkForm({ validUntil: '' }), t.deps)).toMatchObject({
      status: 'recorded',
      to: 'verified',
    });

    await t.registry('INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)', [newUlid(), b.orgId, a.userId, 'staff']);
    const bAsPerson: Account = { ...b, userId: a.userId, partyId: a.partyId, role: 'staff' };
    await recordConsentFlow(bAsPerson, { decision: 'agree', version: currentNoticeVersion('certificate_pii') });

    expect(await createEmploymentFlow(bAsPerson, { certificateId: cert.id }, t.deps)).toEqual({ status: 'blocked', message: '此證號已有在職紀錄' });
  });
});
