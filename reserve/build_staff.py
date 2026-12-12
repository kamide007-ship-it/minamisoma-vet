"""スタッフ用の管理画面（apps-script/staff.html）を、Code.gs の中に埋め込む。

Apps Script には Code.gs を1つ貼るだけで済むように、画面のHTMLを文字として Code.gs に入れている。
staff.html を直したら、これを動かす。

使い方: python3 reserve/build_staff.py
"""
from pathlib import Path

HERE = Path(__file__).resolve().parent
src = (HERE / "apps-script/staff.html").read_text(encoding="utf-8")
gs_path = HERE / "apps-script/Code.gs"
gs = gs_path.read_text(encoding="utf-8")

A = "// >>> STAFF_HTML"
B = "// <<< STAFF_HTML"
i, j = gs.index(A), gs.index(B)
head_end = gs.index("\n", i) + 1


def q(line: str) -> str:
    return "'" + line.replace("\\", "\\\\").replace("'", "\\'") + "'"


lines = src.rstrip("\n").split("\n")
body = "var STAFF_HTML = [\n" + ",\n".join("  " + q(l) for l in lines) + "\n].join('\\n');\n"
gs_path.write_text(gs[:head_end] + body + gs[j:], encoding="utf-8")
print("embedded", len(lines), "lines,", len(src), "chars")
