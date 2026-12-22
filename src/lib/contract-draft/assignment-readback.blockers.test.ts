import { describe, expect, it } from 'vitest';
import { missingFieldsForSendOf, partyFieldLabels, partyOf } from '../contract-types';
import { blankLettingMandate } from '../letting-mandate';
import { entityPartyRoles } from '../practitioner-assignment/seats';
import { evaluateRouting } from '../signature-routing';
import { initialFieldsFor } from '../contract-types';
import type { ContractType } from '../labels';
import { applyAssignmentReadback } from './assignment-readback';

// 四種需要執業人員簽章的業務，各用自己的真實席位組合（evaluateRouting 算出的席位）：
// 指派前，由簽署人帶入的當事人姓名與 Email 是缺項；套用讀回之後，這些缺項消失（#1282）。

const PROPERTY = { name: '大安區兩房', address: '台北市大安區某路 1 號', type: 'apartment', size: 20, default_rent: null } as never;
const ROUTING = {
  master_lease: { brokerMediated: false, caseKind: 'master_lease' },
  sublease: { brokerMediated: false, caseKind: 'sublease' },
} as const;

function fieldsOf(type: ContractType): Record<string, unknown> {
  if (type === 'letting_mandate') return { ...blankLettingMandate(), extra: '' } as unknown as Record<string, unknown>;
  if (type === 'management') return initialFieldsFor('management', {}) as unknown as Record<string, unknown>;
  return initialFieldsFor(type, { property: PROPERTY, routing: ROUTING[type as keyof typeof ROUTING] as never }) as unknown as Record<string, unknown>;
}

describe.each(['sublease', 'master_lease', 'management', 'letting_mandate'] as const)('%s', (type) => {
  const prev = fieldsOf(type);
  const routing = evaluateRouting(prev.routing, type);
  const roles = routing.ok ? entityPartyRoles(routing.plan) : [];
  const labels = roles.flatMap((role) => [...partyFieldLabels(type, role)]);
  const missing = (fields: Record<string, unknown>) => missingFieldsForSendOf({ contract_type: type, fields: fields as never });

  it('真實席位的執業主體是其中一方', () => {
    expect(routing.ok).toBe(true);
    expect(roles).toHaveLength(1);
  });

  it('指派前：簽署人帶入的姓名與 Email 是缺項', () => {
    for (const label of labels) expect(missing(prev), label).toContain(label);
  });

  it('套用讀回之後：這些缺項消失；使用者填的欄位不變', () => {
    const role = roles[0];
    // 讀回的合約：伺服端依所選簽署人把姓名與 Email 補進當事人欄位
    const person = { name: '林負責', email: 'signer@co.tw' };
    const remote = withPartyFields(type, prev, role, person);
    const next = applyAssignmentReadback(type, { ...prev, extra: '畫面上正在打的字' }, remote, roles) as Record<string, unknown>;
    expect(partyOf({ contract_type: type, fields: next as never }, role)).toEqual(person);
    const after = missing(next);
    for (const label of labels) expect(after, label).not.toContain(label);
    expect(next.extra).toBe('畫面上正在打的字');
  });
});

/** 模擬伺服端：把簽署人的姓名與 Email 寫進這一方的欄位。 */
function withPartyFields(type: ContractType, fields: Record<string, unknown>, role: 'party_a' | 'party_b', person: { name: string; email: string }): Record<string, unknown> {
  const keys: Record<string, [string, string]> = {
    'sublease:party_a': ['landlordName', 'landlordEmail'],
    'master_lease:party_b': ['tenantName', 'tenantEmail'],
    'management:party_b': ['mandataryName', 'mandataryEmail'],
    'letting_mandate:party_b': ['mandataryName', 'mandataryEmail'],
  };
  const [name, email] = keys[`${type}:${role}`];
  return { ...fields, [name]: person.name, [email]: person.email };
}
