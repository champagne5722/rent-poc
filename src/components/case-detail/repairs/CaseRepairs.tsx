"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import { Badge } from "@/components/reui/ui/badge";
import { Alert, AlertDescription } from "@/components/reui/ui/alert";
import { Button } from "@/components/reui/ui/button";
import { listRepairs, repairPhotoUrl } from "@/components/repairs/repair-api";
import {
  completionItems,
  processItems,
  reporterText,
} from "@/components/repairs/RepairDetail";
import {
  canRecordForward,
  repairActions,
  repairEditAccess,
  repairExportMode,
} from "@/lib/case-detail/repairs";
import {
  applyLoadResult,
  createLatestGate,
  type RepairsLoad,
} from "@/lib/case-detail/repairs-load";
import type { CaseDetailMember } from "@/lib/case-detail/view";
import {
  REPAIR_CHANNEL_LABELS,
  REPAIR_FORWARDED_NOTE,
  REPAIR_TEXT,
  repairStateLabel,
} from "@/lib/labels/repair-labels";
import type { RepairView } from "@/lib/repairs/types";
import RepairCancelDialog from "./RepairCancelDialog";
import RepairCompleteDialog from "./RepairCompleteDialog";
import RepairCreateDialog from "./RepairCreateDialog";
import RepairExport from "./RepairExport";
import RepairForwardDialog from "./RepairForwardDialog";
import RepairNotes from "./RepairNotes";
import RepairPhotoUpload from "./RepairPhotoUpload";
import RepairProcessDialog from "./RepairProcessDialog";
import RepairStartDialog from "./RepairStartDialog";

// 新版案件詳情「點交與修繕」頁籤的修繕部分（#1041，規格 #1028 的 R3、R4、R6）。
// 看報修、代承租人建立、往前推進狀態或取消、完成時填費用與付款方、轉租匯出修繕紀錄。
// 控制項只看伺服器回的 meta 與紀錄狀態；委託範圍不含修繕時 canManage 為假，整區唯讀，業者只能記錄已轉知屋主（#1080、#1107）。
// #1107 補：編輯處理過程、上傳照片、新增內部備註、記錄已轉知屋主、下載失敗提示、重新載入失敗時保留上一次的資料。
// 屋主接手處理的畫面是 #1083，在屋主的案件頁，這裡不做。讀不到時寫「目前無法操作」，伺服器對權限與不存在回同一個 404。
// 平台只記錄：不判斷期限是否相當，不推論誰該付費。

export interface CaseRepairsProps {
  caseId: string;
  caseKind: string;
  members: readonly CaseDetailMember[];
}

export type { RepairsLoad };

export interface RepairsBodyProps extends CaseRepairsProps {
  load: RepairsLoad;
  onReload: () => Promise<void>;
}

function SectionHead({ title }: { title: string }) {
  return (
    <h2 className="flex min-h-9 items-center text-sm font-medium">{title}</h2>
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-2">
      <dt className="w-24 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function RepairItem({
  caseId,
  view,
  canManage,
  onReload,
}: {
  caseId: string;
  view: RepairView;
  canManage: boolean;
  onReload: () => Promise<void>;
}) {
  const { record } = view;
  const actions = repairActions(view, { canManage });
  const access = repairEditAccess(view, { canManage });
  const process = processItems(record);
  const completion =
    record.state === "completed" ? completionItems(record) : [];

  return (
    <li className="flex flex-col gap-3 border-b px-1 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge variant={record.state === "cancelled" ? "ghost" : "outline"}>
          {repairStateLabel(record.kind, record.state)}
        </Badge>
        <span className="text-muted-foreground">{record.reportedOn}</span>
        <span>{reporterText(record)}</span>
        <span className="text-muted-foreground">
          {REPAIR_CHANNEL_LABELS[record.reportChannel]}
        </span>
      </div>
      <p className="whitespace-pre-wrap break-words font-medium">
        {record.description}
      </p>
      <dl className="flex flex-col gap-1">
        {record.location.trim() !== "" && (
          <Row label={REPAIR_TEXT.columnLocation}>{record.location}</Row>
        )}
        {record.handlerName && <Row label="處理者">{record.handlerName}</Row>}
        {process.map((p) => (
          <Row key={p.key} label={p.label}>
            {p.children}
          </Row>
        ))}
        {completion.map((c) => (
          <Row key={c.key} label={c.label}>
            {c.children}
          </Row>
        ))}
        {record.state === "cancelled" && (
          <Row label="取消原因">
            {record.cancelReason.trim() === ""
              ? "沒有填原因"
              : record.cancelReason}
          </Row>
        )}
      </dl>
      {record.kind === "forwarded_to_owner" && (
        <p className="text-muted-foreground">{REPAIR_FORWARDED_NOTE}</p>
      )}
      {(view.photos.length > 0 || access.photos) &&
        record.kind === "repair" && (
          <section
            aria-label={REPAIR_TEXT.photosTitle}
            className="flex flex-col gap-2"
          >
            <h3 className="text-sm font-medium">{REPAIR_TEXT.photosTitle}</h3>
            {view.photos.length === 0 && (
              <p className="text-sm text-muted-foreground">
                {REPAIR_TEXT.photosEmpty}
              </p>
            )}
            {view.photos.length > 0 && (
              <ul
                aria-label={REPAIR_TEXT.photosTitle}
                className="grid grid-cols-3 gap-2 sm:grid-cols-4"
              >
                {view.photos.map((p, i) => (
                  <li key={p.id}>
                    <Image
                      className="h-auto w-full rounded-md border object-cover"
                      src={repairPhotoUrl(caseId, record.id, p.id)}
                      alt={
                        p.caption.trim() !== ""
                          ? p.caption
                          : REPAIR_TEXT.imageOf(i + 1)
                      }
                      width={192}
                      height={144}
                      unoptimized
                    />
                  </li>
                ))}
              </ul>
            )}
            {access.photos && (
              <RepairPhotoUpload
                caseId={caseId}
                repairId={record.id}
                count={view.photos.length}
                onUploaded={onReload}
              />
            )}
          </section>
        )}
      {view.internalNotes !== null && record.kind === "repair" && (
        <RepairNotes
          caseId={caseId}
          repairId={record.id}
          notes={view.internalNotes}
          onAdded={access.notes ? onReload : undefined}
        />
      )}
      {(actions.length > 0 || access.process) && (
        <div className="flex flex-wrap items-center gap-2">
          {access.process && (
            <RepairProcessDialog
              key={`${record.id}-${record.updatedAt ?? ""}`}
              caseId={caseId}
              record={record}
              onDone={onReload}
            />
          )}
          {actions.includes("start") && (
            <RepairStartDialog
              caseId={caseId}
              repairId={record.id}
              onDone={onReload}
            />
          )}
          {actions.includes("complete") && (
            <RepairCompleteDialog
              caseId={caseId}
              record={record}
              onDone={onReload}
            />
          )}
          {actions.includes("cancel") && (
            <RepairCancelDialog
              caseId={caseId}
              repairId={record.id}
              onDone={onReload}
            />
          )}
        </div>
      )}
    </li>
  );
}

/** 修繕區的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function RepairsBody({
  caseId,
  caseKind,
  members,
  load,
  onReload,
}: RepairsBodyProps) {
  if (load.status === "loading") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {REPAIR_TEXT.loading}
      </p>
    );
  }
  if (load.status === "unavailable") {
    return (
      <section aria-label={REPAIR_TEXT.listTitle}>
        <SectionHead title={REPAIR_TEXT.listTitle} />
        <div className="border-t py-3 text-sm">
          <p className="font-medium">{REPAIR_TEXT.unavailable}</p>
          <p className="mt-1 break-words text-muted-foreground">
            {REPAIR_TEXT.unavailableDetail}
          </p>
          {load.message && (
            <p className="mt-1 break-words text-muted-foreground">
              {load.message}
            </p>
          )}
          <div className="mt-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void onReload()}
            >
              {REPAIR_TEXT.reloadRetry}
            </Button>
          </div>
        </div>
      </section>
    );
  }
  const { views, annexRows, meta } = load;
  const exportMode = repairExportMode(caseKind, meta, views.length);
  const note = meta.canManage
    ? null
    : meta.canOwnerHandle
      ? REPAIR_TEXT.ownerHandleHostNotice
      : REPAIR_TEXT.readOnlyNotice;
  return (
    <section aria-label={REPAIR_TEXT.listTitle} className="flex flex-col">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
        <SectionHead title={REPAIR_TEXT.listTitle} />
        <div className="flex flex-wrap items-center gap-2">
          {meta.canManage && (
            <RepairCreateDialog
              caseId={caseId}
              annexRows={annexRows}
              members={members}
              onCreated={onReload}
            />
          )}
          {canRecordForward(meta) && (
            <RepairForwardDialog
              caseId={caseId}
              members={members}
              relatable={views.filter((v) => v.record.kind === "repair")}
              onDone={onReload}
            />
          )}
        </div>
      </div>
      {load.reloadError && (
        <Alert variant="destructive" role="alert" className="my-2">
          <AlertDescription className="flex flex-wrap items-center gap-2 break-words">
            <span>
              {REPAIR_TEXT.reloadFailed}
              {load.reloadError}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void onReload()}
            >
              {REPAIR_TEXT.reloadRetry}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {exportMode && (
        <div className="py-2">
          <RepairExport caseId={caseId} mode={exportMode} />
        </div>
      )}
      {views.length === 0 ? (
        <div className="flex flex-col gap-1 border-t py-3 text-sm">
          <p className="font-medium">{REPAIR_TEXT.emptyTitle}</p>
          <p className="break-words text-muted-foreground">
            {meta.canManage
              ? REPAIR_TEXT.emptyDetail
              : REPAIR_TEXT.readOnlyEmpty}
          </p>
        </div>
      ) : (
        <>
          {note && <p className="pb-2 text-sm text-muted-foreground">{note}</p>}
          <ul className="border-t">
            {views.map((v) => (
              <RepairItem
                key={v.record.id}
                caseId={caseId}
                view={v}
                canManage={meta.canManage}
                onReload={onReload}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export default function CaseRepairs(props: CaseRepairsProps) {
  const { caseId } = props;
  const [load, setLoad] = useState<RepairsLoad>({ status: "loading" });
  // 只認最後送出的那一次載入，舊回應晚到不得蓋掉新資料（#1107）
  const [gate] = useState(createLatestGate);
  const reload = useCallback(async () => {
    const token = gate.next();
    const result = await listRepairs(caseId);
    if (!gate.isLatest(token)) return;
    setLoad((prev) => applyLoadResult(prev, result));
  }, [caseId, gate]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
    return () => gate.close();
  }, [reload, gate]);
  return <RepairsBody {...props} load={load} onReload={reload} />;
}
