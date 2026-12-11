# 症状チャットの確かめ（急ぎ度と「考えられること」）

- vignettes.json … 調整に使った41例（正解は実行前に固定）
- vignettes_holdout*.json … 調整に使わない確かめ用。ルールを固定（frozen_rules*.sha）してから書き、1回だけ採点
- raw_*.json … VetDict（https://vetdict.info）の実際の答え（2026-12-12）
- eval_node.js … チャット本体（chat/vdchat.js）の triage 部分をそのまま動かして採点
- score.py … 変更前のルールと比べる

再現: `python3 score.py --holdout`（このフォルダで。node が必要）
