# Ant Design 設計準則：頁面佈局規則整理

> 對應 Linear 票 MIL-275。研究日期：2026-11-30。
> 來源：Ant Design 設計準則中文版共 42 頁，原始 markdown 取自 ant-design repo 的 `docs/spec/`。
> 目的：給後台頁面佈局最佳化與介面設計 skill 使用，規則寫到能檢查一頁畫面。
> 視覺 token（色彩、字級、陰影）以 `DESIGN.md` 為準，本文只摘要。

## 讀這份文件前

- 「原文」表示來源頁明文寫出。「歸納」表示由多句或圖片推得。
- 規則用自己的話改寫。數字與條件照原文保留。
- 使用者點名的「複雜度與關聯度」模型，不在 `overview` 頁。`overview` 只講設計模式的框架與資源，沒有任何判斷規則。
- 這個模型在 `detail-page` 與 `research-form` 的圖片裡。兩頁的內文只用一兩句帶過，細節在圖。本文已讀這些圖並轉成文字。
- 圖片只讀了與佈局判斷直接相關的 6 張。其他圖片（導覽、反饋範例圖等）沒讀，細節見「未驗證事項」。

## 1. 42 頁讀取結果

原始檔都從 `raw` 網址抓到，HTTP 200。網站版連結由檔名推得，只抽查 5 頁回應 301（轉址），沒有逐頁開啟。

| # | 檔名 | 網站連結 | 結果 |
| --- | --- | --- | --- |
| 1 | alignment.zh-CN.md | https://ant.design/docs/spec/alignment-cn | 讀到 |
| 2 | buttons.zh-CN.md | https://ant.design/docs/spec/buttons-cn | 讀到 |
| 3 | cases.zh-CN.md | https://ant.design/docs/spec/cases-cn | 讀到（無規則） |
| 4 | colors.zh-CN.md | https://ant.design/docs/spec/colors-cn | 讀到 |
| 5 | contrast.zh-CN.md | https://ant.design/docs/spec/contrast-cn | 讀到 |
| 6 | copywriting.zh-CN.md | https://ant.design/docs/spec/copywriting-cn | 讀到 |
| 7 | dark.zh-CN.md | https://ant.design/docs/spec/dark-cn | 讀到 |
| 8 | data-display.zh-CN.md | https://ant.design/docs/spec/data-display-cn | 讀到 |
| 9 | data-entry.zh-CN.md | https://ant.design/docs/spec/data-entry-cn | 讀到 |
| 10 | data-format.zh-CN.md | https://ant.design/docs/spec/data-format-cn | 讀到 |
| 11 | data-list.zh-CN.md | https://ant.design/docs/spec/data-list-cn | 讀到 |
| 12 | detail-page.zh-CN.md | https://ant.design/docs/spec/detail-page-cn | 讀到（含 3 張圖） |
| 13 | direct.zh-CN.md | https://ant.design/docs/spec/direct-cn | 讀到 |
| 14 | feedback.zh-CN.md | https://ant.design/docs/spec/feedback-cn | 讀到 |
| 15 | font.zh-CN.md | https://ant.design/docs/spec/font-cn | 讀到 |
| 16 | icon.zh-CN.md | https://ant.design/docs/spec/icon-cn | 讀到 |
| 17 | illustration.zh-CN.md | https://ant.design/docs/spec/illustration-cn | 讀到 |
| 18 | introduce.zh-CN.md | https://ant.design/docs/spec/introduce-cn | 讀到（無規則） |
| 19 | invitation.zh-CN.md | https://ant.design/docs/spec/invitation-cn | 讀到 |
| 20 | layout.zh-CN.md | https://ant.design/docs/spec/layout-cn | 讀到 |
| 21 | lightweight.zh-CN.md | https://ant.design/docs/spec/lightweight-cn | 讀到 |
| 22 | motion.zh-CN.md | https://ant.design/docs/spec/motion-cn | 讀到 |
| 23 | navigation.zh-CN.md | https://ant.design/docs/spec/navigation-cn | 讀到（舊版，frontmatter 標 skip） |
| 24 | overview.zh-CN.md | https://ant.design/docs/spec/overview-cn | 讀到（無判斷規則） |
| 25 | proximity.zh-CN.md | https://ant.design/docs/spec/proximity-cn | 讀到 |
| 26 | reaction.zh-CN.md | https://ant.design/docs/spec/reaction-cn | 讀到 |
| 27 | repetition.zh-CN.md | https://ant.design/docs/spec/repetition-cn | 讀到 |
| 28 | research-empty.zh-CN.md | https://ant.design/docs/spec/research-empty-cn | 讀到 |
| 29 | research-exception.zh-CN.md | https://ant.design/docs/spec/research-exception-cn | 讀到 |
| 30 | research-form.zh-CN.md | https://ant.design/docs/spec/research-form-cn | 讀到（含 1 張判斷圖） |
| 31 | research-list.zh-CN.md | https://ant.design/docs/spec/research-list-cn | 讀到 |
| 32 | research-message-and-feedback.zh-CN.md | https://ant.design/docs/spec/research-message-and-feedback-cn | 讀到 |
| 33 | research-navigation.zh-CN.md | https://ant.design/docs/spec/research-navigation-cn | 讀到 |
| 34 | research-overview.zh-CN.md | https://ant.design/docs/spec/research-overview-cn | 讀到（無規則） |
| 35 | research-result.zh-CN.md | https://ant.design/docs/spec/research-result-cn | 讀到 |
| 36 | research-workbench.zh-CN.md | https://ant.design/docs/spec/research-workbench-cn | 讀到（含 1 張圖） |
| 37 | shadow.zh-CN.md | https://ant.design/docs/spec/shadow-cn | 讀到 |
| 38 | stay.zh-CN.md | https://ant.design/docs/spec/stay-cn | 讀到 |
| 39 | transition.zh-CN.md | https://ant.design/docs/spec/transition-cn | 讀到 |
| 40 | values.zh-CN.md | https://ant.design/docs/spec/values-cn | 讀到 |
| 41 | visual.zh-CN.md | https://ant.design/docs/spec/visual-cn | 讀到 |
| 42 | visualization-page.zh-CN.md | https://ant.design/docs/spec/visualization-page-cn | 讀到 |

結果：42 頁全部讀到，不需改抓網站版。

## 2. 複雜度與關聯度：選頁面類型與版型

### 2.1 模型本身

來源：[detail-page](https://ant.design/docs/spec/detail-page-cn)、[research-form](https://ant.design/docs/spec/research-form-cn)。標示「歸納」，因為原文只有一句「依複雜度與相關性選版型」，判斷圖需要轉成文字。

- 縱軸是複雜度，由低到高。橫軸是關聯度，由「相關」到「獨立」。（歸納，取自圖）
- 右上角最深，代表複雜度高且內容彼此獨立，需要最強的拆分手段。左下角最淺，代表內容少且彼此相關，直接平鋪。（歸納，取自圖）
- 兩張圖用同一張 5 乘 5 色階圖。詳情頁與表單頁共用同一套判斷邏輯。（原文：表單頁說「和詳情頁類似」）
- 相關性強的內容靠近，弱的拉開層次。（原文）

### 2.2 拆分手段：相關性決定用什麼區隔

來源：[detail-page](https://ant.design/docs/spec/detail-page-cn)「區隔方式」。

| 相關性 | 手段 | 說明 | 標示 |
| --- | --- | --- | --- |
| 強 | 單張卡片，內用不通欄分隔線 | 不通欄分隔線把相關內容分開 | 原文＋圖 |
| 中 | 多張卡片 | 一張卡片放一個主題 | 原文＋圖 |
| 弱 | 頁面分層，用頁簽 | 頁簽是物件描述的最頂層組織，例如按版本、意圖、階段 | 原文＋圖 |
| 區隔段落 | 通欄分隔線 | 把內容分成多個部分 | 原文 |

### 2.3 判斷表：詳情頁

來源：[detail-page](https://ant.design/docs/spec/detail-page-cn)。

| 條件 | 頁面版型 | 標示 |
| --- | --- | --- |
| 內容量少、複雜度低 | 基礎詳情：一張卡片，單頁平鋪，用不通欄分隔線分組。原文標示為推薦做法 | 原文 |
| 複雜度中、各模組相關性中 | 基礎加卡片分區：每個複雜模組一張卡片 | 歸納（圖） |
| 審批單據、需要通過或駁回等操作 | 單據詳情：複雜度高的模組各用一張卡片隔開 | 原文 |
| 內容量大、複雜度高，非拆不可 | 高級詳情：用頁簽做輔助導覽，頁簽內再分卡片與分組 | 原文 |
| 資訊複雜度高且相關性弱 | 分面瀏覽：依相關性用頁簽、分步、卡片分區、卡片內分組拆開 | 原文＋圖 |
| 內容按階段組織、開發協作流程 | 發布流程：分階段組織 | 原文 |

操作範圍：單據詳情涉及通過、駁回、轉交、加簽、掛起、撤回。（原文）

### 2.4 判斷表：詳情頁的內容元件（由簡到繁）

來源：[detail-page](https://ant.design/docs/spec/detail-page-cn)，圖片「內容元件」。文字說明按複雜度由低至高，圖片順序即該排序。（歸納）

| 資訊型態 | 元件 | 條件 |
| --- | --- | --- |
| 少量鍵值對 | 描述列表（基本式） | 預設做法 |
| 描述項多於 9 項 | 描述列表（表格式） | 為了快速定位資訊（圖中文字，原文） |
| 程式碼或設定文字 | 程式碼片段 | 歸納 |
| 多筆帶金額的項目 | 列表，底部放總計 | 歸納 |
| 審批或事件歷程 | 流程日誌（時間軸） | 歸納 |
| 多個子物件，各有欄位 | 內嵌卡片 | 歸納 |
| 長且互不相關的區塊 | 折疊面板 | 歸納 |

### 2.5 判斷表：表單頁

來源：[research-form](https://ant.design/docs/spec/research-form-cn)。

| 條件 | 版型 | 標示 |
| --- | --- | --- |
| 欄位少，且無法依相關性分組 | 普通布局：平鋪全部欄位，單欄由上到下 | 原文 |
| 欄位少，另有少數相關短欄位 | 弱分組：短而相關的欄位同排，暗示分組 | 原文 |
| 一個區域內容多，可分類 | 區域內分組：用小標題分組，操作列在底部 | 原文＋圖 |
| 整頁內容眾多（通常多於兩屏）且可分類 | 卡片分組：每張卡片必須有大標題，右側可放錨點導覽，底部放操作列 | 原文＋圖 |
| 線性流程，要確認與結果回饋 | 分步表單：步驟條，最後一步前確認，結束給結果 | 原文 |
| 欄位多且可歸納，但不是線性 | 分組表單 | 原文 |
| 個人檔案、應用設定，使用頻率低 | 設定頁（見 3.3） | 原文 |

四個版型梯度由簡到繁。每一級相容前一級。（原文）

### 2.6 判斷表：其他頁面類型

| 使用情境 | 頁面類型 | 來源 | 標示 |
| --- | --- | --- | --- |
| 瀏覽、篩選、比較、新增大量條目，下鑽到詳情 | 列表頁 | [research-list](https://ant.design/docs/spec/research-list-cn) | 原文 |
| 每筆條目要露出很多欄位，且搜尋有明確範圍 | 查詢表格 | research-list | 原文 |
| 要概覽每筆條目，點擊進詳情，且附統計 | 標準列表（可當簡易工作台） | research-list | 原文 |
| 條目不需特定順序，要有吸引力 | 卡片列表 | research-list | 原文 |
| 以關鍵字跨多種條目搜尋 | 搜尋列表 | research-list | 原文 |
| 展示並管理成員與權限 | 成員管理 | research-list | 原文 |
| 應用首頁，縮短再訪的導覽路徑 | 工作台 | [research-workbench](https://ant.design/docs/spec/research-workbench-cn) | 原文 |
| 新使用者尚未開始工作 | 新手引導 | research-workbench | 原文 |
| 流程結束要明確結果，或有大量結果資訊 | 結果頁 | [research-result](https://ant.design/docs/spec/research-result-cn) | 原文 |
| 輕量回饋 | 不用結果頁，改用全域提示、警示或通知 | research-result | 原文 |
| 404、403、500、瀏覽器不相容、載入失敗 | 異常頁 | [research-exception](https://ant.design/docs/spec/research-exception-cn) | 原文 |
| 區域沒有內容 | 空狀態 | [research-empty](https://ant.design/docs/spec/research-empty-cn) | 原文 |
| 決策者監控全局指標 | 指標大盤或監控 | [visualization-page](https://ant.design/docs/spec/visualization-page-cn) | 原文 |
| 執行者做多維度分析 | 多維分析或資料明細 | visualization-page | 原文 |

### 2.7 一頁的選型順序（歸納，供 skill 使用）

1. 先判定這頁的主任務：看一個物件（詳情）、填資料（表單）、找條目（列表）、看全局（工作台、可視化）、告知結果（結果、異常）。
2. 列出頁內所有資訊或欄位。標出每組的複雜度（量與型態）與組間關聯度（強、中、弱）。
3. 全部強相關且量少：單卡片平鋪。
4. 有複雜模組：一個主題一張卡片。
5. 組間相關性弱或量大：用頁簽或分步拆成多面。
6. 驗證：一屏內最多 5 到 9 個模組（見 3.5 與 3.6）。

## 3. 各頁面類型的佈局規則

### 3.1 詳情頁

來源：[detail-page](https://ant.design/docs/spec/detail-page-cn)。

| 規則 | 標示 |
| --- | --- |
| 詳情頁展示一個物件的完整資訊，主要用來瀏覽，並允許發起編輯等操作 | 原文 |
| 目標：提高瀏覽與搜尋效率，方便執行操作 | 原文 |
| 資訊盡量平鋪。沒有必要就不做大量隱藏或折疊 | 原文 |
| 依親密性把資訊分層分組，降低單頁複雜度 | 原文 |
| 少用複雜結構，盡量用相似的結構與模組，讓使用者專注資訊 | 原文 |
| 基礎詳情是推薦的展示方式 | 原文 |
| 頁簽用在頁面最頂層，依版本、意圖或階段分 | 原文 |
| 卡片只放一個主題 | 原文 |
| 審批型詳情，推進動作（通過、駁回）可放頁腳工具列 | 原文（見 [buttons](https://ant.design/docs/spec/buttons-cn)） |

### 3.2 列表頁

來源：[research-list](https://ant.design/docs/spec/research-list-cn)、[data-list](https://ant.design/docs/spec/data-list-cn)。

| 規則 | 標示 | 來源 |
| --- | --- | --- |
| 由上而下的順序：列表工具列、獨占式區域（搜尋與統計）、資料列表、分頁器 | 原文（圖） | data-list「布局」 |
| 單欄佈局：篩選模組在最上方，先過濾，再由總到分瀏覽 | 原文 | research-list |
| 雙欄佈局：篩選放側欄，只在篩選條件多且橫向空間夠時用 | 原文 | research-list |
| 表格：要露出較多欄位、橫縱比較時用。強調瀏覽性 | 原文 | data-list |
| 列表（List）：空間有限時用，例如小彈窗、側欄、下拉面板 | 原文 | data-list |
| 卡片列表：強調展示，每個物件機會均等 | 原文 | data-list |
| 預設分頁載入。內容不足一頁時不顯示分頁器 | 原文 | data-list |
| 返回列表時要回到原瀏覽位置，並標記已看過的項目 | 原文 | data-list |
| 點標題進詳情，同頁展開時，展開高度不超過一屏 | 原文 | data-list |
| 詳情超過一屏改用抽屜。要分享或沉浸式任務跳獨立頁。要快速切換多項用雙欄 | 原文 | data-list |
| 勾選後出現批量操作工具條。頁級批量操作可放頁底 | 原文 | data-list、research-list |
| 新建按鈕在右上角。新項目出現在列表第一筆，並短暫高亮 | 原文 | data-list |
| 虛線新建按鈕放列表首或尾 | 原文 | data-list |
| 列表無資料或無搜尋結果時，顯示空狀態 | 原文 | data-list |
| 搜尋模式要區分：查詢（多條件一次送出）、篩選（調整即時生效）、搜尋（關鍵字跨多屬性） | 原文 | data-list |
| 列表工具列在小空間集成常用功能，原文標為非常推薦 | 原文 | data-list |
| 外觀格式一致，突出能辨識物件的關鍵資訊 | 原文 | research-list |
| 列表排序要合邏輯，並提供適合的搜尋元件 | 原文 | research-list |

### 3.3 表單頁

來源：[research-form](https://ant.design/docs/spec/research-form-cn)、[data-entry](https://ant.design/docs/spec/data-entry-cn)、[alignment](https://ant.design/docs/spec/alignment-cn)。

| 規則 | 標示 | 來源 |
| --- | --- | --- |
| 基礎布局：單欄、由上到下。引用研究，原文稱這是最高效的方式 | 原文 | research-form |
| 一個區域內禁用多欄表單，避免與弱分組的閱讀順序混淆 | 原文 | research-form |
| 弱分組：只有短寬度且相關的欄位可同排 | 原文 | research-form |
| 區域內分組靠區分標題 | 原文 | research-form |
| 卡片分組用於整頁多於兩屏。每張卡片必須有一個大標題 | 原文 | research-form |
| 同一種內容類型的欄位，不用不同元件或呈現方式 | 原文 | research-form |
| 欄位標題與提示不用難懂詞或過長文字。少見詞用說明元素輔助 | 原文 | research-form |
| 預填提示不寫廢話，例如姓名欄寫「請輸入姓名」 | 原文 | research-form |
| 複雜表單提供分步或即時儲存，並提供返回、重置、取消、清空、撤銷 | 原文 | research-form |
| 標籤預設在輸入區左側。文案長或英文環境可放上方，但同系統要統一 | 原文 | data-entry |
| 標籤與冒號右對齊，讓視線順著冒號找到所有填寫項 | 原文 | alignment |
| 短提示（不到一句）放輸入框下方。長說明用資訊圖示或提示工具 | 原文 | data-entry |
| 短文字用單行輸入，長篇用文字區域 | 原文 | data-entry |
| 單選：選項多於 2 個，一般少於 5 個 | 原文 | data-entry |
| 下拉：選項多於 5 項時用，選項按邏輯排序 | 原文 | data-entry |
| 開關：切換即生效，不搭配操作按鈕 | 原文 | data-entry |
| 複選框一般用於狀態標記，需配合提交 | 原文 | data-entry |
| 檔案上傳必須標明檔案大小與格式，並有明確進度 | 原文 | data-entry |
| 縮圖上傳達到張數上限後，上傳按鈕消失 | 原文 | data-entry |
| 設定頁每頁只選一種模式：即時生效，或提交生效（設定項互相關聯時用後者） | 原文 | research-form |
| 設定項少於 7 項不分組。7 到 15 項建議分組。多於 15 項建議用頁簽分組 | 原文 | research-form |
| 可編輯列表：≤3 項用動態增減（欄位不需獨立標題）。2 到 5 項用可編輯表格。6 到 8 項用折疊面板。多於 8 項用抽屜 | 原文 | research-form |

### 3.4 結果頁與異常頁

來源：[research-result](https://ant.design/docs/spec/research-result-cn)、[research-exception](https://ant.design/docs/spec/research-exception-cn)、[research-empty](https://ant.design/docs/spec/research-empty-cn)。

| 規則 | 標示 |
| --- | --- |
| 結果頁慎用。只在吸引注意度強、資訊量大、頁面永久停留的情境用 | 原文 |
| 結果頁內容由上而下：結果回饋、結果解釋（選用）、建議操作、補充資訊（選用） | 原文 |
| 標題格式：「物件加動作加結果或狀態」，或「動作加結果或狀態」 | 原文 |
| 操作引導不超過 2 項 | 原文 |
| 成功時建議 3 到 5 秒後自動跳轉，並在主按鈕上告知 | 原文 |
| 校驗在表單內完成，結果頁只放提交後的結果 | 原文 |
| 異常頁由四個元素組成：配圖、錯誤碼或問題、描述、建議操作 | 原文 |
| 設計頁面要涵蓋 5 種狀態：理想、部分、載入（Spin 或 Skeleton）、錯誤、空 | 原文 |
| 空狀態必須說明原因，並提供建議操作 | 原文 |
| 空狀態分三種：新手引導（狀態提示、說明、建議操作）、完成或清空（只需圖形或提示）、無資料（圖形、提示、可選的建議操作） | 原文 |
| 載入失敗時顯示異常頁，通常結合重試 | 原文 |

### 3.5 工作台

來源：[research-workbench](https://ant.design/docs/spec/research-workbench-cn)。

| 規則 | 標示 |
| --- | --- |
| 工作台含：使用說明、核心資料、快捷入口、待辦、關注、營運模組 | 原文 |
| 只放與日常工作相關的模組，總數 5 到 9 個 | 原文 |
| 最常用的內容放首屏 | 原文 |
| 依角色提供不同視圖 | 原文 |
| 區塊排列依使用頻率：最常用占左上大區，次常用在右上，較少用在首屏線之下的左側，偶爾用在其右 | 歸納（圖） |
| 導覽分兩種：已知功能直接取用，以及任務導向的發現式導覽 | 原文 |
| 新手引導：說明平台用途並引導開始工作。複雜物件提供 Demo 預覽入口 | 原文 |

### 3.6 資料可視化頁

來源：[visualization-page](https://ant.design/docs/spec/visualization-page-cn)。

| 規則 | 標示 |
| --- | --- |
| 版面由上到下、由左到右，順序是概覽、聚焦過濾、按需看詳情 | 原文 |
| 最重要的視圖與指標放頁面頂部或左上方 | 原文 |
| 一屏突出核心指標，總模組數 5 到 9 個 | 原文 |
| 高度概括的資料用指標卡加數值，比圖表直接 | 原文 |
| 提供篩選與過濾，讓使用者看全局也能看細節 | 原文 |
| 一張卡片放一個主題。或把高度相關的資料放一張卡片，用通欄分隔線區隔 | 原文 |
| 資訊粒度由大到小：指標卡與排行榜、圖表、文字明細 | 原文 |
| 指標重要性均等用左圖版型。要強調主題用右圖版型 | 原文 |
| 必要時對指標定義作解釋，並選用正確圖表類型 | 原文 |

## 4. 設計原則 10 頁

| 原則 | 能檢查的規則 | 標示 | 來源 |
| --- | --- | --- | --- |
| 親密性 | 關聯越高，距離越近。縱向間距用 8、16、24px 三級 | 原文 | [proximity](https://ant.design/docs/spec/proximity-cn) |
| 親密性 | 三級不夠時，用公式 y = 8 + 8n（n ≥ 0），或加分隔線拉開層次 | 原文 | proximity |
| 親密性 | 橫向用 24 欄柵格。元件內部元素的橫向間距也要有差異 | 原文 | proximity |
| 對齊 | 標題與正文左對齊，用同一個視覺起點。除非刻意強調差異 | 原文 | [alignment](https://ant.design/docs/spec/alignment-cn) |
| 對齊 | 欄位短而散時，定一個統一的視覺起點 | 原文 | alignment |
| 對齊 | 數值取相同有效位數並右對齊 | 原文 | alignment |
| 對比 | 一個操作區只強調最重要或最高頻的一項。也可以弱化其他項 | 原文 | [contrast](https://ant.design/docs/spec/contrast-cn) |
| 對比 | 需要使用者慎重決策時（例如通過或駁回），兩個都用次按鈕，系統保持中立 | 原文 | contrast |
| 對比 | 對比要強烈，不要畏縮 | 原文 | contrast |
| 對比 | 用排版、字體、大小區分總分關係。用顏色點與懸停效果區分狀態 | 原文 | contrast |
| 重複 | 相同元素在整個介面重複，如線框、顏色、格式、空間關係，降低學習成本 | 原文 | [repetition](https://ant.design/docs/spec/repetition-cn) |
| 直截了當 | 就地編輯，不為了編輯而開另一頁 | 原文 | [direct](https://ant.design/docs/spec/direct-cn) |
| 直截了當 | 易讀性優先用單擊編輯。同時要突出可編輯用文字連結或圖示編輯 | 原文 | direct |
| 直截了當 | 表格內切換編輯模式時，每一欄不得跳動 | 原文 | direct |
| 直截了當 | 拖放只限一個維度（上下或左右），可放置區要有藍色描邊 | 原文 | direct |
| 足不出戶 | 能在本頁解決的事不跳頁，避免變化盲視 | 原文 | [stay](https://ant.design/docs/spec/stay-cn) |
| 足不出戶 | 避免濫用 Modal 做二次確認。刪除後提供撤銷，約 1 分鐘或下一個操作後消失 | 原文 | stay |
| 足不出戶 | 不可撤銷的操作，用 Popconfirm 就地確認 | 原文 | stay |
| 足不出戶 | 懸停啟動的詳情層，移入延遲約 0.5 秒，移出立刻關閉 | 原文 | stay |
| 足不出戶 | 覆蓋層只放少量欄位的輸入。流程用漸進式展現，或彈窗內加步驟條 | 原文 | stay |
| 簡化交互 | 重要操作實時可見。次要或會干擾閱讀的操作，懸停才顯示 | 原文 | [lightweight](https://ant.design/docs/spec/lightweight-cn) |
| 簡化交互 | 只在特定模式出現的操作，用開關顯示 | 原文 | lightweight |
| 簡化交互 | 表格文字連結的點擊熱區設為整個儲存格 | 原文 | lightweight |
| 簡化交互 | 要增強按鈕響應，擴大熱區，不放大按鈕外形 | 原文 | lightweight |
| 提供邀請 | 拖放、行內編輯、上下文工具等富互動，必須提供可被發現的提示 | 原文 | [invitation](https://ant.design/docs/spec/invitation-cn) |
| 提供邀請 | 漫遊導覽要簡單、可退出、可重啟，內容簡短且與功能相關 | 原文 | invitation |
| 提供邀請 | 懸停時，可點部分變成連結樣式，或出現動作按鈕 | 原文 | invitation |
| 巧用過渡 | 新增、更改的列，用高亮或黃底標示，數秒後消失 | 原文 | [transition](https://ant.design/docs/spec/transition-cn) |
| 巧用過渡 | 視圖切換時用滑入滑出、傳送帶、折疊視窗保持上下文 | 原文 | transition |
| 即時反應 | 操作後立刻回饋。輸入量級與重要性越高，回饋越大 | 原文 | [reaction](https://ant.design/docs/spec/reaction-cn) |
| 即時反應 | 進度指示分四種：按鈕、表格、富列表、頁面載入。依量級與重要性選用 | 原文 | reaction |
| 即時反應 | 即時預覽（例如密碼強度）可在提交前防止錯誤 | 原文 | reaction |
| 即時反應 | 新增的列表項高亮數秒後恢復 | 原文 | reaction |

## 5. 全域規則

### 5.1 佈局

來源：[layout](https://ant.design/docs/spec/layout-cn)。

| 規則 | 標示 |
| --- | --- |
| 畫板寬度統一為 1440 | 原文 |
| 主流解析度是 1920、1440、1366，個別系統有 1280 | 原文 |
| 左右佈局：左側導覽固定，右側工作區動態縮放 | 原文 |
| 上下佈局：先定義左右留白的最小值，到限值後再縮放中間內容 | 原文 |
| 網格基數是 8。柵格是 24 欄，Gutter 固定，Column 隨寬度縮放 | 原文 |
| 區塊定義從 column 開始，到 column 結束。保持偶數思維 | 原文 |
| 模度（常用尺寸數列）以 8 的倍數為主，是啟發而非限制 | 原文 |

### 5.2 導覽

來源：[research-navigation](https://ant.design/docs/spec/research-navigation-cn)（新）、[navigation](https://ant.design/docs/spec/navigation-cn)（舊）。專案已有 `docs/research/antd-dashboard-guidance.md` 整理側欄佈局，這裡只列規則。

| 規則 | 標示 | 來源 |
| --- | --- | --- |
| 資訊架構盡量淺、平、寬 | 原文 | research-navigation |
| 側欄導覽：選單多於 6 項時用，層級 1 到 3 層。企業級產品建議用 | 原文 | research-navigation |
| 頂部導覽：2 到 7 項，層級 1 到 2 層。超過 2 層用彈出式導覽 | 原文 | research-navigation |
| 頂部導覽標題長度 4 到 15 字元，中文 2 到 6 字 | 原文 | navigation（舊） |
| 麵包屑：少於三層不需顯示。顯示時保持三層內，最多不宜超過五層 | 原文 | research-navigation、navigation |
| 有麵包屑時，標題預設不放返回按鈕。返回按鈕用在隱藏全站導覽的子站點 | 原文 | research-navigation |
| 實用工具（搜尋、通知、說明、語言）放右上角。頁面內的操作不得放進去 | 原文 | research-navigation |
| 頁簽分類標題 2 到 6 個中文字，分類要是並列關係 | 原文 | navigation（舊） |
| 步驟條：多於 2 步時用，建議不超過 5 步，每階段文字 12 字元以內 | 原文 | navigation（舊） |
| 頁簽樣式：基本式用於主功能切換。卡片式用於局部。膠囊式用於卡片內切換 | 原文 | navigation（舊） |
| 頁簽有多達多類時，改用豎狀樣式 | 歸納 | navigation（舊） |
| 常見任務的頁面跳轉降到一到兩次 | 原文 | navigation（舊） |
| 頁內導覽要分享時，URL 需加定位標記 | 原文 | research-navigation |
| 分頁：超過 5 頁可提供快速跳頁。簡易樣式用於 10 頁以內 | 原文 | navigation（舊） |

### 5.3 按鈕

來源：[buttons](https://ant.design/docs/spec/buttons-cn)。

| 規則 | 標示 |
| --- | --- |
| 一個按鈕區最多一個主按鈕 | 原文 |
| 不確定用哪種時，次按鈕最安全 | 原文 |
| 文字按鈕用於需大量展示的場景，例如表格操作欄 | 原文 |
| 純圖示按鈕必須有 Tooltip。不要在一個按鈕內放兩個圖示 | 原文 |
| 虛線按鈕用於引導在區域內新增內容 | 原文 |
| 危險按鈕用紅色警示。系統不建議刪除時，可把取消設為主按鈕 | 原文 |
| 一個畫面建議只有一個行動號召按鈕 | 原文 |
| 按鈕區分三種位置：獨立按鈕區、跟隨內容的按鈕區、工具列內的按鈕區（靠右） | 原文 |
| 一個主題有 Header、Body、Footer 三區，按鈕區放在不同區有不同含義 | 原文 |
| 頁腳工具列只用於兩種情境：物件詳情頁的推進動作，和複雜到要分多張卡片的表單 | 原文 |
| 「完成」類動作放 Header 只在特例，例如編輯器 | 原文 |
| 按鈕順序：推薦操作在閱讀起點，折疊內容永遠在最右側 | 原文 |
| 順序邏輯：先問使用者可能要做的，最後才給有風險的操作。返回類按鈕放左側 | 原文 |
| 工具列順序：業務邏輯、視圖控制、其他，最後是溢出。響應式時由右向左折疊 | 原文 |
| 按鈕組：排在一起即可。連在一起的按鈕組會與切換按鈕混淆 | 原文 |
| 無需分組時，不用短豎線分隔 | 原文 |
| 平鋪時優先用間距分組，必要時用分隔線 | 原文 |
| 按鈕文案必須用動詞（下拉按鈕除外），並描述任務結果 | 原文 |
| 主要操作是否定含義時，文案要強調後果 | 原文 |

### 5.4 文案

來源：[copywriting](https://ant.design/docs/spec/copywriting-cn)。專案另有 STE100 規則，以專案規則為先。

| 規則 | 標示 |
| --- | --- |
| 從使用者角度寫，不以「我們」為主體。申訴等場合用「我們」合理 | 原文 |
| 同一事物用同一個詞。同區域語法、語序一致 | 原文 |
| 操作名稱要和目標頁面標題一致 | 原文 |
| 重要資訊放最前或用高亮、留白突顯 | 原文 |
| 失敗文案說明結果與下一步，不只寫「失敗」 | 原文 |
| 用「你」，避免「您」。同一句不混用「你」與「我」 | 原文 |
| 避免「不能」「不要」「請勿」，也避免「絕不」這類極端詞 | 原文 |
| 統計資料用阿拉伯數字 | 原文 |
| 標籤、標題、輸入框下提示、懸停提示、表格內句子，單獨出現時可省略句號 | 原文 |
| 多句或多段文案、文字連結前的句子，需要加標點 | 原文 |
| 感嘆號只在問候或祝賀時用 | 原文 |
| 全形與半形字元搭配時加空格 | 原文 |
| 用語規範：「其他」不用「其它」。「登錄」不用「登陸」。「此」不用「該」。「抱歉」只在系統造成時用 | 原文 |

注意：最後一列是簡體用語規範，不能直接套用到繁體。專案用詞以 `GLOSSARY.md` 為準。

### 5.5 資料錄入

見 3.3 表單頁表中標示「data-entry」的列。另有：

| 規則 | 標示 | 來源 |
| --- | --- | --- |
| 對初級使用者用易懂標籤，對專家用專業術語 | 原文 | [data-entry](https://ant.design/docs/spec/data-entry-cn) |
| 要求敏感資訊（身分證、手機）時，用暗提示說明原因 | 原文 | data-entry |
| 用良好預設值、結構化格式、暗提示，避免讓使用者在空白前猜測 | 原文 | data-entry |
| 滑塊在不要求精準數值時用。要精準時搭配數字輸入框 | 原文 | data-entry |

### 5.6 資料展示

來源：[data-display](https://ant.design/docs/spec/data-display-cn)。

| 規則 | 標示 |
| --- | --- |
| 展示順序依重要等級、操作頻率與關聯程度 | 原文 |
| 要處理極端情況：資料過長、內容為空的初始狀態 | 原文 |
| 表格的時間、狀態、操作欄要詞語完整不換行 | 原文 |
| 表格空儲存格用 `-` | 原文 |
| 卡片按柵格排列，一行建議不超過四個 | 原文 |
| 卡片內資訊過長要截斷 | 原文 |
| 折疊面板用於冗長、無規則的內容。關聯度低時用手風琴（只展開一項） | 原文 |
| 輪播數量 3 到 5 個最佳（只適合展示型區塊） | 原文 |
| 時間軸用於事件流，通常倒序記錄 | 原文 |
| 樹形控制項用於層級資訊 | 原文 |

### 5.7 資料格式

來源：[data-format](https://ant.design/docs/spec/data-format-cn)。

| 規則 | 標示 |
| --- | --- |
| 數值預設用千分位。計量單位預設小寫 | 原文 |
| 表格內數值右對齊。計量單位放表頭，並右對齊 | 原文 |
| 金額格式為「貨幣符號加數字」，例如 `CNY1,123.00` 或 `¥123.00` | 原文 |
| 日期用 `yyyy-mm-dd`。日期範圍用波浪號，前後留空格 | 原文 |
| 時間預設二十四小時制 `HH:mm:ss`。日期與時間之間用空格 | 原文 |
| 相對時間：1 分鐘內「剛剛」，1 小時內「N 分鐘前」，24 小時內「N 小時前」，更久用 `mm-dd HH:mm`，超過一年用 `yyyy-mm-dd HH:mm` | 原文 |
| 脫敏：金額與時間全部脫敏用 `***`。姓名、手機、身分證、地址、信箱、銀行卡各有保留位數規則 | 原文 |
| 無資料用 `--`。載入中用骨架屏 | 原文 |

### 5.8 回饋

來源：[feedback](https://ant.design/docs/spec/feedback-cn)、[research-message-and-feedback](https://ant.design/docs/spec/research-message-and-feedback-cn)。

| 規則 | 標示 |
| --- | --- |
| 回饋要必要、積極、即時。避免過度回饋。簡單且立即看得到效果的操作可省略提示 | 原文 |
| Alert：不阻擋、不自動消失、優先放頂部、使用者可關閉 | 原文 |
| Notification：系統主動推送的重要全域通知，顯示在右上角 | 原文 |
| Badge：重要資訊用數字，不重要用紅點 | 原文 |
| Tooltip 不承載複雜文字與操作。需要連結或按鈕時用 Popover | 原文 |
| 操作超過約 2 秒要給載入狀態。載入較久要提供取消 | 原文 |
| 輸入驗證錯誤文字緊跟欄位，不自動消失，使用者互動後才消失 | 原文 |
| Message 置頂居中，預設 3 秒自動消失，不打斷操作 | 原文 |
| 重要失敗通知改用對話框，避免漏看 | 原文 |
| 對話框用於重要且可操作的資訊，用到時使用者不能做其他操作 | 原文 |
| 成功且留在原頁：輕量用 Message，重要用 Modal。跳轉後：長流程表單結尾用獨占式頁面 | 原文 |
| 失敗：表單校驗用欄位提示，系統錯誤用 Alert，後台程序失敗用 Notification | 原文 |
| 需要審批等活動資訊時，用通知中心 | 原文 |

## 6. 視覺類頁面（摘要）

專案視覺 token 由 `DESIGN.md` 管。這裡只記重點。

| 頁面 | 重點 | 來源 |
| --- | --- | --- |
| 色彩 | 色彩克制，只為資訊傳遞、操作引導、互動回饋。主色取色板第六個色。功能色在整個產品保持一致，不過度自訂。中性色按透明度實作，正文與背景對比達 AAA（7:1 以上） | [colors](https://ant.design/docs/spec/colors-cn)、[font](https://ant.design/docs/spec/font-cn) |
| 字體 | 主字體 14px，行高 22px。字階控制在 3 到 5 種，字重只用 400 與 500。數字用 `tabular-nums` 方便縱向比較 | font |
| 圖示 | 要準確、簡單、有節奏。純圖示按鈕要有 Tooltip。圖示規格偏設計師製作，與頁面佈局無關 | [icon](https://ant.design/docs/spec/icon-cn) |
| 陰影 | 分 0 到 3 層。第 0 層（如輸入框）無陰影。第 1 層懸停（卡片 hover）。第 2 層展開（下拉）。第 3 層高層（對話框）。離地越高陰影越淡、越模糊 | [shadow](https://ant.design/docs/spec/shadow-cn) |
| 暗色 | 長時間暗光或沉浸專注時用。避免強對比，層級關係要與亮色一致 | [dark](https://ant.design/docs/spec/dark-cn) |
| 動效 | 自然、高效、克制。動效要有明確目的，不卡頓。出場比進場快，不排隊逐一出場 | [motion](https://ant.design/docs/spec/motion-cn) |
| 插畫 | 人物不用 Q 版，接近真人頭身比。畫面分前景、中景、背景三層。主要用於空狀態與異常頁 | [illustration](https://ant.design/docs/spec/illustration-cn) |
| 可視化 | 圖表原則：準確、有效、清晰、美。依資料類型選圖：時間類、比較類、分佈類、流程類、占比類 | [visual](https://ant.design/docs/spec/visual-cn) |

其餘 5 頁（`values`、`introduce`、`cases`、`overview`、`research-overview`）是理念、介紹與案例。`values` 的「保持克制」與「如無必要，勿增實體」可當審查總則，其他沒有可檢查的規則。

## 7. 原文自相矛盾或條件重疊

| 項目 | 衝突內容 | 建議處理 |
| --- | --- | --- |
| 空值符號 | `data-display` 寫表格空儲存格用 `-`。`data-format` 寫無資料用 `--` | 專案選一個，全站統一 |
| 訊息消失時間 | `stay` 的撤銷提示最長 1 分鐘消失。`feedback` 的 Message 預設 3 秒 | 兩者是不同情境。撤銷提示不能套用 3 秒 |
| 刪除確認 | `stay` 反對用 Modal 做二次確認，主張撤銷。`data-list` 同時列出直接刪除、二次確認、安全校驗，沒排優先 | 可撤銷用撤銷。不可撤銷用 Popconfirm。破壞性高再加安全校驗 |
| 表單佈局梯度 | `research-form` 說「四種」，內文列出三項。梯度節又列四級（基礎、弱分組、區域內分組、卡片分組），判斷圖只畫三級 | 以四級梯度為準。弱分組視為基礎布局的變形 |
| 標籤位置 | `data-entry` 說標籤預設在左側。`research-form` 引用的研究支持由上到下單欄閱讀，並未指定標籤位置 | 先照 `data-entry`，同系統保持統一 |
| 單欄與同排 | 「一個區域內禁用多欄」與「弱分組可把短而相關的欄位同排」並存 | 同排只限短且相關的欄位，其餘單欄 |
| 單選與下拉的邊界 | 單選「一般少於 5 個」。下拉「多於 5 項」。剛好 5 項沒有規定 | 自行定：5 項用單選，6 項以上用下拉 |
| 可編輯列表範圍 | 動態增減 ≤3，可編輯表格 2 到 5，折疊 6 到 8，抽屜 >8。2 到 3 項重疊 | 2 到 3 項且不需獨立標題用動態增減，否則用表格 |
| 頂部與側欄導覽邊界 | 側欄「多於 6 項」，頂部「2 到 7 項」。6 到 7 項兩者都合 | 後台一律用側欄（原文推薦企業級產品） |
| 導覽層級 | 舊版 `navigation` 說側欄類目數量不限。新版 `research-navigation` 限制 1 到 3 層 | 以新版為準（舊版標 skip） |
| 麵包屑 | 舊版：顯示三級內，最多不超過五級，盡量不用。新版：少於三層不顯示 | 兩者相容：少於三層不顯示，顯示時不超過三層 |
| 主按鈕數量與慎重決策 | 「一個按鈕區一個主按鈕」與「慎重決策時兩個都用次按鈕」 | 後者是例外，主按鈕數量為 0 |
| 頁腳工具列 | `buttons` 不推薦頁腳工具列，僅限兩種情境。`research-form` 的卡片分組版型圖含頁腳操作列 | 卡片分組表單屬第二種情境，不衝突 |
| 折疊與平鋪 | 詳情頁原則是不要大量折疊，內容元件卻包含折疊面板 | 折疊面板只用於長而不相關的區塊 |
| 詳情頁頁簽 | 頁簽「最頂層組織」，同時 `navigation` 要求頁簽分類並列 | 頁簽內容必須是並列關係，如版本、意圖、階段 |
| 模組數量 | 工作台與可視化頁都寫 5 到 9 個。詳情與列表沒有數量上限 | 5 到 9 只適用於這兩類頁面 |

## 8. 哪些規則能用程式檢查

「可程式檢查」指能用 DOM 查詢、ESLint 或腳本在原始碼或渲染後頁面判定。

### 8.1 可程式檢查

| 檢查項 | 規則 | 做法 |
| --- | --- | --- |
| 主按鈕數量 | 一個按鈕區最多一個 | 數同一容器內 `.ant-btn-primary`。例外：決策型畫面為 0 |
| 純圖示按鈕 | 必須有 Tooltip | 掃無文字的 `Button`，檢查 `Tooltip` 或 `aria-label` |
| 單按鈕雙圖示 | 禁止 | 檢查 Button 內圖示數量 |
| 卡片巢狀層數 | 一張卡片一個主題，避免卡片中再放卡片 | 數 `.ant-card` 的祖先中 `.ant-card` 數量 |
| 卡片每行數量 | 不超過四個 | 數同一排卡片，或檢查 `Col` 的 span 是否小於 6 |
| 卡片標題 | 卡片分組表單，每張有大標題 | 檢查 `Card` 的 `title` |
| 模組數量 | 工作台與可視化頁，一屏 5 到 9 個 | 數頁面最上層區塊 |
| 步驟條 | 不超過 5 步，標題 12 字元內 | 數 `Steps` 的 `items` |
| 頁簽標題 | 2 到 6 個中文字 | 檢查 `Tabs` items 的 label 長度 |
| 側欄層級 | 1 到 3 層。選單多於 6 項才用側欄 | 檢查 `Menu` items 巢狀深度 |
| 麵包屑層級 | 少於三層不顯示，顯示時不超過三層 | 檢查 `Breadcrumb` items 長度 |
| 單選選項數 | 多於 2、少於 5 | 數 `Radio.Group` options |
| 下拉選項數 | 多於 5 項才用 | 數 `Select` options |
| 設定項分組 | 少於 7 不分，7 到 15 分組，多於 15 用頁簽 | 數 Form.Item 數量，對照結構 |
| 可編輯列表 | 依項數選元件 | 對照 2.5 表格與 3.3 |
| 結果頁操作數 | 不超過 2 項 | 數結果頁 `extra` 內按鈕 |
| 結果頁自動跳轉 | 3 到 5 秒 | 檢查計時器常數 |
| 間距 | 縱向 8、16、24，或 8 的倍數 | 掃樣式的 margin、padding、gap 是否為 8 的倍數 |
| 字階 | 一個系統 3 到 5 種 | 統計 `font-size` 的不同值 |
| 字重 | 多數情況只用 400 與 500 | 統計 `font-weight` 的不同值 |
| 數值欄 | 右對齊、相同有效位數 | 檢查數值欄 `align="right"` 與 `tabular-nums` |
| 空值符號 | 全站統一 `-` 或 `--` | 以 regex 掃空儲存格渲染 |
| 日期格式 | `yyyy-mm-dd HH:mm:ss`，波浪號前後有空格 | 以 regex 掃渲染文字 |
| 金額格式 | 千分位，貨幣符號加數字 | 以 regex 掃渲染文字 |
| 分頁器 | 不足一頁時不顯示 | 檢查 `Pagination` 與資料筆數 |
| Modal 二次確認 | 避免濫用 | 以 grep 掃 `Modal.confirm` 數量，再人工分類 |
| Message 時長 | 預設 3 秒。撤銷提示不用 3 秒 | 掃 `message.*` 的 duration |
| 載入狀態 | 超過約 2 秒要有載入狀態 | 掃資料請求處是否有 loading |
| 欄位預填廢話 | 不寫「請輸入姓名」 | 以 regex 比對 placeholder 與 label |
| 文案用字 | 不用「您」、「不能」、「請勿」、「絕不」 | 以 grep 掃字串（專案用語以 STE100 為準） |
| 按鈕文案 | 必須是動詞 | 以詞表比對，誤判率高，需人工複核 |
| 必須有的狀態 | 載入、錯誤、空、部分 | 檢查頁面元件是否處理四種狀態 |
| 頁面區塊順序 | 列表頁：工具列、搜尋與統計、列表、分頁 | 比對 DOM 順序 |

### 8.2 只能人看

| 檢查項 | 為什麼 |
| --- | --- |
| 資訊的複雜度與關聯度判斷是否正確 | 需要懂業務語意，程式無法判斷哪些欄位「相關」 |
| 卡片是否「只放一個主題」 | 主題是語意概念 |
| 相關內容是否靠近、不相關是否拉開 | 需要看實際畫面的視覺分組。只能用間距數值做粗略代理 |
| 主要動作是否是使用者最高頻的操作 | 需要業務判斷 |
| 同一事物用語是否一致 | 需要領域詞表。可部分用 `GLOSSARY.md` 做詞比對 |
| 失敗文案是否說明結果與下一步 | 語意判斷 |
| 空狀態的提示是否說明原因 | 語意判斷 |
| 工作台區塊是否依使用頻率排列 | 需要使用資料 |
| 對比是否「夠強烈」 | 感受判斷，只能用對比度當下限 |
| 就地編輯的可發現性（邀請） | 需要實際操作 |
| 一頁整體是否「看起來亂塞」 | 以上多項的綜合 |

## 9. 最能解釋「頁面像亂塞」的 5 條規則

| # | 規則 | 為什麼 | 章節 |
| --- | --- | --- | --- |
| 1 | 依複雜度與關聯度選拆分手段：強相關單卡片，中等多卡片，弱相關頁簽 | 把弱相關資訊平鋪在同一張卡片，是亂塞的主因 | 2.1、2.2 |
| 2 | 縱向間距 8、16、24 三級，關聯越高越近 | 所有區塊間距相同，就看不出分組 | 4（親密性） |
| 3 | 一個按鈕區最多一個主按鈕，按鈕區位置固定在 Header、Footer 或工具列右側 | 多個主按鈕與散落的動作，使人找不到主要動作 | 5.3 |
| 4 | 一屏 5 到 9 個模組，一張卡片一個主題，卡片每行不超過四個 | 超過數量就是資訊過載 | 3.5、3.6、5.6 |
| 5 | 表單一個區域內禁用多欄，卡片分組必須每張有大標題，設定項 7 到 15 項才分組 | 表單多欄混排與缺標題的分組，是後台最常見的亂象 | 3.3 |

## 10. 未驗證事項與限制

- 網站版連結由檔名推得，只對 5 頁測過回應（301 轉址），沒有逐頁確認落點。
- 6 張圖片已讀：詳情頁選模板圖、區隔方式圖、內容元件圖、表單判斷圖、列表佈局圖、工作台頻次圖。其他約 200 張圖（導覽、反饋、按鈕範例、各頁範例）沒有讀，只依 alt 與說明文字。
- 模型圖只有色階與三個範例標籤，沒有數字門檻。複雜度與關聯度的分界線是歸納，不是原文數值。
- 設計準則為簡體中文原文，用語規範（登錄、其他、該等）不能直接套到繁體。
- 本文沒有對照專案現有頁面，也沒有跑任何程式。8.1 的檢查做法是建議，尚未實作。
- `antd-dashboard-guidance.md` 已涵蓋側欄與 Layout 元件用法。本文不重複該部分。
