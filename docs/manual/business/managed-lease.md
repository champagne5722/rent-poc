---
description: "委託生效後，替屋主擬租賃合約並送簽，合約生效後處理入住點交。"
---

# 替屋主出租房子

你在[委託範圍](../reference/terms.md)內替屋主擬[租賃合約](../reference/terms.md)並[送簽](../reference/terms.md)。[出租人](../reference/terms.md)是屋主，你不代屋主簽署。合約生效後，你就能處理入住[點交](../reference/terms.md)。

適用：代管業者

## 開始前

* 一份生效中的[委託管理合約](../reference/terms.md)，委託標的涵蓋這間房子。沒有時，見[接受屋主的委託](mandate.md)。
* 一位[可簽章](../reference/terms.md)的[專任管理人員](../reference/terms.md)，簽[點交證明](../reference/terms.md)時用。沒有時，見[設定組織、成員與證書](start.md)。
* 委託範圍含「點交」。新的委託管理合約固定含「點交」與「修繕」。
* 房子有[共有人](../reference/terms.md)時，[送簽](../reference/terms.md)前必須備齊[共有人同意書](../reference/terms.md)。

## 誰跟誰簽約

![代管業者受屋主委託管理，屋主與承租人簽租賃合約](../assets/diagrams/rel-managed-biz.svg)

## 路線圖

![出租的路線圖：承租人先簽，屋主後簽，屋主簽署入住點交證明](../assets/diagrams/flow-managed-lease.svg)

## 步驟

{% stepper %}
{% step %}
### 建立租賃案件

進入「物件」，使用[建立案件](../cases/create.md)。

簽署順序是[承租人](../reference/terms.md)、出租人。
{% endstep %}
{% step %}
### 擬約並交付合約全文

建立案件後，在建約精靈使用[建立合約與審閱期](../contracts/drafting.md)，擬租賃合約並記錄[交付日](../reference/terms.md)。

租賃合約的[審閱期](../reference/terms.md)，是交付日之後至少三個[曆日](../reference/terms.md)，交付日不算。規則見[一份合約從開始到結束](../overview/lifecycle.md)。
{% endstep %}
{% step %}
### 審閱期滿後送簽

從「案件」打開合約，使用[線上簽署](../nodes/signing-online.md)。審閱期滿，你就能線上送簽。選紙本簽署時，見[紙本簽署](../nodes/signing-paper.md)。

承租人先簽，屋主後簽，時間不固定。簽署進度沒有[站內通知](../reference/terms.md)。這時你能進入「案件」，使用[查看案件與進度](../cases/progress.md)查看進度。承租人怎麼簽，見[簽署租賃合約](../tenant/signing.md)。屋主怎麼簽，見[委託代管業者出租房子](../owner/managed.md)。
{% endstep %}
{% step %}
### 建立並送出入住點交

進入「案件」，使用[點交與點交證明](../nodes/handover.md)。租賃合約生效後，建立入住點交並送出。

承租人確認的時間不固定。送出時，承租人會收到 email。承租人標示不同意時，你會收到站內通知，看法見[查看通知](../modules/notifications.md)。送出 7 天後承租人還沒確認，你也會收到站內通知。這時你能在案件頁查看點交的狀態。承租人怎麼確認，見[處理入住、報修與退租](../tenant/tenancy.md)。
{% endstep %}
{% step %}
### 產出入住點交證明並送簽

進入「案件」，使用[點交與點交證明](../nodes/handover.md)。承租人確認後，產出點交證明並送簽，選一位專任管理人員。順序是承租人、屋主、專任管理人員。

簽署的時間不固定。這時你能在案件頁查看進度。證明完成後，租期中的事務見[處理租期中到退租的事務](tenancy.md)。
{% endstep %}
{% endstepper %}

## 卡住時怎麼辦

* 建案被擋下，原因是沒有涵蓋這間房子的有效委託。你先完成[接受屋主的委託](mandate.md)。
* 送簽被擋下，原因是共有人的同意未達門檻。屋主補上同意書後，你就能送簽。
* 送簽被擋下，原因是審閱期還沒滿。畫面會寫最早能送簽的日期。你等到[可簽日](../reference/terms.md)，或改用紙本簽署。
* 畫面顯示「這位屋主沒有帳號，請改用紙本簽署」。你改選紙本簽署。
* 委託已終止或到期。你的寫入全部被擋下，見[處理租期中到退租的事務](tenancy.md)。

各種被擋下的情況，見[被系統擋下時怎麼辦](../reference/troubleshooting.md)。找不到答案時，聯絡平台客服，方式見[聯絡客服](../reference/contact.md)。

## 下一步

入住點交證明完成後，進入租期中。

<table data-view="cards"><thead><tr><th></th><th></th><th data-hidden data-card-target data-type="content-ref"></th></tr></thead><tbody><tr><td><strong>處理租期中到退租的事務</strong></td><td>處理修繕、退租點交與結案</td><td><a href="tenancy.md">tenancy.md</a></td></tr></tbody></table>

## 相關文章

* [我是代管或包租業者](README.md)
* [接受屋主的委託](mandate.md)
* [一份合約從開始到結束](../overview/lifecycle.md)
* [名詞表](../reference/terms.md)
* [聯絡客服](../reference/contact.md)
