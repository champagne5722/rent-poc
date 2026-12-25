'use client';

import { useRef, useState } from 'react';
import { Rnd } from 'react-rnd';
import { Trash2Icon } from 'lucide-react';
import { Alert, AlertTitle } from '@/components/reui/official/ui/alert';
import { Button } from '@/components/reui/official/ui/button';
import type { PdfPageMap } from '@/lib/pdf-layout';
import { printOrder, seatOfField, type SeatView } from '@/lib/signature-routing';
import {
  clampRect,
  defaultFieldRect,
  moveRect,
  overlapWarning,
  overlappingFieldIds,
  resizeRect,
  snapPosition,
  snapThresholdRatio,
  type AlignGuide,
  type MoveDirection,
  type Rect,
  type ResizeDirection,
} from '@/lib/signature-layout';
import type { SignatureField, SignerRole } from '@/lib/types';
import { cn } from '@/lib/utils';
import { BOX_STYLE, OVERLAP_STYLE } from './box-style';
import { ResultNotice, useRemovalNotice } from './ResultNotice';
import type { RenderedPage } from './use-pdf-pages';

// 合約 PDF 的每一頁，與上面的簽名框。
// 座標一律是「相對該頁的比例」（原點左上），送簽時才由後端換成點點簽的座標。預設落點、吸附、夾回與重疊偵測是 lib/signature-layout 的純函式。
// 拖放以外有一組按鈕（左移、加寬等），單次點擊一步（WCAG 2.5.7）。

const MOVE_BUTTONS: { direction: MoveDirection; text: string }[] = [
  { direction: 'left', text: '左移' },
  { direction: 'up', text: '上移' },
  { direction: 'down', text: '下移' },
  { direction: 'right', text: '右移' },
];
const RESIZE_BUTTONS: { direction: ResizeDirection; text: string }[] = [
  { direction: 'wider', text: '加寬' },
  { direction: 'narrower', text: '縮窄' },
  { direction: 'taller', text: '加高' },
  { direction: 'shorter', text: '縮短' },
];

export type ChangeFields = (update: (current: SignatureField[]) => SignatureField[]) => void;

export interface EditorPagesProps {
  pages: readonly RenderedPage[];
  pageMap: PdfPageMap | null;
  fields: SignatureField[];
  seats: readonly SeatView[] | null;
  editable: boolean;
  change: ChangeFields;
}

function setCssVars(vars: Record<string, string>) {
  return (element: HTMLElement | null) => {
    if (!element) return;
    for (const [name, value] of Object.entries(vars)) element.style.setProperty(name, value);
  };
}

export default function EditorPages({ pages, pageMap, fields, seats, editable, change }: EditorPagesProps) {
  const [activeGuides, setActiveGuides] = useState<{ page: number; guides: AlignGuide[] } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // 刪除之後的結果欄放在被刪的框那一頁，焦點留在同一頁
  const [noticePage, setNoticePage] = useState(0);
  const { noticeRef, notice, removeWithNotice, clearNotice } = useRemovalNotice();
  const idSeq = useRef(0);
  const [idPrefix] = useState(() => `sf-${Date.now()}`);
  const signaturePage = pageMap?.signaturePage ?? 0;
  const annexSeats = seats?.filter((seat) => seat.requiresStatusAnnex) ?? [];
  const statusAnnex = pageMap?.statusAnnexPage != null && annexSeats.length > 0 ? { page: pageMap.statusAnnexPage, slots: annexSeats.map((seat) => seat.ruleId) } : undefined;
  const layoutSeats = seats?.map((seat) => ({ role: seat.role, slot: seat.ruleId }));
  const buttons = seats ? printOrder(seats).map((seat) => ({ role: seat.role as SignerRole, slot: seat.ruleId as string | undefined, label: seat.areaLabel })) : [];

  const addField = (signer: SignerRole, slot: string | undefined, page: number) => {
    clearNotice();
    const id = `${idPrefix}-${idSeq.current++}`;
    change((current) => [...current, { id, signer, ...(slot ? { slot } : {}), page, ...defaultFieldRect({ signer, slot, seats: layoutSeats, page, signaturePage, statusAnnex, existing: current }) }]);
    setSelectedId(id);
  };
  const labelOf = (f: SignatureField) => (seats && seatOfField(f, seats)?.areaLabel) || '簽署人';
  const updateField = (id: string, patch: Partial<SignatureField>) => change((current) => current.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  const removeField = (id: string) => change((current) => current.filter((f) => f.id !== id));

  const warning = overlapWarning(fields);
  const overlappingIds = overlappingFieldIds(fields);

  return (
    <>
      {warning && (
        <Alert variant="destructive">
          <AlertTitle>{warning}</AlertTitle>
        </Alert>
      )}
      {pages.map((page) => {
        const size = { width: page.cssWidth, height: page.cssHeight };
        const threshold = snapThresholdRatio(size);
        const onPage = fields.filter((f) => f.page === page.index).map((f) => ({ ...f, ...clampRect(f) }));
        const snapForDrag = (field: SignatureField, px: { x: number; y: number }) =>
          snapPosition({ x: px.x / page.cssWidth, y: px.y / page.cssHeight, w: field.w, h: field.h }, onPage.filter((f) => f.id !== field.id), threshold);
        const target = onPage.find((f) => f.id === selectedId) ?? onPage[onPage.length - 1];
        const ordinal = (f: SignatureField) => {
          const same = onPage.filter((g) => labelOf(g) === labelOf(f));
          return same.length > 1 ? `（${same.findIndex((g) => g.id === f.id) + 1}）` : '';
        };
        const nameOf = (f: SignatureField) => `${labelOf(f)}簽名框${ordinal(f)}`;
        const nudge = (apply: (rect: Rect) => Rect) => {
          if (target) updateField(target.id, apply(target));
        };
        return (
          <div key={page.index} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                第 {page.index + 1} 頁{page.index === pageMap?.signaturePage && '（範本簽名頁）'}
                {page.index === pageMap?.statusAnnexPage && '（現況確認附件頁）'}
              </span>
              {editable && (
                <div className="flex flex-wrap justify-end gap-2">
                  {buttons.map((b) => (
                    <Button key={b.slot ?? b.role} type="button" size="sm" variant="outline" aria-label={`新增${b.label}簽名框（第 ${page.index + 1} 頁）`} onClick={() => addField(b.role, b.slot, page.index)}>
                      新增{b.label}簽名框
                    </Button>
                  ))}
                </div>
              )}
            </div>
            {editable && target && (
              <div role="group" aria-label={`第 ${page.index + 1} 頁簽名框位置與大小`} className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">調整：{nameOf(target)}</span>
                {MOVE_BUTTONS.map(({ direction, text }) => (
                  <Button key={direction} type="button" size="sm" variant="ghost" aria-label={`${nameOf(target)}${text}`} onClick={() => nudge((r) => moveRect(r, direction))}>
                    {text}
                  </Button>
                ))}
                {RESIZE_BUTTONS.map(({ direction, text }) => (
                  <Button key={direction} type="button" size="sm" variant="ghost" aria-label={`${nameOf(target)}${text}`} onClick={() => nudge((r) => resizeRect(r, direction))}>
                    {text}
                  </Button>
                ))}
              </div>
            )}
            {editable && notice && page.index === noticePage && <ResultNotice noticeRef={noticeRef} notice={notice} />}
            <div className="relative max-w-full overflow-x-auto">
              <div className="relative h-[var(--page-height)] w-[var(--page-width)] border bg-background" ref={setCssVars({ '--page-width': `${page.cssWidth}px`, '--page-height': `${page.cssHeight}px` })}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={page.dataUrl} alt={`合約第 ${page.index + 1} 頁`} width={page.cssWidth} height={page.cssHeight} className="block size-full select-none" draggable={false} />
                {activeGuides?.page === page.index &&
                  activeGuides.guides.map((guide) => (
                    <div
                      key={`${guide.orientation}-${guide.position}`}
                      className={cn('pointer-events-none absolute bg-primary', guide.orientation === 'vertical' ? 'left-[var(--guide-position)] top-0 h-full w-px' : 'left-0 top-[var(--guide-position)] h-px w-full')}
                      ref={setCssVars({ '--guide-position': `${guide.position * (guide.orientation === 'vertical' ? page.cssWidth : page.cssHeight)}px` })}
                    />
                  ))}
                {onPage.map((f) => {
                  const selected = editable && target?.id === f.id;
                  const style = overlappingIds.has(f.id) ? OVERLAP_STYLE : BOX_STYLE[f.signer];
                  const name = nameOf(f);
                  return (
                    <Rnd
                      key={f.id}
                      bounds="parent"
                      disableDragging={!editable}
                      enableResizing={editable}
                      size={{ width: f.w * page.cssWidth, height: f.h * page.cssHeight }}
                      position={{ x: f.x * page.cssWidth, y: f.y * page.cssHeight }}
                      onDragStart={() => setSelectedId(f.id)}
                      onResizeStart={() => setSelectedId(f.id)}
                      onDrag={(_e, d) => setActiveGuides({ page: page.index, guides: snapForDrag(f, d).guides })}
                      onDragStop={(_e, d) => {
                        const snapped = snapForDrag(f, d);
                        setActiveGuides(null);
                        updateField(f.id, { x: snapped.x, y: snapped.y });
                      }}
                      onResizeStop={(_e, _dir, ref, _delta, pos) =>
                        updateField(f.id, clampRect({ x: pos.x / page.cssWidth, y: pos.y / page.cssHeight, w: ref.offsetWidth / page.cssWidth, h: ref.offsetHeight / page.cssHeight }))
                      }
                      className={cn('border-2 border-dashed', style.box, selected && ['border-solid', style.selected])}
                    >
                      <div className={cn('flex size-full items-center justify-center gap-1 text-xs', !editable && 'pointer-events-none')}>
                        {editable ? (
                          <>
                            <Button type="button" size="xs" variant="ghost" aria-pressed={selected} className="min-w-0 shrink px-1" onClick={() => setSelectedId(f.id)}>
                              <span className="truncate">
                                {labelOf(f)}簽名{ordinal(f)}
                              </span>
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label={`刪除${name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                removeWithNotice(name, () => {
                                  setNoticePage(page.index);
                                  removeField(f.id);
                                });
                              }}
                              onMouseDown={(e) => e.stopPropagation()}
                            >
                              <Trash2Icon aria-hidden />
                            </Button>
                          </>
                        ) : (
                          <span>
                            {labelOf(f)}簽名{ordinal(f)}
                          </span>
                        )}
                      </div>
                    </Rnd>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}
