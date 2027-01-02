'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/ui/table';
import { formatTaipei } from '@/lib/case-display';
import { money } from '@/lib/case-detail/ledger';
import { createLatestGate } from '@/lib/case-detail/repairs-load';
import { DEPOSIT_LEDGER_STATUS_LABELS, RECEIPT_PURPOSE_LABELS, receiptSourceLabel } from '@/lib/labels/case-ledger-labels';
import { statusPresentation } from '@/lib/status-presentation';
import { loadLedger, type AccountOption, type LedgerSetup } from './ledger-api';
import ReceiptDialog from './ReceiptDialog';
import { RenewalCaseLink } from './RenewalCaseLink';

// 新版案件詳情「帳務」頁籤（#1042，規格 #1028 的 R7）。業者看自動建立的應收期別、登錄收租、看出未收。
// 應收期別在合約全員完成時自動建立，業者不另外設定租金與繳款日（ADR-0050 決議 4）。
// 登錄收租的控制項只看伺服器回的 canRecordPayment；沒有入帳權限時整區唯讀，不顯示操作。
// 不能登錄只是因為案件已結束時，照伺服器回的 caseEnded 說明這筆錢要記到哪裡（#1781）。
// 提前終止後取消期別的呼叫屬於結算與終止的畫面（#1038、#1043），這裡不做。
// 介面不顯示借貸，不出現「信託」字樣。平台只記錄，不經手款項。

export type { LedgerSetup };

export type LedgerLoad =
  | { status: 'loading' }
  | { status: 'unavailable'; message?: string }
  | { status: 'ready'; setup: LedgerSetup; accounts?: readonly AccountOption[]; /** 重新載入失敗的原因。有值時畫面仍顯示上一次的資料。 */ reloadError?: string };

export interface CaseLedgerProps {
  caseId: string;
}

export interface LedgerBodyProps extends CaseLedgerProps {
  load: LedgerLoad;
  onReload: () => Promise<void>;
  /** 登錄成功後顯示的訊息。 */
  notice?: string | null;
  onRecorded?: (message: string) => Promise<void>;
}

function SectionHead({ title }: { title: string }) {
  return <h2 className="flex min-h-9 items-center text-sm font-medium">{title}</h2>;
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}

export function LedgerBody({ caseId, load, onReload, notice, onRecorded }: LedgerBodyProps) {
  if (load.status === 'loading') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        正在讀取帳務
      </p>
    );
  }
  if (load.status === 'unavailable') {
    return (
      <section aria-label="帳務">
        <SectionHead title="帳務" />
        <div className="border-t py-3 text-sm">
          <p className="font-medium">目前無法操作</p>
          <p className="mt-1 break-words text-muted-foreground">你沒有這個案件帳務的權限，或帳務暫時讀不到。</p>
          {load.message && <p className="mt-1 break-words text-muted-foreground">{load.message}</p>}
          <div className="mt-2">
            <Button type="button" size="sm" variant="outline" onClick={() => void onReload()}>
              重新讀取
            </Button>
          </div>
        </div>
      </section>
    );
  }
  const { setup } = load;
  const open = setup.depositLedger !== null;
  const payable = setup.periods.filter((p) => p.status !== 'cancelled');
  const outstanding = payable.reduce((sum, p) => sum + p.outstanding, 0);
  const overdueCount = payable.filter((p) => p.overdue).length;
  return (
    <div className="flex flex-col gap-8">
      <section aria-label="應收期別" className="flex flex-col">
        <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
          <SectionHead title="應收期別" />
          {setup.canRecordPayment && open && <ReceiptDialog caseId={caseId} setup={setup} accounts={load.accounts ?? []} onDone={onRecorded ?? (async () => onReload())} />}
        </div>
        {notice && (
          <p role="status" className="pb-2 text-sm">
            {notice}
          </p>
        )}
        {load.reloadError && (
          <Alert variant="destructive" role="alert" className="my-2">
            <AlertDescription className="flex flex-wrap items-center gap-2 break-words">
              <span>重新讀取失敗，畫面是上一次的資料。{load.reloadError}</span>
              <Button type="button" size="sm" variant="outline" onClick={() => void onReload()}>
                重新讀取
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {setup.caseEnded ? (
          <p className="pb-2 text-sm break-words text-muted-foreground">
            {setup.caseEnded.message} {setup.caseEnded.renewalCaseId && <RenewalCaseLink caseId={setup.caseEnded.renewalCaseId} />}
          </p>
        ) : (
          !setup.canRecordPayment && <p className="pb-2 text-sm text-muted-foreground">你沒有登錄收租的權限，這裡只能查看。</p>
        )}
        {!open ? (
          <div className="flex flex-col gap-1 border-t py-3 text-sm">
            <p className="font-medium">還沒有應收期別</p>
            <p className="text-muted-foreground">合約全員簽署完成後，系統自動建立押金台帳與應收期別。</p>
          </div>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-3 border-t py-3 text-sm sm:grid-cols-4">
              <Stat label="未收合計">{outstanding > 0 ? <span className={overdueCount > 0 ? 'text-destructive' : undefined}>{money(outstanding)}</span> : '目前沒有未收'}</Stat>
              {overdueCount > 0 && <Stat label="逾期期別">{overdueCount} 期</Stat>}
              {setup.prepaidBalance > 0 && <Stat label="預收租金">{money(setup.prepaidBalance)}</Stat>}
            </dl>
            {setup.periods.length === 0 ? (
              <p className="border-t py-3 text-sm text-muted-foreground">合約欄位不足（缺少月租、付款日或有效的租期），系統沒有產生應收期別。</p>
            ) : (
              <Table aria-label="應收期別">
                <TableHeader>
                  <TableRow>
                    <TableHead>期別</TableHead>
                    <TableHead>涵蓋日期</TableHead>
                    <TableHead>到期日</TableHead>
                    <TableHead className="text-right">應收金額</TableHead>
                    <TableHead className="text-right">已入帳</TableHead>
                    <TableHead className="text-right">差額</TableHead>
                    <TableHead>狀態</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {setup.periods.map((p) => {
                    const { label, tone } = statusPresentation('receivablePeriod', p.overdue ? 'overdue' : p.status, {});
                    return (
                      <TableRow key={p.id}>
                        <TableCell>{p.periodKey}</TableCell>
                        <TableCell>
                          {p.periodStart} 至 {p.periodEnd}
                        </TableCell>
                        <TableCell>{p.dueDate}</TableCell>
                        <TableCell className="text-right">{money(p.amount)}</TableCell>
                        <TableCell className="text-right">{money(p.allocated)}</TableCell>
                        <TableCell className="text-right">{p.outstanding > 0 ? money(p.outstanding) : '—'}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            <Badge variant={tone === 'error' ? 'destructive' : tone === 'success' ? 'secondary' : 'outline'}>{label}</Badge>
                            {p.overdue && p.status === 'partial' && <Badge variant="outline">部分入帳</Badge>}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </>
        )}
      </section>

      {open && setup.depositLedger && (
        <section aria-label="押金" className="flex flex-col">
          <SectionHead title="押金" />
          <dl className="grid grid-cols-2 gap-3 border-t py-3 text-sm sm:grid-cols-4">
            <Stat label="約定金額">{money(setup.depositLedger.expectedAmount)}</Stat>
            <Stat label="累計已收">{money(setup.depositCollected)}</Stat>
            <Stat label="尚未收足">{setup.depositCollected >= setup.depositLedger.expectedAmount ? '已收足' : money(setup.depositLedger.expectedAmount - setup.depositCollected)}</Stat>
            <Stat label="狀態">{DEPOSIT_LEDGER_STATUS_LABELS[setup.depositLedger.status]}</Stat>
          </dl>
        </section>
      )}

      <section aria-label="入帳紀錄" className="flex flex-col">
        <SectionHead title="入帳紀錄" />
        {setup.receipts.length === 0 ? (
          <div className="border-t py-3 text-sm">
            <p className="font-medium">還沒有入帳紀錄</p>
            <p className="text-muted-foreground">{setup.canRecordPayment ? '登錄收租後，會列在這裡。' : '有人登錄收租後，會列在這裡。'}</p>
          </div>
        ) : (
          <Table aria-label="入帳紀錄">
            <TableHeader>
              <TableRow>
                <TableHead>入帳日</TableHead>
                <TableHead>用途</TableHead>
                <TableHead className="text-right">金額</TableHead>
                <TableHead>收款帳戶</TableHead>
                <TableHead>來源</TableHead>
                <TableHead>登錄者</TableHead>
                <TableHead>登錄時間</TableHead>
                <TableHead>備註</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {setup.receipts.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{r.valueDate}</TableCell>
                  <TableCell>{RECEIPT_PURPOSE_LABELS[r.purpose]}</TableCell>
                  <TableCell className="text-right">{money(r.amount)}</TableCell>
                  <TableCell>{r.accountName}</TableCell>
                  <TableCell>{receiptSourceLabel(r.source, r.isCash)}</TableCell>
                  <TableCell>{r.recordedByName ?? '—'}</TableCell>
                  <TableCell>{formatTaipei(r.recordedAt)}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {r.reversed && <Badge variant="outline">已沖銷</Badge>}
                      {r.holderAcknowledged && <Badge variant="outline">已確認持有人規則</Badge>}
                      {r.evidenceReuseOf && <Badge variant="destructive">證明檔重複使用</Badge>}
                      {r.hasEvidence && !r.evidenceReuseOf && <Badge variant="outline">已附證明檔</Badge>}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}

export default function CaseLedger({ caseId }: CaseLedgerProps) {
  const [load, setLoad] = useState<LedgerLoad>({ status: 'loading' });
  const [notice, setNotice] = useState<string | null>(null);
  // 只認最後送出的那一次載入，舊回應晚到時必須丟棄
  const [gate] = useState(createLatestGate);
  const reload = useCallback(async () => {
    const token = gate.next();
    setNotice(null);
    const result = await loadLedger(caseId);
    if (!gate.isLatest(token)) return;
    setLoad((prev) => {
      if (result.ok) return { status: 'ready', ...result.data };
      if (prev.status === 'ready') return { ...prev, reloadError: result.message };
      return { status: 'unavailable', message: result.message };
    });
  }, [caseId, gate]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
    return () => gate.close();
  }, [reload, gate]);
  const onRecorded = useCallback(
    async (message: string) => {
      await reload();
      setNotice(message);
    },
    [reload],
  );
  return <LedgerBody caseId={caseId} load={load} onReload={reload} notice={notice} onRecorded={onRecorded} />;
}
