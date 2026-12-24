import type { DetailItem, DetailSection } from '@/components/reui/templates/DashboardDetailTemplate';
import type { PrototypeTemplateProps } from '@/components/reui/templates/PrototypeTemplate';
import { contractCaseOf } from './prototype-contract-case';
import { CONTRACT_DOC_SITUATIONS, CONTRACT_SAMPLES, contractDocPrototype } from './prototype-contract-doc';
import { CONTRACT_DRAFT_SITUATIONS, contractDraftPrototype, draftBlockers, emptyValues, longValues, readyValues, type ContractParams } from './prototype-contract-draft';

// 畫面文字檢查（src/lib/ui-copy/pages.ts）要的組合（#1468）：合約文件頁與擬約頁的每一種狀況各一頁。只給測試用。
// userData 是假資料（姓名、地址、金額、日期、帳號），不算畫面的用詞；extra 是靜態畫面看不到、使用者會讀到的字（確認視窗、擋下的清單、結果）。

const SEGMENT = 'case-11~lease.contract';

export interface ContractCopyRender {
  name: string;
  segment: string;
  params: ContractParams;
  userData: string[];
  extra: string[];
}

function fakeData(): string[] {
  const c = contractCaseOf(SEGMENT)!;
  const values = [readyValues(c), longValues(c), emptyValues(c)].flatMap((v) => Object.values(v));
  return [...new Set([c.assetTitle, c.landlord, c.tenant, ...values].filter((v) => v && !/^[a-z_.,]+$/.test(v)))];
}

const dialogText = (d: { title: string; description: string; confirm: string; cancel: string; lines?: readonly string[]; pairs?: readonly { label: string; value: string | readonly string[] }[] } | undefined) =>
  d ? [d.title, d.description, d.confirm, d.cancel, ...(d.lines ?? []), ...(d.pairs ?? []).flatMap((p) => [p.label, ...(typeof p.value === 'string' ? [p.value] : p.value)])] : [];
const itemsText = (items: readonly DetailItem[]) => items.flatMap((i) => [...(i.copy ? [i.copy.result] : []), ...(i.action ? [...dialogText(i.action.dialog), i.action.result] : [])]);
const sectionText = (sections: readonly DetailSection[]) => sections.flatMap((s) => (s.block.kind === 'items' ? itemsText(s.block.items) : s.block.kind === 'confirm' ? [...dialogText(s.block.action.dialog), s.block.action.result] : []));

function docExtra(view: PrototypeTemplateProps): string[] {
  const d = view.detail;
  if (!d) return [];
  const a = d.action;
  return [...(a ? [a.result, ...dialogText(a.dialog), ...(a.blocked ? [a.blocked.title] : [])] : []), ...(d.tabs?.items.flatMap((t) => sectionText(t.sections ?? [])) ?? [])];
}

export function contractCopyRenders(page: 'doc' | 'draft'): ContractCopyRender[] {
  const userData = fakeData();
  if (page === 'doc') {
    const combos: ContractParams[] = [...CONTRACT_SAMPLES.map((contract) => ({ contract })), ...CONTRACT_DOC_SITUATIONS.map((state) => ({ state })), { contract: 'awaiting-tenant', sent: '1' }, { contract: 'draft-missing', copied: '1' }, { contract: 'completed', state: 'long' }];
    return combos.map((params) => ({ name: `合約文件頁原型 ${JSON.stringify(params)}`, segment: SEGMENT, params, userData, extra: docExtra(contractDocPrototype(SEGMENT, params)) }));
  }
  const combos: ContractParams[] = [...CONTRACT_DRAFT_SITUATIONS.map((state) => ({ state })), ...['none', 'online', 'paper'].map((method) => ({ method })), { contract: 'draft-ready' }];
  return combos.map((params) => {
    const form = contractDraftPrototype(SEGMENT, params).form!;
    const blockers = draftBlockers(form.groups, form.initialValues).map((b) => b.text);
    const save = form.autosave ? Object.values(form.autosave.text) : [];
    return { name: `擬約頁原型 ${JSON.stringify(params)}`, segment: SEGMENT, params, userData, extra: [...blockers, ...save, form.leave.title, form.leave.description, form.leave.confirm, form.leave.cancel] };
  });
}
