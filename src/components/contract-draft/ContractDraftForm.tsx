'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import { missingFieldsForSendOf } from '@/lib/contract-types';
import { annexKindOfBlocker, blockerAnchor, buildDraftSpec, REVIEW_ANCHOR, type FieldSpec } from '@/lib/contract-draft/spec';
import { draftPayload, initialDraftFields, setAt } from '@/lib/contract-draft/values';
import { mandateScopesForItems, usesManagementNotice } from '@/lib/management-notice';
import { normalizeScopes, type MandateItem } from '@/lib/mandate-schedule';
import { NAV_LABEL } from '@/lib/nav/labels';
import type { Contract, ManagementContractFields } from '@/lib/types';
import DraftFormView from './DraftFields';
import { createDraftSaver, type SaveState } from './draft-saver';
import { fetchReviewDelivered, recordReviewDelivery, saveDraftFields, saveMandateScopes } from './draft-api';

// 新版草稿續編（#949，取代舊分步精靈的「填寫欄位」）。五種業務各自的欄位由 lib/contract-draft/spec 決定，這裡管狀態與存檔。
// - 自動存檔：改欄位後停 0.8 秒存，離開欄位立刻存，按「回到文件頁」先存完才離開；重新整理不遺失。存檔狀態寫在動作旁（role=status）。
// - 停在上次的位置：記住最後聚焦的欄位（瀏覽器本機），重開時捲到那裡；缺項連結帶 #錨點時以錨點為準。
// - 草稿以外的狀態唯讀：欄位全部停用、不存檔，合約送簽之後不得改寫（data-model 2.2、ADR-0006）。API 也會擋（409）。
// - 當事人與標的由建立時帶入，不能改（#948）；平台帶入與委託人自己填的欄位列在唯讀區。
// - 審閱期的交付日走自己的 API（記錄時檢查日期）；內容改動時資料庫會清掉交付日，所以每次存檔後讀回。
// 簽署區與預覽是 #950，確認送簽是 #951；這裡只管欄位。

const SAVE_DELAY_MS = 800;
const POSITION_KEY = (id: string) => `contract-draft-position:${id}`;

export interface ContractDraftFormProps {
  contract: Contract;
  documentName: string;
  statusLabel: string;
  mandateItems: MandateItem[] | null;
  caseId: string;
  caseTitle: string;
  caseName: string;
}

/** 委託管理：每個租賃單位的委託範圍由選配項目推導（送簽前檢核要求兩者一致）。 */
function itemsWithScopes(contract: Contract, fields: Record<string, unknown>, items: MandateItem[] | null): MandateItem[] | null {
  if (!items || contract.contract_type !== 'management') return items;
  const f = fields as unknown as ManagementContractFields;
  if (!usesManagementNotice(f)) return items;
  const scopes = normalizeScopes(mandateScopesForItems(f));
  return items.map((item) => ({ ...item, scopes: [...scopes] }));
}

/** 一次存檔做的事：欄位、委託範圍（委託管理，範圍有變才送），再讀回交付日。同步過的範圍記在這個函式的閉包裡。 */
function saveOf(contract: Contract, mandateItems: MandateItem[] | null, onReviewDate: (date: string | null) => void) {
  let syncedScopes = JSON.stringify(mandateItems?.map((i) => i.scopes) ?? null);
  return async (snapshot: Record<string, unknown>): Promise<{ ok: true } | { ok: false; message: string }> => {
    const snapshotContract = {
      ...contract,
      fields: snapshot as never,
    } as Contract;
    const snapshotItems = itemsWithScopes(contract, snapshot, mandateItems);
    const result = await saveDraftFields(contract.id, draftPayload(buildDraftSpec(snapshotContract, snapshotItems), snapshot));
    if (!result.ok) return result;
    if (snapshotItems && contract.contract_type === 'management') {
      const scopes = JSON.stringify(snapshotItems.map((i) => i.scopes));
      if (scopes !== syncedScopes) {
        const synced = await saveMandateScopes(
          contract.id,
          snapshotItems.map((i) => ({
            propertyId: i.propertyId,
            scopes: i.scopes,
          })),
        );
        if (!synced.ok) return synced;
        syncedScopes = scopes;
      }
    }
    const delivered = await fetchReviewDelivered(contract.id);
    if (delivered !== undefined) onReviewDate(delivered);
    return { ok: true };
  };
}

export default function ContractDraftForm({ contract, documentName, statusLabel, mandateItems, caseId, caseTitle, caseName }: ContractDraftFormProps) {
  const router = useRouter();
  const readOnly = contract.status !== 'draft';
  const [fields, setFields] = useState<Record<string, unknown>>(() => (readOnly ? (contract.fields as unknown as Record<string, unknown>) : initialDraftFields(contract)));
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [reviewDate, setReviewDate] = useState<string | null>(contract.review_delivered_on ?? null);
  const [reviewMessage, setReviewMessage] = useState<string | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const current = useMemo(
    () =>
      ({
        ...contract,
        fields: fields as never,
        review_delivered_on: reviewDate,
      }) as Contract,
    [contract, fields, reviewDate],
  );
  const items = useMemo(() => itemsWithScopes(contract, fields, mandateItems), [contract, fields, mandateItems]);
  const spec = useMemo(() => buildDraftSpec(current, items), [current, items]);

  // 還缺的項目：和送簽 API 同一組檢查函式。有欄位的缺項標在欄位旁，其餘（包租附件）列在清單裡連到附件頁
  const missing = useMemo(() => {
    if (readOnly)
      return {
        ids: new Set<string>(),
        list: [] as { text: string; href: string | null }[],
      };
    let labels: string[] = [];
    try {
      labels = missingFieldsForSendOf(current, items ? { mandateItems: items } : undefined);
    } catch {
      labels = [];
    }
    const ids = new Set<string>();
    const list = labels.map((label) => {
      const text = `${label}還沒填`;
      const annex = contract.contract_type === 'master_lease' ? annexKindOfBlocker(label) : null;
      if (annex)
        return {
          text,
          href: `/contracts/${encodeURIComponent(contract.id)}/attachments/${annex}`,
        };
      let anchor: string | null = null;
      try {
        anchor = blockerAnchor(current, items, text);
      } catch {
        // 欄位形狀壞掉時算不出錨點，缺項照列，只是沒有連結
      }
      if (anchor) ids.add(anchor);
      return { text, href: anchor ? `#${anchor}` : null };
    });
    if (!reviewDate) {
      ids.add(REVIEW_ANCHOR);
      list.push({
        text: '還沒記錄交付契約全文的日期',
        href: `#${REVIEW_ANCHOR}`,
      });
    }
    return { ids, list };
  }, [readOnly, current, items, reviewDate, contract.contract_type, contract.id]);

  // 存檔的排程在 draft-saver（可單獨測試），存什麼在 saveOf。合約與委託標的在這個頁面的生命週期內不變（整頁載入），所以只建一次
  const [saver] = useState(() =>
    createDraftSaver<Record<string, unknown>>({
      delayMs: SAVE_DELAY_MS,
      onState: setSave,
      save: saveOf(contract, mandateItems, setReviewDate),
    }),
  );

  const onChange = useCallback(
    (field: FieldSpec, value: unknown) => {
      const next = setAt(fields, field.path, value);
      setFields(next);
      saver.changed(next);
    },
    [fields, saver],
  );

  const onTouch = useCallback(
    (id: string) => {
      setTouched((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
      if (saver.isDirty()) void saver.flush();
    },
    [saver],
  );

  const onReviewDate = useCallback(
    async (date: string) => {
      setReviewBusy(true);
      setReviewMessage(null);
      // 先把還沒存的內容存完：存檔會清掉交付日，順序反了就白記錄
      await saver.flush();
      const result = await recordReviewDelivery(contract.id, date);
      setReviewBusy(false);
      if (!result.ok) {
        setReviewMessage(result.message);
        return;
      }
      setReviewDate(result.deliveredOn);
      setReviewMessage(result.signableOn ? `已記錄。${result.signableOn} 起可以送簽。` : '已記錄。');
    },
    [contract.id, saver],
  );

  // 必附現況確認附件還沒有內容時，畫面帶入預設清單；存下來，送簽前的檢查與畫面才看到同一份資料
  useEffect(() => {
    if (!readOnly && !(contract.fields as { statusAnnex?: unknown }).statusAnnex && (fields as { statusAnnex?: unknown }).statusAnnex) saver.changed(fields);
    // 只在載入時判斷一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 離開頁面前存完；頁籤切走時也存
  useEffect(() => {
    if (readOnly) return;
    const onHide = () => {
      if (document.visibilityState === 'hidden') void saver.flush();
    };
    const onUnload = (event: BeforeUnloadEvent) => {
      if (saver.isDirty() || saver.isBusy()) event.preventDefault();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('beforeunload', onUnload);
      void saver.flush();
    };
  }, [readOnly, saver]);

  // 回到上次的位置：網址有錨點（缺項連結）以錨點為準，沒有就用最後聚焦的欄位
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    let target: string | null = hash || null;
    if (!target) {
      try {
        target = window.localStorage.getItem(POSITION_KEY(contract.id));
      } catch {
        target = null;
      }
    }
    const el = target ? document.getElementById(target) : null;
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    if (hash) el.focus({ preventScroll: true });
  }, [contract.id]);

  const rememberPosition = (event: React.FocusEvent<HTMLElement>) => {
    const id = (event.target as HTMLElement).id;
    if (!id.startsWith('f-')) return;
    try {
      window.localStorage.setItem(POSITION_KEY(contract.id), id);
    } catch {
      // 本機儲存不可用時不記位置，不影響填寫
    }
  };

  const finish = async () => {
    setLeaving(true);
    await saver.flush();
    if (saver.isDirty()) {
      setLeaving(false);
      return;
    }
    router.push(`/contracts/${encodeURIComponent(contract.id)}`);
  };

  const saveText = readOnly
    ? null
    : save.kind === 'saving'
      ? '儲存中…'
      : save.kind === 'saved'
        ? '已儲存'
        : save.kind === 'error'
          ? `儲存失敗：${save.message}`
          : save.kind === 'dirty'
            ? '還沒儲存'
            : '變更會自動儲存';
  const docHref = `/contracts/${encodeURIComponent(contract.id)}`;

  return (
    <WorkspaceFrame
      title={documentName}
      trail={[
        { label: NAV_LABEL.cases, href: '/cases' },
        { label: caseTitle, href: `/cases/${encodeURIComponent(caseId)}` },
        { label: documentName, href: docHref },
      ]}
      tag={<Badge variant="outline">{statusLabel}</Badge>}
      context={<>{caseName}，繼續編輯草稿</>}
      status={saveText}
      error={
        save.kind === 'error' ? (
          <span role="alert">
            {save.message}
            。變更還在這個畫面上。離開欄位或再改一次，會重新儲存。
          </span>
        ) : undefined
      }
      aside={{
        facts: [
          { label: '狀態', value: statusLabel },
          { label: '合約', value: documentName },
        ],
      }}
    >
      {readOnly && (
        <p role="status" className="text-sm text-muted-foreground">
          這份合約已離開草稿，內容不能再修改。要改內容，請撤回後複製為新草稿。
        </p>
      )}
      {!readOnly && missing.list.length > 0 && (
        <section aria-label="送簽前還差" className="text-sm">
          <h2 className="min-h-9 font-medium leading-9">送簽前還差 {missing.list.length} 項</h2>
          <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
            {missing.list.map((m, i) => (
              <li key={`${i}-${m.text}`} className="break-words">
                {m.href ? (
                  m.href.startsWith('#') ? (
                    <a href={m.href} className="inline-flex min-h-6 items-center underline underline-offset-2">
                      {m.text}
                    </a>
                  ) : (
                    <Link href={m.href} className="inline-flex min-h-6 items-center underline underline-offset-2">
                      {m.text}
                    </Link>
                  )
                ) : (
                  m.text
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div onFocusCapture={rememberPosition}>
        <DraftFormView
          spec={spec}
          fields={fields}
          contractType={contract.contract_type}
          missingIds={missing.ids}
          touchedIds={touched}
          disabled={readOnly}
          onChange={onChange}
          onTouch={onTouch}
          reviewDate={reviewDate}
          reviewMessage={reviewMessage}
          reviewBusy={reviewBusy}
          onReviewDate={(d) => void onReviewDate(d)}
        />
      </div>
      <div className="flex items-center gap-3 border-t pt-4">
        {readOnly ? (
          <Button asChild variant="outline">
            <Link href={docHref}>回到文件頁</Link>
          </Button>
        ) : (
          <Button onClick={() => void finish()} disabled={leaving}>
            {leaving ? '儲存中…' : '儲存並回到文件頁'}
          </Button>
        )}
      </div>
    </WorkspaceFrame>
  );
}
