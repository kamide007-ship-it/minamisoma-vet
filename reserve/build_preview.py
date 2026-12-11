"""Web予約と症状の相談チャットの「試し表示」ページを作る（通信しない見本の動き）。

使い方: python3 reserve/build_preview.py /出力先フォルダ
  index.html   … 右下に「症状の相談」チャット（見本の答え）
  reserve.html … Web予約（見本の空き状況）
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
out = Path(sys.argv[1] if len(sys.argv) > 1 else "preview")
out.mkdir(parents=True, exist_ok=True)

rsv_css = (ROOT / "reserve/rsv.css").read_text(encoding="utf-8")
rsv_js = (ROOT / "reserve/rsv.js").read_text(encoding="utf-8").replace("</", "<\\/")
chat_css = (ROOT / "chat/vdchat.css").read_text(encoding="utf-8")
chat_js = (ROOT / "chat/vdchat.js").read_text(encoding="utf-8").replace("</", "<\\/")

HEAD = """<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<meta name="claude:search" content="動物病院のホームページに載せる予約申し込みと症状相談チャットの試し表示。チャットで動物と症状を選ぶと急ぎ度と考えられる病気の上位3つが出て、そのまま日時の表から空き枠を選ぶ予約画面へ進める。ホットペッパーのような丸と三角の空き表と4段階の入力。見本の動きで送信はされない。">
<link href="https://fonts.googleapis.com/css2?family=Shippori+Mincho:wght@500;600&family=Zen+Maru+Gothic:wght@400;500;700&display=swap" rel="stylesheet">
<style>
:root{{--mv-ink:#1B2A4A;--mv-text:#33405A;--mv-muted:#5D6B82;--mv-sky:#EAF3FA;--mv-line:#E1EAF2;--mv-accent:#2A6FB0;--mv-accent-d:#1D5590;--mv-pink:#FCEBEE;--mv-red:#C8323C;
--mv-font:'Zen Maru Gothic','Hiragino Maru Gothic ProN',sans-serif;--mv-min:'Shippori Mincho','Hiragino Mincho ProN',serif}}
body{{margin:0;background:#fff;font-family:var(--mv-font);color:var(--mv-text)}}
.pv-bar{{background:#1B2A4A;color:#fff;padding:10px 16px;font-size:14px;display:flex;gap:16px;flex-wrap:wrap;align-items:center}}
.pv-bar a{{color:#fff}}
.pv-main{{padding:16px}}
.pv-hero{{max-width:880px;margin:24px auto;padding:28px;border-radius:18px;background:#EAF3FA}}
.pv-hero h1{{font-family:var(--mv-min);color:#1B2A4A;font-weight:600;margin:0 0 8px}}
{css}
</style></head><body>
<div class="pv-bar"><b>試し表示</b><a href="index.html">トップ（チャット）</a><a href="reserve.html">Web予約</a><span>見本の動きです。送信はされません。</span></div>
"""

index = HEAD.format(title="症状の相談チャット 試し表示", css=chat_css) + """
<main class="pv-main"><section class="pv-hero"><h1>南相馬アニマルクリニック</h1>
<p>右下の「症状の相談」を押してください。動物を選んで、様子を書くか、下のボタンを選びます。</p>
<p>「この内容でWeb予約へ」を押すと、相談の内容を引き継いで予約のページに進みます。</p></section></main>
<script data-api="demo" data-reserve="reserve.html" data-tel="0244-32-1583">
""" + chat_js + "\n</script></body></html>\n"

reserve = HEAD.format(title="Web予約 試し表示", css=rsv_css) + """
<main class="pv-main"><div id="rsv-app" data-api="demo"></div></main>
<script>
""" + rsv_js + "\n</script></body></html>\n"

(out / "index.html").write_text(index, encoding="utf-8")
(out / "reserve.html").write_text(reserve, encoding="utf-8")
print("built", out)
