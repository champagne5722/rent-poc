// 委託租賃合約的類型定義（#855，ADR-0106 決議 1）。欄位、條文與檢核在 src/lib/letting-mandate，這裡只接上共用流程。
// 甲方是委託人（屋主），乙方是受託人（經紀業者），和委託管理合約相同。

import { blankLettingMandate, LETTING_MANDATE_FIELDS, lettingMandateIssues, type LettingMandateIssue } from '../letting-mandate';
import { TERMS, documentNameOf, partyLabels } from '../labels';
import { OPTIONAL_CLAUSE_LIBRARIES, TEMPLATES } from '../template-registry';
import type { ContractPartyRole, LettingMandateContractFields } from '../types';
import type { ContractTypeDefinition, InitialFieldsInput, PartyIdentity } from './types';

const PARTY_FIELD_LABELS: Record<ContractPartyRole, readonly [string, string]> = {
  party_a: [`${TERMS.mandator}姓名`, `${TERMS.mandator} Email`],
  party_b: [`${TERMS.mandatary}名稱`, `${TERMS.mandatary} Email`],
};

const EMAIL_PATTERN = /.+@.+\..+/;

const REQUIRED_LABELS = new Map(LETTING_MANDATE_FIELDS.flatMap((def) => (def.required ? [[`${def.key}|${def.required}`, def.label] as const] : [])));

const labelOf = (issue: LettingMandateIssue): string => REQUIRED_LABELS.get(`${issue.key}|${issue.message}`) ?? issue.message;
/** 精靈「雙方與期間」那一步的欄位鍵。 */
const PARTIES_KEYS = /^(mandatorName|mandatorEmail|mandatorContact|mandatary|broker|termStart|termEnd|fee|exclusive)/;

/** 沒填的欄位列名稱，填了但不對的列說明，同一句只列一次。Email 的格式另查，簽署連結要寄得到。 */
function issuesOf(f: LettingMandateContractFields): string[] {
  const issues = lettingMandateIssues(f).map(labelOf);
  if (f.mandatorEmail && !EMAIL_PATTERN.test(f.mandatorEmail)) issues.push(`${PARTY_FIELD_LABELS.party_a[1]} 的格式不對`);
  if (f.mandataryEmail && !EMAIL_PATTERN.test(f.mandataryEmail)) issues.push(`${PARTY_FIELD_LABELS.party_b[1]} 的格式不對`);
  return [...new Set(issues)];
}

export const lettingMandateDefinition: ContractTypeDefinition<LettingMandateContractFields> = {
  type: 'letting_mandate',
  documentName: documentNameOf('letting_mandate'),
  labels: partyLabels('letting_mandate'),
  templates: TEMPLATES.letting_mandate,
  optionalClauses: OPTIONAL_CLAUSE_LIBRARIES.letting_mandate,

  party: (fields, role): PartyIdentity =>
    role === 'party_a' ? { name: fields.mandatorName, email: fields.mandatorEmail } : { name: fields.mandataryName, email: fields.mandataryEmail },

  withParty: (fields, role, person) =>
    role === 'party_a'
      ? { ...fields, mandatorName: person.name, mandatorEmail: person.email }
      : { ...fields, mandataryName: person.name, mandataryEmail: person.email },

  partyFieldLabels: (role) => PARTY_FIELD_LABELS[role],
  missingFields: issuesOf,
  missingFieldsForSend: issuesOf,
  // 雙方、期間與報酬在精靈的「雙方與期間」，其餘在「委託內容」（LettingWizardUi 的分組）
  missingFieldsByStep: (f) => {
    const parties = new Set(lettingMandateIssues(f).filter((issue) => PARTIES_KEYS.test(issue.key)).map(labelOf));
    return issuesOf(f).map((label) => ({ label, step: parties.has(label) || label.includes('Email') ? ('parties' as const) : ('content' as const) }));
  },
  sendSupported: true,
  // 從申請建立，物件由申請帶入
  requiresProperty: false,

  initialFields({ routing }: InitialFieldsInput): LettingMandateContractFields {
    return { ...blankLettingMandate(), extra: '', ...(routing ? { routing } : {}) };
  },

  listSummary: (fields) => ({
    propertyName: fields.property.address || null,
    rent: fields.rent,
    partyB: { name: fields.mandataryName, email: fields.mandataryEmail },
    period: fields.termStart && fields.termEnd ? [fields.termStart, fields.termEnd] : null,
  }),
};
