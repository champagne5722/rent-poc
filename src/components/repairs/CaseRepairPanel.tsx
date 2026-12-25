'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Drawer, Flex } from 'antd';
import EmptyState from '@/components/page/EmptyState';
import type { CaseMemberRecord } from '@/lib/case-store/types';
import { REPAIR_TEXT } from '@/lib/labels/repair-labels';
import type { RepairView } from '@/lib/repairs/types';
import RepairCreateForm from './RepairCreateForm';
import RepairDetail from './RepairDetail';
import RepairForwardForm from './RepairForwardForm';
import RepairList from './RepairList';
import { listRepairs, type RepairListData } from '@/lib/repairs/repair-api';
import styles from './repairs.module.css';

// 案件詳情的「修繕紀錄」區段（MIL-133 畫面段）。自己讀 /api/cases/[id]/repairs，不經 case-detail-load。
// 寫入的控制項只看伺服器回的 meta（canManage、canForward），畫面不自己判斷角色與委託範圍。
// 讀不到時（權限、轉租案件的屋主、系統還不支援）一律顯示「目前無法操作」，因為伺服器對這些情況回同一個 404。
// 平台只記錄：不判斷期限是否相當，不推論誰該付費。

export interface CaseRepairPanelProps {
  caseId: string;
  caseState: string;
  /** 案件成員的唯讀版本（屋主從資產總覽進入）。為真時沒有任何寫入的控制項。 */
  readOnly: boolean;
  members: readonly Pick<CaseMemberRecord, 'partyId' | 'displayName' | 'relation' | 'validUntil'>[];
}

export type RepairPanelLoad = { status: 'loading' } | { status: 'unavailable' } | ({ status: 'ready' } & RepairListData);

/** 案件在這些狀態時才能寫入修繕（與伺服器的動作表一致）。只用在說明文字，控制項由 meta 決定。 */
const OPERATING_STATES: readonly string[] = ['active', 'move_out', 'settling'];

export default function CaseRepairPanel(props: CaseRepairPanelProps) {
  const { caseId } = props;
  const [load, setLoad] = useState<RepairPanelLoad>({ status: 'loading' });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [forwardOpen, setForwardOpen] = useState(false);

  const reload = useCallback(async () => {
    const result = await listRepairs(caseId);
    setLoad(result.ok ? { status: 'ready', ...result.data } : { status: 'unavailable' });
  }, [caseId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
  }, [reload]);

  return (
    <RepairPanelBody
      {...props}
      load={load}
      selectedId={selectedId}
      createOpen={createOpen}
      forwardOpen={forwardOpen}
      onSelect={setSelectedId}
      onCreateOpen={setCreateOpen}
      onForwardOpen={setForwardOpen}
      onReload={reload}
    />
  );
}

export interface RepairPanelBodyProps extends CaseRepairPanelProps {
  load: RepairPanelLoad;
  selectedId: string | null;
  createOpen: boolean;
  forwardOpen: boolean;
  onSelect: (id: string | null) => void;
  onCreateOpen: (open: boolean) => void;
  onForwardOpen: (open: boolean) => void;
  onReload: () => Promise<void>;
}

/** 區段的畫面。不碰網路，讀到什麼就畫什麼，方便測試。抽屜只在瀏覽器裡渲染。 */
export function RepairPanelBody({ caseId, caseState, readOnly, members, load, selectedId, createOpen, forwardOpen, onSelect, onCreateOpen, onForwardOpen, onReload }: RepairPanelBodyProps) {
  if (load.status === 'loading') return <progress aria-label={REPAIR_TEXT.loading} />;
  if (load.status === 'unavailable') return <Alert type="info" showIcon title={REPAIR_TEXT.unavailable} description={REPAIR_TEXT.unavailableDetail} />;

  const { views, annexRows, meta } = load;
  const canCreate = !readOnly && meta.canManage;
  // 代管業者的委託範圍不含修繕：不顯示「登錄修繕」，只能記錄已轉知屋主。範圍含修繕時 canManage 為真，與自管相同
  const canForward = !readOnly && !meta.canManage && meta.canForward;
  const selected = selectedId ? views.find((v) => v.record.id === selectedId) : undefined;
  const operating = OPERATING_STATES.includes(caseState);

  const note = canCreate
    ? REPAIR_TEXT.recordOnlyNote
    : canForward
      ? REPAIR_TEXT.forwardHint
      : meta.canOwnerHandle
        ? REPAIR_TEXT.ownerHandleNotice
        : !readOnly && !operating
          ? REPAIR_TEXT.closedNotice
          : REPAIR_TEXT.readOnlyNotice;

  const emptyNode = (
    <EmptyState
      description={
        <Flex vertical gap="var(--space-xxs)" align="center">
          <strong>{REPAIR_TEXT.emptyTitle}</strong>
          <span>{canCreate || canForward ? REPAIR_TEXT.emptyDetail : REPAIR_TEXT.readOnlyEmpty}</span>
        </Flex>
      }
    />
  );

  const onDone = async () => {
    onCreateOpen(false);
    onForwardOpen(false);
    await onReload();
  };

  return (
    <Flex vertical gap="middle" className={styles.panel}>
      <div className={styles.toolbar}>
        <p className={`${styles.toolbarNote} type-caption`}>{note}</p>
        <div className={styles.toolbarActions}>
          {canCreate && (
            <Button onClick={() => onCreateOpen(true)}>
              {REPAIR_TEXT.createButton}
            </Button>
          )}
          {canForward && (
            <Button onClick={() => onForwardOpen(true)}>
              {REPAIR_TEXT.forwardButton}
            </Button>
          )}
        </div>
      </div>

      <RepairList views={views} emptyNode={emptyNode} onView={(v: RepairView) => onSelect(v.record.id)} />

      <Drawer open={selected !== undefined} title={REPAIR_TEXT.detailTitle} size="large" destroyOnHidden onClose={() => onSelect(null)}>
        {selected && <RepairDetail caseId={caseId} view={selected} meta={meta} readOnly={readOnly} onChanged={onReload} />}
      </Drawer>
      {canCreate && (
        <Drawer open={createOpen} title={REPAIR_TEXT.createTitle} size="large" destroyOnHidden onClose={() => onCreateOpen(false)}>
          <RepairCreateForm caseId={caseId} annexRows={annexRows} members={members} onDone={onDone} onCancel={() => onCreateOpen(false)} />
        </Drawer>
      )}
      {canForward && (
        <Drawer open={forwardOpen} title={REPAIR_TEXT.forwardTitle} size="large" destroyOnHidden onClose={() => onForwardOpen(false)}>
          <RepairForwardForm caseId={caseId} members={members} relatable={views.filter((v) => v.record.kind === 'repair')} onDone={onDone} onCancel={() => onForwardOpen(false)} />
        </Drawer>
      )}
    </Flex>
  );
}
