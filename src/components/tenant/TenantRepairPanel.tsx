'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Flex } from 'antd';
import EmptyState from '@/components/page/EmptyState';
import { TENANT_REPAIR_OPEN_STATES, TENANT_REPAIR_TEXT } from '@/lib/labels/tenant-repair-labels';
import type { TenantAnnexRow, TenantRepairView } from '@/lib/tenant';
import TenantRepairList from './TenantRepairList';
import TenantRepairReportForm from './TenantRepairReportForm';
import { listTenantRepairs } from './tenant-repair-api';
import styles from './tenant-repairs.module.css';

// 承租人案件頁的「修繕」分頁（MIL-140 唯讀、MIL-141 報修）。自己讀 /api/tenant/cases/[id]/repairs。
// 寫入的入口只在案件營運中（active、move_out、settling）且沒有結案時顯示。結案後入口隱藏並標示唯讀，紀錄仍然能讀。
// 讀不到時（權限、案件不存在）一律寫固定文字，因為伺服器對這些情況回同一個 404。
// 平台只記錄：不判斷期限是否相當，不推論誰該付費。

export interface TenantRepairPanelProps {
  caseId: string;
  caseState: string;
  /** 案件已結案（TERMINAL_CASE_STATES）。為真時沒有任何寫入的控制項。 */
  readOnly: boolean;
}

export type TenantRepairLoad = { status: 'loading' } | { status: 'unavailable' } | { status: 'ready'; views: TenantRepairView[]; annexRows?: TenantAnnexRow[] };

/** 能不能報修：案件在營運狀態，而且沒有唯讀。與伺服器的動作表一致，伺服器仍然是最後一道檢查。 */
export const canTenantReport = (caseState: string, readOnly: boolean): boolean => !readOnly && TENANT_REPAIR_OPEN_STATES.includes(caseState);

export default function TenantRepairPanel(props: TenantRepairPanelProps) {
  const { caseId } = props;
  const [load, setLoad] = useState<TenantRepairLoad>({ status: 'loading' });
  const [formOpen, setFormOpen] = useState(false);

  const reload = useCallback(async () => {
    const result = await listTenantRepairs(caseId);
    setLoad(result.ok ? { status: 'ready', views: result.data, annexRows: result.annexRows } : { status: 'unavailable' });
  }, [caseId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
  }, [reload]);

  return <TenantRepairPanelBody {...props} load={load} formOpen={formOpen} onFormOpen={setFormOpen} onReload={reload} />;
}

export interface TenantRepairPanelBodyProps extends TenantRepairPanelProps {
  load: TenantRepairLoad;
  formOpen: boolean;
  onFormOpen: (open: boolean) => void;
  onReload: () => Promise<void>;
}

/** 分頁的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function TenantRepairPanelBody({ caseId, caseState, readOnly, load, formOpen, onFormOpen, onReload }: TenantRepairPanelBodyProps) {
  if (load.status === 'loading') return <progress aria-label={TENANT_REPAIR_TEXT.loading} />;
  if (load.status === 'unavailable') return <Alert type="info" showIcon title={TENANT_REPAIR_TEXT.loadFailed} />;

  const canReport = canTenantReport(caseState, readOnly);
  const note = readOnly ? TENANT_REPAIR_TEXT.readOnlyNotice : canReport ? TENANT_REPAIR_TEXT.reportHint : TENANT_REPAIR_TEXT.notOpenNotice;

  const emptyNode = (
    <EmptyState
      description={
        <Flex vertical gap="var(--space-xxs)" align="center">
          <strong>{TENANT_REPAIR_TEXT.emptyTitle}</strong>
          <span>{canReport ? TENANT_REPAIR_TEXT.emptyDetail : TENANT_REPAIR_TEXT.readOnlyEmpty}</span>
        </Flex>
      }
    />
  );

  const onDone = async () => {
    onFormOpen(false);
    await onReload();
  };

  return (
    <div className={styles.panel}>
      <div className={styles.toolbar}>
        <p className={`${styles.toolbarNote} type-caption`}>{note}</p>
        {canReport && !formOpen && (
          <Button type="primary" onClick={() => onFormOpen(true)}>
            {TENANT_REPAIR_TEXT.reportButton}
          </Button>
        )}
      </div>

      {canReport && formOpen && (
        <section className={styles.reportSection} aria-label={TENANT_REPAIR_TEXT.reportTitle}>
          <h3 className={`${styles.sectionTitle} type-section-title`}>{TENANT_REPAIR_TEXT.reportTitle}</h3>
          <TenantRepairReportForm caseId={caseId} annexRows={load.annexRows ?? []} onDone={onDone} onCancel={() => onFormOpen(false)} />
        </section>
      )}

      <TenantRepairList caseId={caseId} views={load.views} emptyNode={emptyNode} />
    </div>
  );
}
