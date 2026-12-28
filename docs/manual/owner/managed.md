---
description: "把房子交給代管業者出租與管理。"
---

# 委託代管業者出租房子

你把房子交給[代管業者](../reference/terms.md)，由它替你出租，並管理租期中的事務。你仍是[出租人](../reference/terms.md)，[租賃合約](../reference/terms.md)由你簽。

適用：屋主

## 開始前

* 一個通過[核對](../reference/terms.md)的[物件](../reference/terms.md)。沒有時，見[在平台登錄房子](start.md)。登錄的做法見[登錄物件](../property/register.md)。
* 物件底下的[租賃單位](../reference/terms.md)。沒有時，見[切分租賃單位](../property/units.md)。
* 一份代管業者給你的[申請連結](../reference/terms.md)，連結 7 天有效。申請從業者開始，你不能自己發起。沒有連結時，請業者在系統外交給你，交的時間不固定。
* 房子有[共有人](../reference/terms.md)時，[送簽](../reference/terms.md)前必須備齊[共有人同意書](../reference/terms.md)。做法見[出租共有的房子](co-owned.md)。

## 誰跟誰簽約

![屋主與代管業者簽委託管理合約，屋主與承租人簽租賃合約](../assets/diagrams/rel-managed.svg)

租賃合約在[委託管理合約](../reference/terms.md)生效後簽署。

## 第一段：委託管理

![委託管理的路線圖：屋主送出申請，業者擬約送簽，三方簽完後委託生效](../assets/diagrams/flow-mandate.svg)

{% stepper %}
{% step %}
### 開連結並送出申請

進入「申請」，使用[送出委託管理或住宅包租申請](../requests/submit.md)。用業者給你的連結送出申請。

業者的回覆期限見[接受或不接受申請](../requests/review.md)。業者接受時，你會收到[站內通知](../reference/terms.md)「申請已接受」，看法見[查看通知](../modules/notifications.md)。不接受時，通知是「申請未接受」。業者擬好合約時，你會收到「請填寫委託人資料」。業者接受前，你能收回申請。
{% endstep %}
{% step %}
### 補齊委託人資料

收到通知「請填寫委託人資料」後，按通知標題，開啟案件頁。補齊[委託人](../reference/terms.md)資料，做法見[建立合約與審閱期](../contracts/drafting.md)。補齊後，業者就能送簽。

建議儘快補齊委託人資料。
{% endstep %}
{% step %}
### 備齊共有人同意書（房子有共有人時）

進入「物件」，使用[共有物件與共有人同意書](../property/co-ownership.md)上傳同意書。同意書由你自己向其他共有人取得，業者接受申請後就能上傳。

平台人工核對同意書，時間不固定。這時你能在「共有物件與共有人同意書」查看同意書的狀態。核對通過且達到門檻，合約就能送簽。
{% endstep %}
{% step %}
### 審閱合約

業者在系統外把合約全文交給你，並在平台記錄[交付日](../reference/terms.md)，就進入[審閱期](../reference/terms.md)。業者的做法見[建立合約與審閱期](../contracts/drafting.md)。請在審閱期內讀完合約全文。

委託管理合約的審閱期滿，業者就能送簽。審閱期的規則見[一份合約從開始到結束](../overview/lifecycle.md)。

送簽由業者處理，時間不固定。業者必須在期限內送簽，期限見[接受或不接受申請](../requests/review.md)。送簽前，你能進入「案件」，使用[查看案件與進度](../cases/progress.md)查看進度。送簽後，[點點簽](../reference/terms.md)會寄簽署通知給你。
{% endstep %}
{% step %}
### 簽署委託管理合約

你會收到點點簽的簽署通知。開啟通知中的連結，在點點簽的頁面簽署。做法見[線上簽署](../nodes/signing-online.md)。順序是你、[專任管理人員](../reference/terms.md)、業者。業者選紙本簽署時，你簽章後用[確認連結（紙本簽署）](../reference/terms.md)確認。做法見[紙本簽署](../nodes/signing-paper.md)。

專任管理人員與業者簽署的時間不固定。這時你能進入[資產總覽](../modules/asset-overview.md)，在「合約」欄查看合約的狀態。全部簽完，委託管理合約生效。之後業者擬租賃合約並送簽，[承租人](../reference/terms.md)先簽，時間不固定。
{% endstep %}
{% endstepper %}

你不想上線操作時，見[請業者代辦申請](proxy.md)。

## 第二段：出租

![出租的路線圖：承租人先簽，屋主後簽，屋主簽署入住點交證明](../assets/diagrams/flow-managed-lease.svg)

{% stepper %}
{% step %}
### 簽署租賃合約

輪到你時，你會收到點點簽的簽署通知。開啟通知中的連結，在點點簽的頁面簽署。做法見[線上簽署](../nodes/signing-online.md)。你簽完，租賃合約生效。

合約生效後，業者建立入住[點交](../reference/terms.md)，承租人確認，時間不固定。這時你能進入「案件」，使用[查看案件與進度](../cases/progress.md)查看進度。租金與押金由你與對方在系統外收付，平台只記錄，不經手款項。
{% endstep %}
{% step %}
### 簽署入住點交證明

承租人確認入住點交後，業者產出[點交證明](../reference/terms.md)並送簽。進入「案件」，使用[點交與點交證明](../nodes/handover.md)簽署。順序是承租人、你、專任管理人員。

專任管理人員簽署的時間不固定。這時你能進入「案件」，使用[查看案件與進度](../cases/progress.md)查看進度。
{% endstep %}
{% endstepper %}

## 卡住時怎麼辦

* 畫面顯示「連結無效或已失效，請向業者索取新的連結」。你請代管業者重新產生連結。
* 業者逾期沒有接受或送簽，申請失效。你請業者建立新申請，再用新連結送出。
* 你收到「申請未接受」，平台不顯示原因。你需要時，請在系統外向業者詢問。
* 你沒收到簽署通知。你請業者把簽署連結交給你。
* 業者告知「共有人的同意還沒達到門檻，目前無法送簽」。你補上共有人同意書。
* 委託結束後，你要繼續用平台管理。現在你必須在物件上新建租賃案件，再請承租人重簽。之後會改成：原本的租約自動由你接手，承租人不必重簽。你提前終止時當下接手，委託到期時隔天接手。還沒上線。

各種被擋下的情況，見[被系統擋下時怎麼辦](../reference/troubleshooting.md)。找不到答案時，聯絡平台客服，方式見[聯絡客服](../reference/contact.md)。

## 下一步

租賃合約生效後，房子進入出租中。

<table data-view="cards"><thead><tr><th></th><th></th><th data-hidden data-card-target data-type="content-ref"></th></tr></thead><tbody><tr><td><strong>看案件進度</strong></td><td>在案件看合約與案件的狀態</td><td></td></tr><tr><td><strong>處理出租後的點交、修繕與退租</strong></td><td>租期中與退租時要處理的事</td><td><a href="after-letting.md">after-letting.md</a></td></tr></tbody></table>

## 相關文章

* [我是屋主](README.md)
* [在平台登錄房子](start.md)
* [名詞表](../reference/terms.md)
* [聯絡客服](../reference/contact.md)
