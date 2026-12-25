'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Lock } from 'lucide-react';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import type { ContractAnnexView } from '@/lib/contract-annex/view';
import { conditionAnnexIssues, conditionAnnexSigningDateLine } from '@/lib/master-lease-annex';
import { UNDECIDED_SIGNING_DATE_NOTE, conditionAnnexSigningLine, confirmationLetterSigningDateLine } from '@/lib/master-lease-annex/contract-date';
import { renderRepairAnnex, repairAnnexIssues, repairAnnexSigningDateLine } from '@/lib/master-lease-annex/repair';
import { NAV_LABEL } from '@/lib/nav/labels';
import LegalReviewNotice from '@/components/contract-doc/LegalReviewNotice';
import ConditionAnnexForm from './ConditionAnnexForm';
import RepairAnnexForm from './RepairAnnexForm';

// 包租契約書附件一與附件三的畫面（#862，ADR-0112 決議 5）。掛在 /contracts/[id]/attachments/[annex]。
// 版型是工作區加屬性欄（WorkspaceFrame）：標題是附件名，內容是照官方範本排的表單。
// 草稿可以填，缺漏用和送簽前檢核同一個函式列出；送簽之後內容固定，畫面沒有任何輸入與儲存（data-model 2.2）。
// 條文與欄位都來自 lib/master-lease-annex，這裡只排版。附件二由契約帶出，不在這裡填。
// 沒有「示範資料」標示與示範帳號切換，連結不帶 ?account=（#981）。
// 儲存：預設經 PUT /api/contracts/[id] 寫回合約欄位（#986）。
// 簽章欄的日期句來自 lib，依合約的簽署方式。範本 v4：電子簽署以完成日為準，紙本簽署印空白日期；v5 起和契約書同一個簽約日（#1315）。

export interface ContractAnnexNextProps {
  view: ContractAnnexView;
  /** 儲存草稿。沒給時用 PUT /api/contracts/[id] 寫回合約欄位。 */
  onSave?: (annex: ContractAnnexView['conditionAnnex'] | ContractAnnexView['repairAnnex']) => void | Promise<void>;
}

const ROW = 'flex min-h-9 items-start gap-2 border-b px-1 py-2 text-sm';

/** 資料庫的合約：寫回合約欄位。API 只收草稿，送簽之後回錯誤。 */
export async function saveToContract(id: string, kind: ContractAnnexView['kind'], annex: ContractAnnexView['conditionAnnex'] | ContractAnnexView['repairAnnex']): Promise<void> {
  const response = await fetch(`/api/contracts/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fields: { [kind === 'condition' ? 'conditionAnnex' : 'repairAnnex']: annex } }),
  });
  if (!response.ok) throw new Error(`儲存失敗（${response.status}）`);
}

/** 簽署欄的日期句，和 PDF 印的同一句。簽署方式還沒選時句子還沒定（#1137）。範本 v5 起和契約書同一個簽約日（#1315）。 */
function signingDateText(isCondition: boolean, view: Pick<ContractAnnexView, 'signingMethod' | 'contractDatePrint'>): string {
  const method = view.signingMethod;
  if (method === null) return UNDECIDED_SIGNING_DATE_NOTE;
  if (view.contractDatePrint) return isCondition ? conditionAnnexSigningLine(view.contractDatePrint) : confirmationLetterSigningDateLine(view.contractDatePrint);
  return isCondition ? conditionAnnexSigningDateLine(method) : repairAnnexSigningDateLine(method);
}

export default function ContractAnnexNext({ view, onSave: onSaveProp }: ContractAnnexNextProps) {
  const onSave = onSaveProp ?? ((annex: ContractAnnexView['conditionAnnex'] | ContractAnnexView['repairAnnex']) => saveToContract(view.id, view.kind, annex));
  const [condition, setCondition] = useState(view.conditionAnnex);
  const [repair, setRepair] = useState(view.repairAnnex);
  const [saved, setSaved] = useState({ condition: view.conditionAnnex, repair: view.repairAnnex });
  const base = `/contracts/${encodeURIComponent(view.id)}`;
  const isCondition = view.kind === 'condition';
  const current = isCondition ? condition : repair;
  const dirty = view.editable && JSON.stringify(current) !== JSON.stringify(isCondition ? saved.condition : saved.repair);
  const issues = isCondition ? conditionAnnexIssues(condition) : repairAnnexIssues(repair);
  const doc = renderRepairAnnex(repair, { lessorName: view.lessorName, operatorName: view.operatorName, contractDate: view.contractDate, contractDatePrint: view.contractDatePrint });

  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedOnce, setSavedOnce] = useState(false);
  const save = async () => {
    const snapshot = current;
    setSaveError(null);
    try {
      await onSave(snapshot);
    } catch {
      setSaveError('儲存失敗，內容還沒有存下來。請再按一次儲存。');
      return;
    }
    setSavedOnce(true);
    setSaved((s) => (isCondition ? { ...s, condition: condition } : { ...s, repair: repair }));
  };
  // 有沒存的變更時離開頁面，瀏覽器會先問一次
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const others = [
    { href: `${base}/attachments/condition`, label: '附件一　租賃標的現況確認書', kind: 'condition' },
    { href: `${base}/attachments/repair`, label: '附件三　出租人負擔修繕費用之項目及範圍確認書', kind: 'repair' },
  ] as const;

  return (
    <WorkspaceFrame
      wide={!isCondition}
      title={`${view.number}　${view.title}`}
      trail={[
        { label: NAV_LABEL.cases, href: '/cases' },
        { label: view.caseTitle, href: `/cases/${encodeURIComponent(view.caseId)}` },
        { label: view.documentName, href: base },
      ]}
      tag={<Badge variant="outline">{view.statusLabel}</Badge>}
      context={<>{view.documentName}，主辦：{view.host}</>}
      status={view.editable ? (dirty ? '有尚未儲存的變更' : !savedOnce ? '還沒有變更' : '已儲存') : undefined}
      error={saveError}
      actions={
        <>
          {view.editable && (
            <Button type="button" disabled={!dirty} onClick={() => void save()}>
              儲存
            </Button>
          )}
        </>
      }
      aside={{ facts: view.facts }}
    >
      <LegalReviewNotice notice={view.legalNotice} />
      {view.lockedReason ? (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{view.lockedReason}</span>
        </p>
      ) : (
        <section aria-label="還差的項目">
          <p role="status" className="flex min-h-9 items-center text-sm font-medium">
            {issues.length === 0 ? '都已填完，可以隨契約書送簽。' : `還差 ${issues.length} 項才能隨契約書送簽`}
          </p>
          {issues.length > 0 && (
            <ul className="border-t">
              {issues.map((issue) => (
                <li key={issue} className={ROW}>
                  {issue}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section aria-label={`${view.number}的內容`}>
        {isCondition ? (
          <ConditionAnnexForm annex={condition} editable={view.editable} onChange={setCondition} />
        ) : (
          <RepairAnnexForm annex={repair} doc={doc} editable={view.editable} onChange={setRepair} />
        )}
        <div className="mt-4 text-sm text-muted-foreground">
          <p>簽章：{view.signers.join('、')}。</p>
          <p>{signingDateText(isCondition, view)}</p>
        </div>
      </section>

      <section aria-label="同一份契約的文件">
        <h2 className="flex min-h-9 items-center text-sm font-medium">同一份契約的文件</h2>
        <ul className="border-t">
          <li className={ROW}>
            <Link className="underline underline-offset-2" href={`${base}`}>
              {view.documentName}
            </Link>
          </li>
          {others.map((o) => (
            <li key={o.kind} className={ROW}>
              {o.kind === view.kind ? (
                <span aria-current="page">{o.label}（目前這份）</span>
              ) : (
                <Link className="underline underline-offset-2" href={o.href}>
                  {o.label}
                </Link>
              )}
            </li>
          ))}
        </ul>
      </section>
    </WorkspaceFrame>
  );
}
