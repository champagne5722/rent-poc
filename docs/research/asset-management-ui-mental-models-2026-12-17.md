# 競品調研：資產管理的介面與使用者心智模型（2026-12-17）

## 結論

1. 競品把「流動」放進介面的方式只有四種：動作、時間軸、工作區、清冊。
2. 沒有一家同時做好「以資產為主」和「以流動為主」兩個入口。
3. 建議兩個入口都做，資料是同一份：屋主從資產進，經理人從案件進。

本文只談介面。資產管理的定義、資產分類與流動，以 ADR-0092、ADR-0103、ADR-0094 為準。租賃與簽約的競品做法見 [資產管理與簽約系統競品調研](competitors-asset-and-signing-2026-12-17.md)。

## 1. 四種模型

| 編號 | 模型 | 代表產品 | 流動放在哪 | 使用者一眼看到什麼 |
| -- | -- | -- | -- | -- |
| 1 | 清冊 | Kubera | 沒有流動，只有資產列與合計 | 有什麼、值多少 |
| 2 | 動作 | Asset Panda | 資產列上的動詞：指派、借出、歸還、盤點、移轉位置、記錄維護、送修、報廢 | 每件資產現在在誰手上 |
| 3 | 時間軸 | RentRedi | 單位詳情的 Leases 分頁（競品用詞），依目前、即將開始、已過期分組 | 一件資產的流動前後 |
| 4 | 工作區 | dotloop | 每筆交易自成一個項目，有頂層列表，用物件地址當名稱 | 每筆交易走到哪 |

台灣的 JGB 與 Bananas 把合約做成和物件平行的側欄模組，依階段分類（以下為競品畫面原文。JGB：待發送、待租客簽回、待管理者簽名、執行中、歷史；Bananas：出租中、續約中、封存）。

## 2. 首頁的主角

| 編號 | 產品 | 主角 | 首頁 | 來源 |
| -- | -- | -- | -- | -- |
| 1 | Kubera | 淨值 | 最上方一個總數，下面是分頁的資產清單，每段有小計 | [官網](https://www.kubera.com/)、[說明中心](https://help.kubera.com/article/5-add-assets-kubera)的截圖 |
| 2 | Baselane | 錢 | 物件列表上看每間的租金入帳、綁定帳戶、今年現金流 | [說明中心](https://support.baselane.com/hc/en-us/articles/25483576699035-How-do-I-add-a-new-property)的 Properties 頁說明 |
| 3 | RentRedi | 物件 | 側欄依工作分：儀表板、物件與單位、收款、承租人、維修、招租與簽約 | [說明中心](https://help.rentredi.com/en/articles/16349946-using-the-leases-tab)的分類目錄（以說明文件的分類推論，不是首頁截圖） |
| 4 | dotloop | 交易 | 頂部五個入口：儀表板、交易、待辦、聯絡人、範本 | [官方部落格](https://www.dotloop.com/blog/2018/04/responsive-my-loops-update-2/)的截圖 |
| 5 | Asset Panda | 資產與動作 | 頂部列出使用者自建的群組：資產、員工、建築、房間、工單 | [About Groups](https://help.assetpanda.com/Groups.html)的截圖 |
| 6 | HomeZada | 一個家 | 清冊、維護、裝修、財務、文件；清冊依房間分，物品可搬到別的房間或別的家 | [官網功能頁](https://homezada.com/homeowners)、[官方部落格](https://zen.homezada.com/2017/07/14/homezada-tip-move-item-one-space-another/) |

## 3. 狀態的呈現

| 編號 | 產品 | 位置 | 呈現 |
| -- | -- | -- | -- |
| 1 | Asset Panda | 資產列表的狀態欄 | 最後一個動作的結果，例如借出中 |
| 2 | RentRedi | 單位的 Leases 分頁 | 彩色標籤：目前、即將開始、已過期 |
| 3 | dotloop | 交易卡片 | 狀態文字加成交進度圓環，價格隨狀態從刊登價換成成交價 |
| 4 | Kubera | 無 | 只有價值與成本 |

## 4. 建議做法

| 編號 | 做法 | 借誰的 | 對應的決定 |
| -- | -- | -- | -- |
| 1 | 資產總覽用清冊：分類成段，每段小計，最上方總數 | Kubera | ADR-0092 決議 10、11 |
| 2 | 資產列表加「目前的流動」欄，例如出租中、委託管理中 | Asset Panda | ADR-0103 決議 2 |
| 3 | 資產列的動作選單列出能發起的流動 | Asset Panda | ADR-0103 決議 2 |
| 4 | 資產詳情放「案件」分頁，所有流動依進行中、即將開始、已結束排成時間軸 | RentRedi | ADR-0094 |
| 5 | 案件另有頂層列表，卡片用資產名稱當標題，並列類型、狀態、到簽約的進度 | dotloop | ADR-0112 |
| 6 | 動產用位置分層，可搬到別的空間或物件 | HomeZada | ADR-0092 決議 6 |

不建議：把合約做成和資產平行的獨立模組。使用者要在兩處對照同一件資產，也看不出一件資產的流動前後。

以上依公開說明文件判斷介面，使用者實際怎麼用、兩個入口的分工是否符合屋主與經理人的習慣，待訪談驗證。

## 來源

- Kubera：[How do I add assets to Kubera?](https://help.kubera.com/article/5-add-assets-kubera)、[How do I organize my assets in Kubera?](https://help.kubera.com/article/78-how-do-i-organize-my-assets-in-kubera)
- Asset Panda：[Group Actions and Returns](https://help.assetpanda.com/Group_Actions_and_Returns.html)、[About Groups](https://help.assetpanda.com/Groups.html)
- RentRedi：[Using the Leases Tab](https://help.rentredi.com/en/articles/16349946-using-the-leases-tab)（2026-08-12）
- dotloop：[My Loops: List View](https://www.dotloop.com/blog/2018/04/responsive-my-loops-update-2/)、[Workflows](https://www.dotloop.com/blog/2021/02/streamline-real-estate-compliance/)
- Baselane：[How do I add a new property](https://support.baselane.com/hc/en-us/articles/25483576699035-How-do-I-add-a-new-property)
- HomeZada：[Move an Item From One Space to Another](https://zen.homezada.com/2017/07/14/homezada-tip-move-item-one-space-another/)
- JGB：`docs/research/jgb-competitor-and-official-contract.md`（實際登入的操作紀錄）
- Bananas：[線上簽約](https://www.bananas.com.tw/features/online-contracts)

截圖不放進 repo，放在專案共用資料夾 `research/ui-competitors/`。
