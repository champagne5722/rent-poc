---
description: "合約生效後，確認入住與退租的點交，租期中報修，並等案件結案。"
---

# 處理入住、報修與退租

{% hint style="info" %}
承租人用 email 登入是過渡做法，之後改用信裡的連結，還沒上線。見[我是承租人](README.md)。
{% endhint %}

合約生效後，你確認入住[點交](../reference/terms.md)，租期中報修，退租時確認退租點交。案件結案後，你仍能查看紀錄。

適用：承租人

## 開始前

* 一個狀態是「生效中」的案件。沒有時，先完成[簽署租賃合約](signing.md)。
* 你用合約上的[承租人](../reference/terms.md) email 登入，規則見[我是承租人](README.md)。有[共同承租人](../reference/terms.md)時，全部承租人都必須確認點交。

## 路線圖

![承租人確認入住點交，租期中報修，退租時確認退租點交，案件結案](../assets/diagrams/flow-after-letting.svg)

圖中的[點交證明](../reference/terms.md)見步驟 3，屋主簽署的部分只在租賃（代管）案件出現。

## 步驟

{% stepper %}
{% step %}
### 查看案件進度

進入「我的案件」，使用[承租人端：我的案件](../roles/tenant.md)。看案件狀態與合約。[出租人](../reference/terms.md)這時在做什麼，見[處理出租後的點交、修繕與退租](../owner/after-letting.md)。業者的做法，見[處理租期中到退租的事務](../business/tenancy.md)。

合約簽完後，出租人或業者送出入住點交，時間不固定。送出時，平台寄 email 給你，標題是「有一筆入住點交待你確認」。這時你能在「我的案件」看案件狀態與合約。
{% endstep %}
{% step %}
### 確認入住點交

進入「我的案件」，使用[點交與點交證明](../nodes/handover.md)。在「點交」分頁讀內容與照片，沒有問題就確認。

確認後，紀錄不能再修改，你仍能新增[補充紀錄](../reference/terms.md)。不同意時，不要確認，改新增補充紀錄並標示不同意。
{% endstep %}
{% step %}
### 簽署入住點交證明

租賃（[自管](../reference/terms.md)）案件沒有點交證明，確認即完成，請略過這一步。租賃（代管）與轉租案件有。進入「我的案件」，使用[點交與點交證明](../nodes/handover.md)簽署。

出租人產出並[送簽](../reference/terms.md)，時間不固定。送簽後，簽署信寄到你的 email。這時你能在「點交」分頁看證明狀態。入住點交的證明不影響案件狀態。
{% endstep %}
{% step %}
### 報修

進入「我的案件」，使用[修繕](../nodes/repair.md)報修。

出租人或業者處理，時間不固定，平台不判斷期限。報修時，對方會收到通知，你不會收到進度通知。這時你能在「修繕」分頁看狀態：「已報修」「處理中」或「已完成」。
{% endstep %}
{% step %}
### 確認退租點交

承租人不能發起退租。出租人或業者發起退租並送出退租點交，時間不固定。送出時，平台寄 email 給你，標題是「有一筆退租點交待你確認」。

進入「我的案件」，使用[點交與點交證明](../nodes/handover.md)，在「點交」分頁確認。做法與入住點交相同。你一直不確認時，會被記[催告](../reference/terms.md)。所定期限屆至後，點交標記為視為完成。
{% endstep %}
{% step %}
### 簽署退租點交證明

進入「我的案件」，使用[點交與點交證明](../nodes/handover.md)簽署。退租點交證明的適用案件與做法，與步驟 3 的入住點交證明相同。證明完成後，案件才進入結算中。
{% endstep %}
{% step %}
### 等待結算

退租點交確認後，出租人或業者在系統外與你結算押金與款項。時間不固定。平台不經手款項，見[系統外要自己處理的事](../reference/not-in-scope.md)。
{% endstep %}
{% step %}
### 查看結案

進入「我的案件」，使用[退租、結算與結案](../nodes/move-out-settlement.md)。出租人或業者記錄結算後，案件變成「已結案」。你看不到結算紀錄。

結案後，案件變成唯讀。這時你仍能下載已簽合約，也能查看點交與[修繕紀錄](../reference/terms.md)。
{% endstep %}
{% endstepper %}

## 卡住時怎麼辦

* 你不同意點交內容。做法見步驟 2。出租人或業者會收到[站內通知](../reference/terms.md)，通知不含你寫的內容。
* 案件在結算中，你不能再確認點交。你仍能新增補充紀錄。
* 案件不在租賃中，或已結案，你不能報修。見[修繕](../nodes/repair.md)。
* 出租人或業者一直沒有回應報修。平台只記錄，不判斷期限。你能在「修繕」分頁看記錄。

各種被擋下的情況，見[被系統擋下時怎麼辦](../reference/troubleshooting.md)。找不到答案時，聯絡平台客服，方式見[聯絡客服](../reference/contact.md)。

## 下一步

要再租時，出租人或業者必須建立新的案件，你必須重簽。

<table data-view="cards"><thead><tr><th></th><th></th><th data-hidden data-card-target data-type="content-ref"></th></tr></thead><tbody><tr><td><strong>簽署租賃合約</strong></td><td>新案件的合約由你重簽</td><td><a href="signing.md">signing.md</a></td></tr></tbody></table>

## 相關文章

* [我是承租人](README.md)
* [一份合約從開始到結束](../overview/lifecycle.md)
* [名詞表](../reference/terms.md)
* [聯絡客服](../reference/contact.md)
