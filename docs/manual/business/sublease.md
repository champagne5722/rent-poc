---
description: "包租合約生效後，與承租人簽轉租合約，並在簽完後 30 日內通知屋主。"
---

# 把房子轉租給承租人

你把承租的[租賃單位](../reference/terms.md)轉租給[承租人](../reference/terms.md)，簽[轉租合約](../reference/terms.md)。簽完後 30 日內，你必須以書面通知屋主。

適用：包租業者

## 開始前

* 一個生效中的包租案件，[包租合約](../reference/terms.md)已簽完，租期還沒屆滿。沒有時，見[向屋主包租房子](master-lease.md)。
* 包租案件涵蓋這個租賃單位，而且是你組織的案件。
* 一位[可簽章](../reference/terms.md)的[專任管理人員](../reference/terms.md)。沒有時，見[設定組織、成員與證書](start.md)。

## 誰跟誰簽約

![屋主與包租業者簽包租合約，包租業者與承租人簽轉租合約](../assets/diagrams/rel-master-lease-biz.svg)

## 路線圖

![包租業者擬約送簽，承租人、專任管理人員、包租業者依序簽署，簽完後通知屋主](../assets/diagrams/flow-sublease.svg)

## 步驟

{% stepper %}
{% step %}
### 建立轉租案件

進入「物件」，使用[建立案件](../cases/create.md)。

包租案件的租期最後一天仍有效，隔天起無效。入口沒出現時，表示開始前的條件有一項不成立。
{% endstep %}
{% step %}
### 擬約並交付合約全文

建立案件後，在建約精靈使用[建立合約與審閱期](../contracts/drafting.md)，擬轉租合約並記錄[交付日](../reference/terms.md)。

轉租的租期必須在包租合約的租期內。[送簽](../reference/terms.md)前必須填寫[次承租人](../reference/terms.md)的通訊地址。

轉租合約的[審閱期](../reference/terms.md)，是交付日之後至少三個[曆日](../reference/terms.md)，交付日不算。期滿後，你就能線上送簽。規則見[一份合約從開始到結束](../overview/lifecycle.md)。
{% endstep %}
{% step %}
### 審閱期滿後送簽

從「案件」打開合約，使用[線上簽署](../nodes/signing-online.md)。順序是承租人、專任管理人員、你。選紙本簽署時，見[紙本簽署](../nodes/signing-paper.md)。現況確認書與合約同一份文件送簽。

承租人與專任管理人員簽署的時間不固定。簽署進度沒有[站內通知](../reference/terms.md)。這時你能進入「案件」，使用[查看案件與進度](../cases/progress.md)查看進度。承租人怎麼簽，見[簽署租賃合約](../tenant/signing.md)。
{% endstep %}
{% step %}
### 在 30 日內通知屋主

進入「案件」，使用[查看案件與進度](../cases/progress.md)。轉租合約簽完時，平台會排入一封 email 給屋主。

屋主沒有能收的 email 時，你必須另以書面通知屋主，再回案件頁記錄。屋主是[代辦帳號](../reference/terms.md)時，也必須如此。還沒成功通知時，你會收到提醒。提醒的標題見[通知一覽](../reference/notifications.md)。進入「通知」，使用[查看通知](../modules/notifications.md)查看。

屋主收到轉租通知的 email，見[把房子租給包租業者](../owner/master-lease.md)。
{% endstep %}
{% endstepper %}

## 卡住時怎麼辦

* 建案被擋下，原因是沒有有效的包租案件。你先完成[向屋主包租房子](master-lease.md)。
* 畫面顯示「轉租的租賃期間不得超出包租合約的租賃期間」。你把起訖日改到包租租期內。
* 畫面顯示「請輸入次承租人通訊地址」。你補填[次承租人](../reference/terms.md)的通訊地址。
* 包租租期屆滿。你不能再建立轉租案件，也不能再送簽轉租合約。已簽完與簽署中的轉租合約不會被自動終止。
* 屋主沒收到 email。你在案件頁補寄，或另以書面通知屋主再記錄。

各種被擋下的情況，見[被系統擋下時怎麼辦](../reference/troubleshooting.md)。找不到答案時，聯絡平台客服，方式見[聯絡客服](../reference/contact.md)。

## 下一步

轉租合約生效後，案件進入租期中。入住[點交](../reference/terms.md)見[點交與點交證明](../nodes/handover.md)。

<table data-view="cards"><thead><tr><th></th><th></th><th data-hidden data-card-target data-type="content-ref"></th></tr></thead><tbody><tr><td><strong>處理租期中到退租的事務</strong></td><td>主辦入住點交、修繕、退租與結案</td><td><a href="tenancy.md">tenancy.md</a></td></tr></tbody></table>

## 相關文章

* [我是代管或包租業者](README.md)
* [向屋主包租房子](master-lease.md)
* [一份合約從開始到結束](../overview/lifecycle.md)
* [名詞表](../reference/terms.md)
* [聯絡客服](../reference/contact.md)
