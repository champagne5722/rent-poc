'use client';

import { useEffect, useRef, useState } from 'react';
import { Rnd } from 'react-rnd';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/reui/ui/button';
import { Spinner } from '@/components/reui/ui/spinner';
import type { SigningMethodChoice } from '@/lib/labels/paper-signing-labels';
import { pageMapFromTexts, type PdfPageMap } from '@/lib/pdf-layout';
import { countFieldsBySeat, printOrder, seatOfField, seatViewsMissingStatusAnnex, type SeatView } from '@/lib/signature-routing';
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

// 草稿續編的簽署區（#950）：每位簽署人的簽名框與合約 PDF 預覽。不用 antd。
// - 預覽是 GET /api/contracts/[id]/pdf，和送簽時產出的 PDF 用同一個產生函式，所以簽名框的位置就是送出後的位置。
// - 每個簽署席位至少一個簽名框才算完成；缺的席位列在區塊上方，同一份缺項也列在頁首的「送簽前還差」。
// - 拖放以外有一組按鈕（左移、加寬等），單次點擊一步（WCAG 2.5.7）。
// - 座標一律是「相對該頁的比例」（原點左上），送簽時才由後端換成點點簽的座標。預設落點、吸附、夾回與重疊偵測是 lib/signature-layout 的純函式。
// - 紙本簽署不需要簽名框：印出的 PDF 有「立契約書人」簽署欄，只顯示預覽。草稿以外的狀態唯讀。
// - 還沒選簽署方式（#1137）：只顯示預覽，不能放簽名框。複製來的草稿已有的簽名框留在資料裡，選線上之後才畫出來。

const RENDER_WIDTH = 680;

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

// 簽名框的顏色由 --box 決定：承租人與出租人等當事人用主色與警告色，執業人員用次要文字色，重疊時用錯誤色。不只靠顏色：被選到的框是實線
const BOX_COLOR: Record<SignerRole, string> = {
  party_a: '[--box:var(--primary)]',
  party_b: '[--box:var(--color-semantic-warning,var(--foreground))]',
  practitioner: '[--box:var(--muted-foreground)]',
  co_owner: '[--box:var(--muted-foreground)]',
};

interface RenderedPage {
  index: number;
  dataUrl: string;
  cssWidth: number;
  cssHeight: number;
}

export interface SignatureAreaProps {
  contractId: string;
  fields: SignatureField[];
  /** 簽署序列的席位。分流條件算不出序列時是 null（原因列在送簽前還差）。 */
  seats: readonly SeatView[] | null;
  readOnly: boolean;
  /** 簽署方式。只有線上能放簽名框；紙本與還沒選（null）只看預覽。 */
  method: SigningMethodChoice | null;
  /** 預覽的版本。欄位存檔之後加一，重新讀 PDF。 */
  version: number;
  onChange: (next: SignatureField[]) => void;
  /** PDF 讀完回報頁面地圖（簽名頁與現況確認附件頁），給送簽前缺項檢查附件頁的框。必須是穩定的函式。 */
  onPageMap: (pages: PdfPageMap) => void;
}

/** 每個席位的簽名框數與是否完成，區塊上方的清單用。 */
export function SeatSummary({ seats, fields, pages }: { seats: readonly SeatView[]; fields: readonly SignatureField[]; pages: PdfPageMap | null }) {
  const counts = countFieldsBySeat(fields, seats);
  const annexMissing = pages ? seatViewsMissingStatusAnnex(seats, fields, pages.statusAnnexPage) : [];
  return (
    <ul className="divide-y border-y text-sm" aria-label="每位簽署人的簽名框">
      {counts.map(({ seat, count }) => (
        <li key={seat.ruleId} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-0.5 px-1 py-2">
          <span className="w-[11em] shrink-0 text-muted-foreground">{seat.areaLabel}</span>
          <span className={cn('min-w-0 flex-1', count === 0 && 'text-destructive')}>{count === 0 ? '還沒有簽名框' : `${count} 個簽名框`}</span>
          {annexMissing.some((s) => s.ruleId === seat.ruleId) && <span className="text-xs text-destructive">現況確認附件頁還沒有</span>}
        </li>
      ))}
    </ul>
  );
}

function setCssVars(vars: Record<string, string>) {
  return (element: HTMLElement | null) => {
    if (!element) return;
    for (const [name, value] of Object.entries(vars)) element.style.setProperty(name, value);
  };
}

export default function SignatureArea({ contractId, fields, seats, readOnly, method, version, onChange, onPageMap }: SignatureAreaProps) {
  // 載入結果連同它對應的網址一起存。換版本時先留著舊頁面，新的讀完才換，預覽不閃爍
  const pdfUrl = `/api/contracts/${encodeURIComponent(contractId)}/pdf?v=${version}`;
  const [loaded, setLoaded] = useState<{ url: string; pages: RenderedPage[]; pageMap: PdfPageMap } | null>(null);
  const [failed, setFailed] = useState<{ url: string; message: string } | null>(null);
  const [activeGuides, setActiveGuides] = useState<{ page: number; guides: AlignGuide[] } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const idSeq = useRef(0);
  const [idPrefix] = useState(() => `sf-${Date.now()}`);
  const valueRef = useRef(fields);
  useEffect(() => {
    valueRef.current = fields;
  }, [fields]);
  const emit = (next: SignatureField[]) => {
    valueRef.current = next;
    onChange(next);
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        const doc = await pdfjs.getDocument({ url: pdfUrl }).promise;
        const rendered: RenderedPage[] = [];
        const texts: string[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i);
          texts.push(((await page.getTextContent()).items as { str?: string }[]).map((item) => item.str ?? '').join(''));
          const base = page.getViewport({ scale: 1 });
          const scale = RENDER_WIDTH / base.width;
          const viewport = page.getViewport({ scale: scale * 2 });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise;
          rendered.push({ index: i - 1, dataUrl: canvas.toDataURL('image/png'), cssWidth: RENDER_WIDTH, cssHeight: (base.height / base.width) * RENDER_WIDTH });
          if (cancelled) return;
        }
        if (cancelled) return;
        const map = pageMapFromTexts(texts);
        setFailed(null);
        setLoaded({ url: pdfUrl, pages: rendered, pageMap: map });
        onPageMap(map);
      } catch (e) {
        if (!cancelled) setFailed({ url: pdfUrl, message: e instanceof Error ? e.message : 'PDF 載入失敗' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdfUrl, onPageMap]);

  const pages = loaded?.pages ?? null;
  const pageMap = loaded?.pageMap ?? null;
  const refreshing = loaded !== null && loaded.url !== pdfUrl && !failed;
  const editable = !readOnly && method === 'online';
  const shown = readOnly || method !== null ? fields : [];
  const signaturePage = pageMap?.signaturePage ?? 0;
  const annexSeats = seats?.filter((seat) => seat.requiresStatusAnnex) ?? [];
  const statusAnnex = pageMap?.statusAnnexPage != null && annexSeats.length > 0 ? { page: pageMap.statusAnnexPage, slots: annexSeats.map((seat) => seat.ruleId) } : undefined;
  const layoutSeats = seats?.map((seat) => ({ role: seat.role, slot: seat.ruleId }));
  const buttons = seats ? printOrder(seats).map((seat) => ({ role: seat.role as SignerRole, slot: seat.ruleId as string | undefined, label: seat.areaLabel })) : [];

  const addField = (signer: SignerRole, slot: string | undefined, page: number) => {
    const rect = defaultFieldRect({ signer, slot, seats: layoutSeats, page, signaturePage, statusAnnex, existing: valueRef.current });
    const field: SignatureField = { id: `${idPrefix}-${idSeq.current++}`, signer, ...(slot ? { slot } : {}), page, ...rect };
    emit([...valueRef.current, field]);
    setSelectedId(field.id);
  };
  const labelOf = (f: SignatureField) => (seats && seatOfField(f, seats)?.areaLabel) || '簽署人';
  const updateField = (id: string, patch: Partial<SignatureField>) => emit(valueRef.current.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  const removeField = (id: string) => emit(valueRef.current.filter((f) => f.id !== id));

  if (failed && !pages) return <p role="alert" className="text-sm text-destructive">合約預覽讀不到：{failed.message}</p>;
  if (!pages)
    return (
      <div role="progressbar" aria-label="載入合約 PDF" className="flex min-h-11 items-center gap-2 text-sm text-muted-foreground">
        <Spinner /> 載入合約 PDF…
      </div>
    );

  const warning = overlapWarning(shown);
  const overlappingIds = overlappingFieldIds(shown);

  return (
    <div className="flex flex-col gap-3">
      <p className="min-h-6 text-xs text-muted-foreground" aria-busy={refreshing}>
        {failed ? `預覽沒有更新：${failed.message}` : refreshing ? '預覽更新中…' : ' '}
      </p>
      {warning && (
        <p role="alert" className="text-sm text-destructive">
          {warning}
        </p>
      )}
      {pages.map((page) => {
        const size = { width: page.cssWidth, height: page.cssHeight };
        const threshold = snapThresholdRatio(size);
        const onPage = shown.filter((f) => f.page === page.index).map((f) => ({ ...f, ...clampRect(f) }));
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
                  const overlapping = overlappingIds.has(f.id);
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
                      className={cn(
                        'border-2 border-dashed border-[var(--box)] bg-[color-mix(in_srgb,var(--box)_12%,transparent)]',
                        overlapping ? '[--box:var(--destructive)]' : BOX_COLOR[f.signer],
                        selected && 'border-solid bg-[color-mix(in_srgb,var(--box)_24%,transparent)]',
                      )}
                    >
                      <div className={cn('flex size-full items-center justify-center gap-1 text-xs text-[var(--box)]', !editable && 'pointer-events-none')}>
                        {editable ? (
                          <>
                            <button type="button" aria-pressed={selected} className="min-h-6 truncate px-1" onClick={() => setSelectedId(f.id)}>
                              {labelOf(f)}簽名{ordinal(f)}
                            </button>
                            <button
                              type="button"
                              aria-label={`刪除${name}`}
                              className="inline-flex size-6 items-center justify-center"
                              onClick={(e) => {
                                e.stopPropagation();
                                removeField(f.id);
                              }}
                              onMouseDown={(e) => e.stopPropagation()}
                            >
                              <Trash2 className="size-3.5" aria-hidden />
                            </button>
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
    </div>
  );
}
