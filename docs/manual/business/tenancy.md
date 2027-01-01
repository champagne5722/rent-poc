---
description: "合約生效後，主辦入住點交、修繕與退租，直到結案。"
---

# 處理租期中到退租的事務

合約生效後，你是[主辦組織](../reference/terms.md)，主辦入住[點交](../reference/terms.md)、租期中的修繕與退租，直到結案。

適用：代管業者、包租業者

## 開始前

* 一個狀態是「生效中」的租賃案件、轉租案件或包租案件。沒有時，先完成簽約。租賃案件見[替屋主出租房子](managed-lease.md)。轉租案件見[把房子轉租給承租人](sublease.md)。包租案件見[向屋主包租房子](master-lease.md)。
* 你的角色是管理員或業務人員。唯讀成員只能查看。
* 代管案件的[委託範圍](../reference/terms.md)含「點交」與「修繕」。範圍不含時，你不能建立點交，修繕只能記錄「已轉知屋主」。

## 路線圖

![主辦組織送出入住點交，承租人確認，租期中處理報修，退租點交完成後結算並結案](../assets/diagrams/flow-after-letting.svg)

## 步驟

{% stepper %}
{% step %}
### 查看案件與進度

進入「案件」，使用[查看案件與進度](../cases/progress.md)，看下一步要做什麼。

包租案件與租賃案件的狀態相同。狀態是生效中、退租中、結算中、已結案。
{% endstep %}
{% step %}
### 建立入住點交並產出點交證明

進入「案件」，使用[點交與點交證明](../nodes/handover.md)。合約生效後，建立入住點交並送出。

[承租人](../reference/terms.md)確認的時間不固定。承租人標示不同意時，你會收到[站內通知](../reference/terms.md)，看法見[查看通知](../modules/notifications.md)。送出 7 天後承租人還沒確認，你也會收到站內通知。這時你能在案件頁看點交的狀態。承租人怎麼確認，見[處理入住、報修與退租](../tenant/tenancy.md)。

承租人確認後，產出[點交證明](../reference/terms.md)並[送簽](../reference/terms.md)。代管案件的順序是承租人、屋主、[專任管理人員](../reference/terms.md)。轉租案件的順序是承租人、專任管理人員、你。包租案件的順序是屋主、專任管理人員、你。簽署的時間不固定，這時你能在案件頁看證明的狀態。屋主簽署的做法，見[處理出租後的點交、修繕與退租](../owner/after-letting.md)。
{% endstep %}
{% step %}
### 登錄並處理修繕

進入「案件」，使用[修繕](../nodes/repair.md)。承租人報修後，你登錄並處理，直到完成。

承租人報修時，你會收到站內通知「有一筆新的報修」。處理的時間平台不判斷。這時你能在案件頁看[修繕紀錄](../reference/terms.md)。委託範圍不含修繕時，你只記錄已轉知屋主。
{% endstep %}
{% step %}
### 發起退租並處理退租點交

進入「案件」，使用[退租、結算與結案](../nodes/move-out-settlement.md)。發起退租，再建立並送出退租點交。

承租人確認的時間不固定。通知與入住點交相同。承租人一直不確認時，依法能先[催告](../reference/terms.md)，期限屆至後視為完成點交。現在的案件頁還沒有按鈕，見[點交與點交證明](../nodes/handover.md#屋主與業者承租人不配合時記催告)。這時你能在案件頁看狀態。

退租點交完成後，產出點交證明並送簽。證明完成，案件才進入結算中。
{% endstep %}
{% step %}
### 記錄結算並結案

進入「案件」，使用[退租、結算與結案](../nodes/move-out-settlement.md)。記錄結算日與備註，案件結案。

押金與款項由你與對方在系統外結算。平台不經手款項，見[系統外要自己處理的事](../reference/not-in-scope.md)。
{% endstep %}
{% endstepper %}

## 卡住時怎麼辦

* 你要終止委託。做法見[查看案件與進度](../cases/progress.md)。案件必須是生效中，只有組織管理員看得到終止委託。
* 委託管理案件的案件屬性沒有「租期」。
* 委託終止或到期後，你的寫入全部被擋下。底下進行中的代管租賃案件，由你或屋主結束案件。
* [包租合約](../reference/terms.md)快到期時，你會收到通知。租期最後一天的 30 日前起，標題是「包租合約即將到期」。最後一天的隔天，標題是「包租合約已到期」。到期後，你不能再建立轉租案件，也不能再送簽[轉租合約](../reference/terms.md)。
* 你遲遲不處理包租案件。包租案件來自已接受的申請，狀態是生效中、退租中或結算中。租期已過而且沒有進行中的轉租案件時，屋主能結束案件。案件進入「已結案」。屋主怎麼做，見[把房子租給包租業者](../owner/master-lease.md)。
* 點交證明簽不成。你記錄證明在系統外完成，見[點交與點交證明](../nodes/handover.md)。

結束案件只記錄案件已結束，不判斷法律效力。找不到答案時，聯絡平台客服，方式見[聯絡客服](../reference/contact.md)。

## 下一步

案件結案後，案件變成唯讀。要再出租時，從物件頁建立新的案件，承租人必須重簽。

<table data-view="cards"><thead><tr><th></th><th></th><th data-hidden data-card-target data-type="content-ref"></th></tr></thead><tbody><tr><td><strong>再出租</strong></td><td>從物件頁建立新的租賃案件</td><td><a href="managed-lease.md">managed-lease.md</a></td></tr></tbody></table>

## 相關文章

* [我是代管或包租業者](README.md)
* [替屋主出租房子](managed-lease.md)
* [把房子轉租給承租人](sublease.md)
* [我的待辦](../modules/workbench.md)
* [名詞表](../reference/terms.md)
* [聯絡客服](../reference/contact.md)
