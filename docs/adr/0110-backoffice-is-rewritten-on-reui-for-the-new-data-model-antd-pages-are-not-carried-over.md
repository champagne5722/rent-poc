---
status: accepted
---

# 後台依新的資料結構用 ReUI 重寫，不沿用 antd 舊頁面

> **2026-12-28 加註：部分已被取代。** 「用 ReUI」與逐頁換完才移除 antd，由 [ADR-0119](0119-composition-pages-use-official-shadcn-preset-and-blocks-installed-by-cli-in-their-own-directory.md)（官方 shadcn/ui 元件）與 [ADR-0121](0121-legacy-backoffice-pages-are-deleted-not-migrated-rules-apis-login-and-the-signature-field-editor-stay.md)（舊頁直接刪除）取代。「操作品質以 Linear 為目標」由使用者 2026-12-27 的決定取代（見 PRODUCT.md 目標 3）。原文保留。

使用者 2026-12-12 決定後台逐步從 antd 換成 shadcn/ui 與 ReUI，操作品質以 Linear 為目標。2026-12-17 試用物件列表、建立合約、合約詳情與案件詳情的新版後確認：「基本上都用新版了，後面就以此來迭代，我不會再看舊版」。同一天又決定：「後台 UI 在基於剛剛說到的 Linear，基本上都要重構，不要遷就於現況，我要一個最直覺的後台」。決議：後台整個依新的資料結構重寫，用 ReUI 與 shadcn/ui，不把 antd 舊頁面的版面搬過去，寫完後移除 antd。

重寫的地圖是 #845，元件框架的地圖是 #778，四個頁面先改成新版的票是 #832。主模型、版面與操作規則在 [後台的設計框架](../ui/backoffice-framework.md)，這裡不重複。

## 決議內容

1. **後台的元件用 ReUI 與 shadcn/ui。** 新頁面不得用 antd 寫。元件原始碼放在 repo，比照第三方程式，不改寫。

2. **照新的資料結構重寫頁面，一頁只留一個版本。** 頁面的名稱與物件照 #845 定的資料模型。新頁面上線時，同一張票移除它取代的舊頁面，不保留切換參數。還沒重寫的 antd 頁面只修錯誤，不加功能。

   - #832 的四個頁面是過渡版本，重寫時同樣會被取代。
   - 重寫之前，這四個頁面裡還沒有對應新元件的區塊（例如合約的簽名框編輯、封存確認）得沿用 antd。
   - 重寫只換畫面，不換業務規則。法律規則與已定案的業務規則照舊有效。

3. **共存期間，兩套用同一組色、圓角與間距的值。** antd 頁面的值來自 `src/lib/legacy-antd-theme.yaml`（2026-12-25 由 `DESIGN.md` 搬出，ADR-0119 決議 11），新頁面的值來自 `src/components/reui/reui.css`。改一邊時必須改另一邊。antd 移除時，兩份合成一份。

4. **後台載入 Tailwind，但不載入它的基礎樣式重設。** 基礎樣式只套在新元件的範圍內，antd 頁面的外觀不受影響。

5. **前台不受影響。** `/rent` 維持自己的識別色與 token（ADR-0102 決議 6、ADR-0107 決議 5 的前三點）。

## 取代的決議

| ADR | 取代 | 仍然有效 |
| -- | -- | -- |
| [ADR-0001](0001-react-antd-over-vue.md) | 用 antd 當元件庫 | 用 React，不用 Vue |
| [ADR-0009](0009-design-md-single-source-driving-antd-theme.md) | antd 元件優先；`DESIGN.md` 是後台外觀的唯一來源 | 驅動 antd 主題的檔（原為 `DESIGN.md`，2026-12-25 起是 `src/lib/legacy-antd-theme.yaml`，ADR-0119 決議 11）用到 antd 移除為止 |
| [ADR-0090](0090-linear-design-language-on-antd-component-overrides.md) | 決議 1「不換元件庫」；重構範圍不含無障礙標準 | 決議 2、3 只適用於還沒重寫的 antd 頁面；頁面程式碼不寫死色碼與 px；同一個狀態的顏色與名稱全站只有一份定義 |
| [ADR-0107](0107-front-site-is-a-route-group-of-the-same-app-reads-only-published-snapshot.md) | 決議 5 的「後台維持 antd，ReUI 之後評估」；Consequences 的「Tailwind 只在 `/rent` 載入」 | 其餘全部 |

ADR-0090 當初不換元件庫，理由是要重寫全部頁面。資料結構重設之後，頁面本來就要重寫，這個理由不再成立。

## Considered Options

- **維持 antd，繼續調 token 與組合元件：** 不用重寫頁面。否決，因為側邊詳情面板、篩選標籤與工作區加資訊區的操作方式，在 antd 上要覆寫內部樣式才做得到，而 ADR-0090 禁止這樣做。
- **把 antd 舊頁面逐頁換成新元件，版面不變：** 每一步的改動小。否決，因為資料結構重設後，舊頁面的物件與欄位不再成立，換完還要再改一次。
- **全部頁面寫完才一次上線：** 沒有共存期。否決，因為寫完之前沒有任何一頁能驗收。
- **新舊版並存，由使用者切換：** 隨時能退回舊版。否決，因為每個改動要做兩次，而且使用者不再看舊版。需要退回時用版本控制。

## Consequences

- 共存期間，程式同時載入 antd 與 Tailwind，頁面的下載量比只用一套大。
- 使用者在新舊頁面之間切換時，操作方式不同。外框與色票已經一致，差異只在頁面內容。
- 移除 antd 是最後一步。移除之前，`antd` skill 與 `docs/ui/composite-components.md` 只用在還沒重寫的頁面。

## 這份 ADR 不定的事

- 頁面重寫的順序與移除 antd 的時間，由 #845 決定。
- 後台要不要開放深色模式。
