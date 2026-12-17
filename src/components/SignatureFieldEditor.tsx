'use client';

import { useEffect, useRef, useState } from 'react';
import { Rnd } from 'react-rnd';
import { Alert, Button, Flex, Spin, Typography } from 'antd';
import styles from './SignatureFieldEditor.module.css';
import { DeleteOutlined } from '@ant-design/icons';
import { CONTRACT_PARTY_ROLES, type SignatureField, type SignerRole } from '@/lib/types';
import { signerRoleTitle, type ContractType } from '@/lib/labels';
import { printOrder, seatOfField, seatViewsMissingStatusAnnex, type SeatView } from '@/lib/signature-routing';
import { pageMapFromTexts, type PdfPageMap } from '@/lib/pdf-layout';
import {
  type AlignGuide,
  type Rect,
  clampRect,
  defaultFieldRect,
  moveRect,
  overlapWarning,
  overlappingFieldIds,
  resizeRect,
  snapPosition,
  snapThresholdRatio,
  type MoveDirection,
  type ResizeDirection,
} from '@/lib/signature-layout';

// 簽署區域編輯器：pdf.js 逐頁渲染 + react-rnd 拖放簽名框。
// 新增按鈕由簽署序列的席位驅動（ADR-0021 決議 5），每個席位一顆，新增的框寫入 slot。
// 沒有給 seats 時（舊用法）只有當事人兩顆，框不帶 slot。按鈕依印列順序（當事人 A、當事人 B、執業人員）排，與簽署順序無關。
// 按鈕與簽名框的標示用法定稱謂（MIL-204），來源是 labels 的 signerRoleTitle 與席位的 areaLabel。
// 簽名頁與現況確認附件頁由 PDF 文字判定（pdf-layout.ts 的 pageMapFromTexts），不用「最後一頁」推測（MIL-162）。
// 讀完 PDF 後把頁面地圖回報給呼叫端（onPageMap），wizard 用它檢查附件頁有沒有執業人員的簽名框。
// 內部座標一律存「相對該頁的比例」（原點左上、y 向下）；
// 送簽時才由後端轉成點點簽的 coord（原點左下），見 lib/signing-module/dottedsign-adapter.ts。
// 預設落點、吸附／對齊線、出界夾回與重疊偵測都是 lib/signature-layout.ts 的純函式，這裡只做換算與畫面。
interface Props {
  pdfUrl: string;
  value: SignatureField[];
  onChange?: (fields: SignatureField[]) => void;
  readOnly?: boolean;
  /** 簽署序列的席位。沒有時是兩個當事人席位。 */
  seats?: readonly SeatView[];
  /** 合約類型，決定當事人的法定稱謂。沒有帶時是租賃合約。 */
  contractType?: ContractType;
  /** PDF 載入完成後回報頁面地圖（簽名頁與現況確認附件頁的頁碼）。必須是穩定的函式（例如 useState 的 setter），否則每次繪製都會重新載入 PDF。 */
  onPageMap?: (pages: PdfPageMap) => void;
  /** 現況確認附件頁缺簽名框時，是否在預覽上方顯示警示。預設顯示。委託管理精靈關掉，同一件事由檢核卡片說明（#261）。 */
  annexAlert?: boolean;
}

interface RenderedPage {
  index: number;
  dataUrl: string;
  cssWidth: number;
  cssHeight: number;
}

// 簽名框的顏色來自 DESIGN.md，定義在 SignatureFieldEditor.module.css：甲方是 primary，乙方是 semantic-warning，
// 執業人員是 ink-muted，重疊時是 semantic-error（MIL-176）。
const BOX_CLASS: Record<SignerRole, string> = {
  party_a: styles.boxPartyA,
  party_b: styles.boxPartyB,
  practitioner: '',
  co_owner: '',
};

const RENDER_WIDTH = 680;

// 不拖曳的替代方式（WCAG 2.5.7）：每頁一列調整工具，單次點擊一步。名稱的前半是簽名框的名稱，後半是動作。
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

/** 頁面尺寸與對齊線位置由 PDF 與拖曳決定，用 CSS 變數交給樣式檔，不寫 inline style。 */
function setCssVars(vars: Record<string, string>) {
  return (element: HTMLElement | null) => {
    if (!element) return;
    for (const [name, value] of Object.entries(vars)) element.style.setProperty(name, value);
  };
}

/** 拖曳中要畫的對齊線；只畫在當下操作的那一頁。 */
interface ActiveGuides {
  page: number;
  guides: AlignGuide[];
}

/** 舊用法沒有簽署序列：只有兩個當事人席位，印列順序就是按鈕順序。 */
const partyOnlyButtons = (contractType: ContractType) =>
  CONTRACT_PARTY_ROLES.map((role) => ({
    role,
    slot: undefined as string | undefined,
    label: signerRoleTitle(role, contractType),
  }));

export default function SignatureFieldEditor({ pdfUrl, value, onChange, readOnly, seats, contractType = 'lease', onPageMap, annexAlert = true }: Props) {
  // 載入結果連同它對應的 pdfUrl 一起存。pdfUrl 換掉時，舊結果自動視為尚未載入，不必在 effect 內重設 state
  const [loaded, setLoaded] = useState<{ url: string; pages: RenderedPage[]; pageMap: PdfPageMap } | null>(null);
  const [failed, setFailed] = useState<{ url: string; message: string } | null>(null);
  const pages = loaded?.url === pdfUrl ? loaded.pages : null;
  const pageMap = loaded?.url === pdfUrl ? loaded.pageMap : null;
  const error = failed?.url === pdfUrl ? failed.message : null;
  const [activeGuides, setActiveGuides] = useState<ActiveGuides | null>(null);
  // 調整工具作用的簽名框。沒有選或選的框不在該頁時，用該頁最後新增的那個
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const idSeq = useRef(0);
  // 新增框的 id 前綴取自編輯器掛載的時間。render 內不能呼叫 Date.now()，所以放在 state 的初始值
  const [idPrefix] = useState(() => `sf-${Date.now()}`);
  // 以 ref 持有最新值，避免同一 tick 內連續操作（如快速連點）拿到 stale state
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);
  const emit = (next: SignatureField[]) => {
    valueRef.current = next;
    onChange?.(next);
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
          const baseViewport = page.getViewport({ scale: 1 });
          const scale = RENDER_WIDTH / baseViewport.width;
          const viewport = page.getViewport({ scale: scale * 2 }); // 2x 供 retina
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise;
          rendered.push({
            index: i - 1,
            dataUrl: canvas.toDataURL('image/png'),
            cssWidth: RENDER_WIDTH,
            cssHeight: (baseViewport.height / baseViewport.width) * RENDER_WIDTH,
          });
          if (cancelled) return;
        }
        if (!cancelled) {
          const map = pageMapFromTexts(texts);
          setLoaded({ url: pdfUrl, pages: rendered, pageMap: map });
          onPageMap?.(map);
        }
      } catch (e) {
        if (!cancelled) setFailed({ url: pdfUrl, message: e instanceof Error ? e.message : 'PDF 載入失敗' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdfUrl, onPageMap]);

  // 範本的簽名欄在「立契約書人」所在的頁；新增框優先落在那一頁的簽名欄旁。有附件頁時它不是最後一頁。
  const signaturePage = pageMap?.signaturePage ?? 0;
  // 現況確認附件頁：規則列要求簽章的席位，預設落點在附件頁頁底的簽署欄旁（MIL-71）
  const annexSeats = seats?.filter((seat) => seat.requiresStatusAnnex) ?? [];
  const statusAnnex =
    pageMap?.statusAnnexPage != null && annexSeats.length > 0
      ? { page: pageMap.statusAnnexPage, slots: annexSeats.map((seat) => seat.ruleId) }
      : undefined;
  const annexMissing = seats && pageMap ? seatViewsMissingStatusAnnex(seats, value, pageMap.statusAnnexPage) : [];

  const layoutSeats = seats?.map((seat) => ({ role: seat.role, slot: seat.ruleId }));
  const buttons = seats
    ? printOrder(seats).map((seat) => ({ role: seat.role, slot: seat.ruleId as string | undefined, label: seat.areaLabel }))
    : partyOnlyButtons(contractType);

  const addField = (signer: SignerRole, slot: string | undefined, page: number) => {
    const rect = defaultFieldRect({
      signer,
      slot,
      seats: layoutSeats,
      page,
      signaturePage,
      statusAnnex,
      existing: valueRef.current,
    });
    const field: SignatureField = {
      id: `${idPrefix}-${idSeq.current++}`,
      signer,
      ...(slot ? { slot } : {}),
      page,
      ...rect,
    };
    emit([...valueRef.current, field]);
    setSelectedId(field.id);
  };

  /** 簽名框上的文字：有簽署序列時用席位名稱，區分管理人員與經紀人。 */
  const fieldLabel = (f: SignatureField) => (seats && seatOfField(f, seats)?.areaLabel) || signerRoleTitle(f.signer, contractType);

  const updateField = (id: string, patch: Partial<SignatureField>) => {
    emit(valueRef.current.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  };

  const removeField = (id: string) => {
    emit(valueRef.current.filter((f) => f.id !== id));
  };

  if (error) return <Typography.Text type="danger">{error}</Typography.Text>;
  if (!pages) return <Spin description="載入合約 PDF…" className={styles.loading} />;

  const warning = overlapWarning(value);
  const overlappingIds = overlappingFieldIds(value);

  return (
    <Flex vertical gap="small">
      {warning && (
        <Alert type="warning" showIcon title={warning} />
      )}
      {!readOnly && annexAlert && annexMissing.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={`現況確認附件頁尚未放置${annexMissing.map((seat) => seat.areaLabel).join('、')}簽名框`}
          description="現況確認附件必須由執業人員簽章。請在標示「現況確認附件頁」的那一頁新增簽名框。"
        />
      )}
      {pages.map((page) => {
        const pageSize = { width: page.cssWidth, height: page.cssHeight };
        const threshold = snapThresholdRatio(pageSize);
        // 舊草稿或縮放到頁緣可能留下超出範圍的座標，畫之前先夾回頁內，下一次拖放就會把夾回值存回去
        const onPage = value
          .filter((f) => f.page === page.index)
          .map((f) => ({ ...f, ...clampRect(f) }));
        // 把 react-rnd 的 px 位置換成比例後吸附，回傳吸附結果與該畫的對齊線
        const snapForDrag = (field: SignatureField, px: { x: number; y: number }) =>
          snapPosition(
            { x: px.x / page.cssWidth, y: px.y / page.cssHeight, w: field.w, h: field.h },
            onPage.filter((f) => f.id !== field.id),
            threshold
          );
        const target = onPage.find((f) => f.id === selectedId) ?? onPage[onPage.length - 1];
        // 同頁同名的框加序號分辨：只有一個時不加
        const ordinal = (f: SignatureField) => {
          const same = onPage.filter((g) => fieldLabel(g) === fieldLabel(f));
          return same.length > 1 ? `（${same.findIndex((g) => g.id === f.id) + 1}）` : '';
        };
        const nameOf = (f: SignatureField) => `${fieldLabel(f)}簽名框${ordinal(f)}`;
        const nudge = (apply: (rect: Rect) => Rect) => {
          if (target) updateField(target.id, apply(target));
        };
        return (
          <div key={page.index} className={styles.page}>
            <Flex wrap align="center" justify="space-between" gap={8} className={styles.pageBar}>
              <Typography.Text type="secondary">
                第 {page.index + 1} 頁{page.index === signaturePage && '（範本簽名頁）'}
                {page.index === pageMap?.statusAnnexPage && '（現況確認附件頁）'}
              </Typography.Text>
              {!readOnly && (
                <Flex wrap gap={8} justify="flex-end">
                  {buttons.map((button) => (
                    <Button
                      key={button.slot ?? button.role}
                      size="small"
                      onClick={() => addField(button.role, button.slot, page.index)}
                    >
                      ＋ {button.label}簽名框
                    </Button>
                  ))}
                </Flex>
              )}
            </Flex>
            {!readOnly && target && (
              <Flex wrap align="center" gap={8} role="group" aria-label={`第 ${page.index + 1} 頁簽名框位置與大小`} className={styles.toolbar}>
                <Typography.Text type="secondary">調整：{nameOf(target)}</Typography.Text>
                {MOVE_BUTTONS.map(({ direction, text }) => (
                  <Button key={direction} size="small" aria-label={`${nameOf(target)}${text}`} onClick={() => nudge((rect) => moveRect(rect, direction))}>
                    {text}
                  </Button>
                ))}
                {RESIZE_BUTTONS.map(({ direction, text }) => (
                  <Button key={direction} size="small" aria-label={`${nameOf(target)}${text}`} onClick={() => nudge((rect) => resizeRect(rect, direction))}>
                    {text}
                  </Button>
                ))}
              </Flex>
            )}
            <div
              className={styles.sheet}
              ref={setCssVars({ '--page-width': `${page.cssWidth}px`, '--page-height': `${page.cssHeight}px` })}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={page.dataUrl}
                alt={`合約第 ${page.index + 1} 頁`}
                className={styles.sheetImage}
                draggable={false}
              />
              {activeGuides?.page === page.index &&
                activeGuides.guides.map((guide) => (
                  <div
                    key={`${guide.orientation}-${guide.position}`}
                    className={`${styles.guide} ${guide.orientation === 'vertical' ? styles.guideVertical : styles.guideHorizontal}`}
                    ref={setCssVars({
                      '--guide-position': `${guide.position * (guide.orientation === 'vertical' ? page.cssWidth : page.cssHeight)}px`,
                    })}
                  />
                ))}
              {onPage.map((f) => {
                const overlapping = overlappingIds.has(f.id);
                const selected = !readOnly && target?.id === f.id;
                const name = nameOf(f);
                const suffix = ordinal(f);
                return (
                  <Rnd
                    key={f.id}
                    bounds="parent"
                    disableDragging={readOnly}
                    enableResizing={!readOnly}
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
                      updateField(
                        f.id,
                        clampRect({
                          x: pos.x / page.cssWidth,
                          y: pos.y / page.cssHeight,
                          w: ref.offsetWidth / page.cssWidth,
                          h: ref.offsetHeight / page.cssHeight,
                        })
                      )
                    }
                    className={`${styles.box} ${overlapping ? styles.boxOverlap : BOX_CLASS[f.signer]} ${selected ? styles.boxSelected : ''}`}
                  >
                    <div className={readOnly ? `${styles.boxLabel} ${styles.boxLabelReadOnly}` : styles.boxLabel}>
                      {readOnly ? (
                        <>
                          {fieldLabel(f)}簽名{suffix}
                        </>
                      ) : (
                        <>
                          <Button type="text" size="small" aria-pressed={selected} className={styles.boxSelect} onClick={() => setSelectedId(f.id)}>
                            {fieldLabel(f)}簽名{suffix}
                          </Button>
                          <Button
                            type="text"
                            size="small"
                            icon={<DeleteOutlined />}
                            aria-label={`刪除${name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              removeField(f.id);
                            }}
                            onMouseDown={(e) => e.stopPropagation()}
                          />
                        </>
                      )}
                    </div>
                  </Rnd>
                );
              })}
            </div>
          </div>
        );
      })}
    </Flex>
  );
}
