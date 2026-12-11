# minamisoma-vet

南相馬アニマルクリニック（https://www.minamisoma-vet.com/）のホームページで使う画像と動画の置き場です。
画像の著作権は南相馬アニマルクリニック 上手健太郎に帰属します。無断転載を禁じます。

- img/ : ホームページで使う画像と動画
- jimdo/ : Jimdo に貼るHTML（head.html＝ヘッダー編集、widget-top.html＝トップ上のウィジェット、widget-main.html＝トップ下のウィジェット）
- reserve/ : Web予約（rsv.js・rsv.css＝予約の画面、apps-script/Code.gs＝Googleスプレッドシートに保存してメールで知らせる仕組み、test/＝仕組みの試験）
- chat/ : 症状の相談チャット（VetDict を使う。vdchat.js・vdchat.css）

## 試験の動かし方

```
node reserve/test/test_code_gs.js   # 予約の仕組みの試験（12本）
python3 reserve/build_preview.py    # 試し表示のページを作る
```
