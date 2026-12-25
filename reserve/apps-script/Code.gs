/**
 * 南相馬アニマルクリニック Web予約（申し込み）の受け口  — Google Apps Script
 *
 * このファイルを、予約用スプレッドシートの「拡張機能 → Apps Script」に貼ります。
 * 公開（デプロイ）は「ウェブアプリ」、実行するユーザー＝自分、アクセスできるユーザー＝全員。
 *
 * できること
 *   GET  ?action=availability … 月ごとの診療日と、埋まっている枠の数を返す（個人情報は返さない）
 *   POST（本文はJSON）         … 申し込みを「予約」の表に1行で残し、病院と飼い主さんにメールを送る
 *
 * 表（シート）
 *   予約   … 申し込み1件につき1行。状態（仮予約/確定/キャンセル）と確定日時はスタッフが入れる
 *   診療日   … 日付と区分（診療日/午前診療/午後診療/看護師対応日/休診日）。スタッフが月に1回入れる
 *   休業予定 … 学会・年末年始などのお休み。開始日〜終了日と区分（休診/午前休み/午後休み/祝日でも診療）
 *   設定     … 通知先メール・1枠の上限・受付する日数・祝日は休診にするか・カレンダー連携・スタッフ用の合言葉 など
 *   枠の開け閉め … スタッフが手で閉じた枠（空きなし）と、手で空けた枠（空きあり）。管理画面から入る。表で直してもよい
 *
 * Googleカレンダーとの連携（設定の「カレンダー連携」が「はい」の時）
 *   カレンダー → Web予約
 *     ・題名の頭に時刻がある予定（例「10:00🐩…」「10:15…」「15:30〜16:00…」「16時…」）は、その枠を1件うまりと数える
 *     ・頭に時刻が無くても、1日だけの予定で「…10:30頃来院」「午後2時ごろ」「11時半予約」の形なら、その枠を数える
 *     ・時刻つきの予定（終日でない予定）は、重なる枠を1件ずつ数える
 *     ・題名に「休診」か「休業」がある予定の日は受け付けない（「午前休診」「午後休診」は半日だけ。「〇〇休み」は入れない）
 *     ・それ以外の予定（時刻の無い手術・スタッフの休みなど）は数えない
 *     ・題名や電話番号は、外には一切返さない（返すのは枠ごとの件数だけ）
 *   Web予約 → カレンダー
 *     ・申し込みが入ると、第1希望日に終日の予定「10:00🐩【Web仮】…」を作る
 *     ・表の「状態」を「確定」にすると【Web】に変わり、確定日時へ動く。「キャンセル」にすると予定を消す
 *     ・この反映は、表のメニュー「Web予約 → カレンダー連携を始める」を1回押すと自動になる
 *
 * スタッフ用の「予約状況の管理」画面（このWebアプリのURLの後ろに ?page=staff を付けて開く）
 *   ・日付と時間を選び、ボタン1つで「◎ 空きあり」「× 空きなし」を切り替える。午前・午後・1日・複数の日をまとめて閉じることもできる
 *   ・変更は表「枠の開け閉め」に入り、ホームページの予約表には、次に開いた時から出る（予約表の見た目は変えない）
 *   ・開くには、設定の「スタッフ用の合言葉」が要る（表を整えると自動で作られる。変えたい時は設定の表で書きかえる）
 *   ・画面には件数だけを出す。お名前・電話番号は出さない
 *
 * 予約を受けない日（強い順）
 *   1. 休業予定の表に入っている日（休診・午前休み・午後休み）
 *   2. 祝日（設定の「祝日は休診」が「はい」の時。休業予定に「祝日でも診療」と入れた日は除く）
 *   3. 診療日の表の区分。まだ入っていない日は受け付けない
 */

var TZ = 'Asia/Tokyo';
var SHEET_REQ = '予約';
var SHEET_DAYS = '診療日';
var SHEET_CONF = '設定';
var SHEET_OFF = '休業予定';
// ホームページが呼んでいる、このWebアプリのURL（新しいバージョンで公開し直しても変わらない）
var WEBAPP_URL = 'https://script.google.com/macros/s/AKfycbwnEWlXVtSqLtecdDRutP_LA5zSzPr4g6DS9dwVaThITw2tvBuQhBWFQrgO7frs2b3X/exec';
var SHEET_MARK = '枠の開け閉め';
var MARK_HEADERS = ['日付', '時刻', '状態', 'メモ', '変更日時'];
var MARK_STATES = ['空きなし', '空きあり'];
var OFF_HEADERS = ['開始日', '終了日', '区分', 'お知らせ（Web予約に表示）'];
var OFF_KINDS = ['休診', '午前休み', '午後休み', '祝日でも診療'];

var REQ_HEADERS = ['受付番号', '受付日時', '状態', '内容', '第1希望日', '第1希望時刻', '第2希望日', '第2希望時刻',
  '確定日', '確定時刻', '当院のご利用', 'お名前', 'ふりがな', '電話番号', 'メール', 'ご連絡の方法',
  '動物の種類', '動物のお名前', '年齢', '体重', '症状・ご相談', '経路', 'メモ', 'カレンダーの予定ID'];
var COL = {}; REQ_HEADERS.forEach(function (h, i) { COL[h] = i; });

var STATES = ['仮予約', '確定', 'キャンセル'];
var TYPES = ['診療日', '午前診療', '午後診療', '看護師対応日', '休診日'];

var CFG = {
  slots: { AM: ['10:00', '10:30', '11:00', '11:30'], PM: ['14:00', '14:30', '15:00', '15:30'] },
  // 「看護師（午前）」「看護師（午後）」は、休業予定で看護師対応日の半日が休みになった時だけ使う（表では選ばない）
  typeSlots: { '診療日': ['AM', 'PM'], '午前診療': ['AM'], '午後診療': ['PM'], '看護師対応日': ['AM', 'PM'],
    '看護師（午前）': ['AM'], '看護師（午後）': ['PM'], '休診日': [] },
  vetTypes: ['診療日', '午前診療', '午後診療'],
  menus: [
    { key: 'general', group: 'vet', name: '一般診療・体調の相談', desc: '元気がない、吐く、下痢、皮膚のトラブルなど' },
    { key: 'vaccine', group: 'vet', name: 'ワクチン・予防', desc: '混合ワクチン、狂犬病、フィラリア・ノミダニ予防' },
    { key: 'checkup', group: 'vet', name: '健康診断・血液検査', desc: '年に1回の健診、シニア期の検査' },
    { key: 'surgery', group: 'vet', name: '手術の相談', desc: '避妊・去勢、しこり、ケガなど' },
    { key: 'dental', group: 'vet', name: '歯科・矯正の相談', desc: '歯石、歯の痛み、子犬のかみ合わせ' },
    { key: 'breeding', group: 'vet', name: '繁殖の相談', desc: '交配のタイミング、妊娠の確認' },
    { key: 'nutrition', group: 'vet', name: '栄養の相談', desc: 'フードの量、体重管理、サプリメント' },
    { key: 'medicine', group: 'nurse', name: 'お薬のお渡し', desc: 'いつものお薬・フードのお受け取り' },
    { key: 'nail', group: 'nurse', name: '爪切り', desc: '爪切り・足裏のお手入れ' }
  ]
};

var DEFAULTS = {
  '通知先メール': 'minamisoma.vet@gmail.com',
  '1枠の上限': 2,
  '受付する日数': 30,
  '病院名': '南相馬アニマルクリニック',
  '電話番号': '0244-32-1583',
  '祝日は休診': 'はい',
  'カレンダー連携': 'はい',
  'カレンダーID': '',
  'スタッフ用の合言葉': ''
};

var CAL_TAG = 'webRsv';          // Web予約が作った予定の目印（この予定は、カレンダー側では数えない）
var CAL_EMOJI = { '犬': '🐩', '猫': '🐈‍⬛', 'うさぎ': '🐇', 'フェレット': '🐾', '小鳥': '🐦', 'ハムスター': '🐹', 'モルモット': '🐹' };

var SPECIES = ['犬', '猫', 'うさぎ', 'フェレット', '小鳥', 'ハムスター', 'モルモット', 'その他'];

// ===================== 入り口 =====================

function doGet(e) {
  try {
    if (e && e.parameter && e.parameter.page === 'staff') return staffPage_();
    var action = (e && e.parameter && e.parameter.action) || 'availability';
    if (action === 'availability') return json_(availability_());
    return json_({ ok: false, code: 'unknown', message: '不明な呼び出しです。' });
  } catch (err) {
    return json_(fail_(err));
  }
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) || '';
    if (raw.length > 20000) return json_({ ok: false, code: 'invalid', message: '内容が長すぎます。' });
    var body = JSON.parse(raw || '{}');
    if (body && /^staff_(get|set|month|month_set)$/.test(String(body.action))) return json_(staffApi_(body));
    return json_(submit_(body));
  } catch (err) {
    return json_(fail_(err));
  }
}

// ===================== 空き状況 =====================

function availability_() {
  var conf = readConf_();
  var today = today_();
  var last = addDays_(today, conf.windowDays + 1);
  var days = [];
  var busy = calBusy_(conf, today, last, false);
  var map = readDays_(conf, today, last, busy);
  Object.keys(map).sort().forEach(function (d) {
    if (d >= today && d <= last) days.push({ d: d, t: map[d].t, m: map[d].m, n: map[d].n || '' });
  });
  var used = applyMarks_(mergeUsed_(usedCounts_(today, last), busy.used), readMarks_(today, last), conf.cap);
  return {
    ok: true, today: today, days: days, used: used, cap: conf.cap,
    cfg: { slots: CFG.slots, typeSlots: CFG.typeSlots, vetTypes: CFG.vetTypes, windowDays: conf.windowDays, cap: conf.cap, menus: CFG.menus }
  };
}

/** 今日（日本時間）。試験では差し替えて、決まった日付で確かめる */
function today_() { return dstr_(new Date()); }

/** 予約に使う日の区分。診療日の表に、祝日と休業予定を重ねたもの（from〜to の範囲） */
function readDays_(conf, from, to, busy) {
  var map = applyOffDays_(readRawDays_(), readOffDays_(), conf.holidaysClosed, from, to);
  return applyCalOff_(map, busy ? busy.off : {});
}

/** 診療日の表に入っている、そのままの区分 */
function readRawDays_() {
  var sh = sheet_(SHEET_DAYS);
  var out = {};
  if (!sh || sh.getLastRow() < 2) return out;
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues();
  vals.forEach(function (r) {
    var d = dstr_(r[0]);
    var t = String(r[1] || '').trim();
    if (d && TYPES.indexOf(t) >= 0) out[d] = { t: t, m: String(r[2] || '').trim() };
  });
  return out;
}

/** 休業予定の表。開始日・終了日・区分・お知らせ。区分が分からない行や日付の無い行は使わない */
function readOffDays_() {
  var sh = sheet_(SHEET_OFF);
  var out = [];
  if (!sh || sh.getLastRow() < 2) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().forEach(function (r) {
    var a = dstr_(r[0]), b = dstr_(r[1]) || a;
    var kind = String(r[2] || '').trim();
    if (!a || OFF_KINDS.indexOf(kind) < 0) return;
    if (b < a) { var x = a; a = b; b = x; }
    out.push({ from: a, to: b, kind: kind, note: String(r[3] || '').trim().slice(0, 40) });
  });
  return out;
}

/**
 * 診療日の区分に、祝日と休業予定を重ねる。返す値は日付→{t: 区分, m: 表のメモ, n: 飼い主さん向けのお知らせ}。
 * 休みの日は、診療日の表にまだ入っていなくても「休診日」として返す（予約の画面で「休み」と分かるように）。
 */
function applyOffDays_(raw, offs, holidaysClosed, from, to) {
  var out = {};
  Object.keys(raw).forEach(function (d) { out[d] = { t: raw[d].t, m: raw[d].m, n: '' }; });
  if (!from || !to || to < from) return out;

  var openOnHoliday = {};
  offs.forEach(function (o) {
    if (o.kind !== '祝日でも診療') return;
    eachDay_(o.from, o.to, from, to, function (d) { openOnHoliday[d] = 1; });
  });

  if (holidaysClosed) {
    var hol = jpHolidaysBetween_(from, to);
    Object.keys(hol).forEach(function (d) {
      if (openOnHoliday[d]) return;
      out[d] = { t: '休診日', m: out[d] ? out[d].m : '', n: hol[d] };
    });
  }

  offs.forEach(function (o) {
    if (o.kind === '祝日でも診療') return;
    eachDay_(o.from, o.to, from, to, function (d) {
      var cur = out[d];
      if (o.kind === '休診') {
        out[d] = { t: '休診日', m: cur ? cur.m : '', n: o.note || 'お休み' };
        return;
      }
      if (!cur) return; // 区分がまだ入っていない日は、そのまま受け付けない
      var half = o.kind === '午前休み' ? 'AM' : 'PM';
      cur.t = dropHalf_(cur.t, half);
      cur.n = o.note || (half === 'AM' ? '午前はお休み' : '午後はお休み');
    });
  });
  return out;
}

/** 区分から午前（AM）か午後（PM）を除いた区分 */
function dropHalf_(type, half) {
  var left = (CFG.typeSlots[type] || []).filter(function (h) { return h !== half; });
  var nurse = type === '看護師対応日' || type === '看護師（午前）' || type === '看護師（午後）';
  if (!left.length) return '休診日';
  if (left.length === 2) return type;
  if (nurse) return left[0] === 'AM' ? '看護師（午前）' : '看護師（午後）';
  return left[0] === 'AM' ? '午前診療' : '午後診療';
}

/** a〜b のうち、from〜to に入る日ごとに fn を呼ぶ（長すぎる範囲でも from〜to の中だけ回る） */
function eachDay_(a, b, from, to, fn) {
  var d = a > from ? a : from, end = b < to ? b : to;
  for (var i = 0; d <= end && i < 400; i++, d = addDays_(d, 1)) fn(d);
}

// ===================== 祝日 =====================

/** from〜to（yyyy-MM-dd）の祝日。日付→祝日名 */
function jpHolidaysBetween_(from, to) {
  var out = {};
  for (var y = +from.slice(0, 4); y <= +to.slice(0, 4); y++) {
    var h = jpHolidays_(y);
    Object.keys(h).forEach(function (d) { if (d >= from && d <= to) out[d] = h[d]; });
  }
  return out;
}

/**
 * その年の日本の祝日（国民の祝日・振替休日・国民の休日）。日付→名前。
 * 「国民の祝日に関する法律」の今の決まり（2020年以降）で計算する。春分・秋分は 1980〜2099年の近似式。
 * 法律が変わった時（新しい祝日・移動など）は、ここを直す。
 */
function jpHolidays_(y) {
  var h = {};
  function ymd(m, d) { return y + '-' + ('0' + m).slice(-2) + '-' + ('0' + d).slice(-2); }
  function nthMonday(m, n) {
    var w = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return 1 + ((8 - w) % 7) + (n - 1) * 7;
  }
  var k = y - 1980;
  var shunbun = Math.floor(20.8431 + 0.242194 * k - Math.floor(k / 4));
  var shubun = Math.floor(23.2488 + 0.242194 * k - Math.floor(k / 4));
  h[ymd(1, 1)] = '元日';
  h[ymd(1, nthMonday(1, 2))] = '成人の日';
  h[ymd(2, 11)] = '建国記念の日';
  h[ymd(2, 23)] = '天皇誕生日';
  h[ymd(3, shunbun)] = '春分の日';
  h[ymd(4, 29)] = '昭和の日';
  h[ymd(5, 3)] = '憲法記念日';
  h[ymd(5, 4)] = 'みどりの日';
  h[ymd(5, 5)] = 'こどもの日';
  h[ymd(7, nthMonday(7, 3))] = '海の日';
  h[ymd(8, 11)] = '山の日';
  h[ymd(9, nthMonday(9, 3))] = '敬老の日';
  h[ymd(9, shubun)] = '秋分の日';
  h[ymd(10, nthMonday(10, 2))] = 'スポーツの日';
  h[ymd(11, 3)] = '文化の日';
  h[ymd(11, 23)] = '勤労感謝の日';

  var named = Object.keys(h).sort();
  // 振替休日：祝日が日曜なら、その後のいちばん近い「祝日でない日」が休日
  named.forEach(function (d) {
    if (new Date(d + 'T00:00:00Z').getUTCDay() !== 0) return;
    var x = addDays_(d, 1);
    while (h[x]) x = addDays_(x, 1);
    h[x] = '振替休日';
  });
  // 国民の休日：前の日と次の日が祝日で、その日が祝日でない日
  named.forEach(function (d) {
    var mid = addDays_(d, 1), next = addDays_(d, 2);
    if (!h[mid] && named.indexOf(next) >= 0 && new Date(mid + 'T00:00:00Z').getUTCDay() !== 0) h[mid] = '国民の休日';
  });
  return h;
}

/** 埋まっている枠の数。確定日時があればそれを、無ければ第1希望を数える。キャンセルは数えない。 */
function usedCounts_(from, to) {
  var sh = sheet_(SHEET_REQ);
  var used = {};
  if (!sh || sh.getLastRow() < 2) return used;
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, REQ_HEADERS.length).getValues();
  vals.forEach(function (r) {
    if (String(r[COL['状態']]).trim() === 'キャンセル') return;
    var d = dstr_(r[COL['確定日']]), t = tstr_(r[COL['確定時刻']]);
    if (!d || !t) { d = dstr_(r[COL['第1希望日']]); t = tstr_(r[COL['第1希望時刻']]); }
    if (!d || !t || d < from || d > to) return;
    var k = d + ' ' + t;
    used[k] = (used[k] || 0) + 1;
  });
  return used;
}

function slotState_(slot, menu, conf, today, dayMap, used) {
  if (!slot || !/^\d{4}-\d{2}-\d{2}$/.test(slot.d || '') || !/^\d{2}:\d{2}$/.test(slot.t || '')) return 'invalid';
  var first = addDays_(today, 1), last = addDays_(today, conf.windowDays);
  if (slot.d < first || slot.d > last) return 'closed';
  var info = dayMap[slot.d];
  var type = info ? info.t : '';
  var half = CFG.slots.AM.indexOf(slot.t) >= 0 ? 'AM' : (CFG.slots.PM.indexOf(slot.t) >= 0 ? 'PM' : '');
  if (!half || (CFG.typeSlots[type] || []).indexOf(half) < 0) return 'closed';
  if (menu.group === 'vet' && CFG.vetTypes.indexOf(type) < 0) return 'closed';
  if ((used[slot.d + ' ' + slot.t] || 0) >= conf.cap) return 'full';
  return 'ok';
}

// ===================== 申し込み =====================

function submit_(b) {
  // いたずら送信：人には見えない欄が埋まっている／早すぎる。保存せず、受け付けたように返す
  if (b.website || !(Number(b.elapsed) >= 4000)) return { ok: true, id: 'W000000-000' };

  var menu = null;
  CFG.menus.forEach(function (m) { if (m.key === b.menu) menu = m; });
  var f = clean_(b);
  var errs = [];
  if (!menu) errs.push('内容');
  if (['初めて', '2回目以降'].indexOf(f.visit) < 0) errs.push('当院のご利用');
  if (!f.owner) errs.push('お名前');
  if (!f.kana) errs.push('ふりがな');
  var digits = f.tel.replace(/[^0-9]/g, '');
  if (!/^0\d{9,10}$/.test(digits)) errs.push('電話番号');
  if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) errs.push('メールアドレス');
  if (['どちらでも', '電話', 'メール'].indexOf(f.contact) < 0) f.contact = 'どちらでも';
  if (f.contact === 'メール' && !f.email) errs.push('メールアドレス');
  if (SPECIES.indexOf(f.species) < 0) errs.push('動物の種類');
  if (f.species === 'その他' && !f.speciesOther) errs.push('動物の種類（その他）');
  if (!f.petName) errs.push('動物のお名前');
  if (errs.length) return { ok: false, code: 'invalid', message: '入力を確かめてください：' + errs.join('、') };

  // 同じ電話番号から短い間に何度も送られたら止める（30分に3回まで）
  var cache = CacheService.getScriptCache();
  var rlKey = 'rl_' + digits;
  var n = Number(cache.get(rlKey) || 0);
  if (n >= 3) return { ok: false, code: 'rate', message: '短い時間に何度も申し込みがありました。お電話でご連絡ください。' };

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  var id, c2note = '', rowIdx = 0;
  try {
    var conf = readConf_();
    var today = today_();
    var lastDay = addDays_(today, conf.windowDays + 1);
    var busy = calBusy_(conf, today, lastDay, true);   // 申し込みの時は、カレンダーを読み直す
    var dayMap = readDays_(conf, today, lastDay, busy);
    var natural = mergeUsed_(usedCounts_(today, lastDay), busy.used);
    var marks = readMarks_(today, lastDay);
    var used = applyMarks_(natural, marks, conf.cap);   // スタッフが手で閉じた枠・空けた枠を重ねる
    var st1 = slotState_(b.c1, menu, conf, today, dayMap, used);
    if (st1 === 'full') return { ok: false, code: 'full', message: 'その時間は、たった今うまってしまいました。別の時間をお選びください。' };
    if (st1 !== 'ok') return { ok: false, code: 'closed', message: 'その日時は、いまは受け付けていません。別の日時をお選びください。' };
    var c2 = null;
    if (b.c2) {
      var st2 = slotState_(b.c2, menu, conf, today, dayMap, used);
      if (st2 === 'ok' && !(b.c2.d === b.c1.d && b.c2.t === b.c1.t)) c2 = b.c2;
      else c2note = '第2希望（' + (b.c2.d || '') + ' ' + (b.c2.t || '') + '）は受付できない枠のため外しました。';
    }
    id = nextId_(today);
    var row = REQ_HEADERS.map(function () { return ''; });
    row[COL['受付番号']] = id;
    row[COL['受付日時']] = Utilities.formatDate(new Date(), TZ, 'yyyy/MM/dd HH:mm');
    row[COL['状態']] = '仮予約';
    row[COL['内容']] = menu.name;
    row[COL['第1希望日']] = b.c1.d;
    row[COL['第1希望時刻']] = b.c1.t;
    row[COL['第2希望日']] = c2 ? c2.d : '';
    row[COL['第2希望時刻']] = c2 ? c2.t : '';
    row[COL['当院のご利用']] = f.visit;
    row[COL['お名前']] = f.owner;
    row[COL['ふりがな']] = f.kana;
    row[COL['電話番号']] = f.tel;
    row[COL['メール']] = f.email;
    row[COL['ご連絡の方法']] = f.contact;
    row[COL['動物の種類']] = f.species === 'その他' ? 'その他（' + f.speciesOther + '）' : f.species;
    row[COL['動物のお名前']] = f.petName;
    row[COL['年齢']] = f.age;
    row[COL['体重']] = f.weight;
    row[COL['症状・ご相談']] = f.note;
    row[COL['経路']] = b.from === 'chat' ? '症状の相談チャットから' : 'Web予約';
    row[COL['メモ']] = c2note;
    var reqSheet = sheet_(SHEET_REQ);
    reqSheet.appendRow(row.map(cellSafe_));
    rowIdx = reqSheet.getLastRow();
    // 手で空けた枠（1件ぶん）に申し込みが入り、上限に届いたら、その印は役目を終える
    var k1 = b.c1.d + ' ' + b.c1.t;
    if (marks[k1] && marks[k1].s === 'o' && (natural[k1] || 0) + 1 >= conf.cap) {
      try { var full = readMarksFull_(today); delete full[k1]; writeMarks_(full, today); } catch (e9) { console.error('mark consume failed', e9); }
    }
    cache.put(rlKey, String(n + 1), 1800);
  } finally {
    lock.releaseLock();
  }

  var info = { id: id, menu: menu.name, c1: b.c1, c2: c2, f: f, conf: readConf_() };
  // カレンダーに予定を作る。失敗しても、申し込みは受け付けたままにする
  try {
    var evId = calAdd_(info.conf, {
      id: id, d: b.c1.d, t: b.c1.t, state: '仮予約', visit: f.visit, owner: f.owner, kana: f.kana, tel: f.tel, email: f.email,
      species: f.species === 'その他' ? 'その他（' + f.speciesOther + '）' : f.species, petName: f.petName,
      age: f.age, weight: f.weight, note: f.note, menu: menu.name, c2: c2 ? slotText_(c2) : 'なし'
    });
    if (evId && rowIdx) {
      ensureCalHeader_();
      sheet_(SHEET_REQ).getRange(rowIdx, COL['カレンダーの予定ID'] + 1, 1, 1).setValues([[evId]]);
    }
  } catch (e0) { console.error('calendar add failed', id, e0); }
  try { mailClinic_(info); } catch (e1) { console.error('clinic mail failed', id, e1); }
  if (f.email) { try { mailOwner_(info); } catch (e2) { console.error('owner mail failed', id, e2); } }
  return { ok: true, id: id };
}

function nextId_(today) {
  var prefix = 'W' + today.replace(/-/g, '').slice(2) + '-';
  var sh = sheet_(SHEET_REQ);
  var count = 0;
  if (sh && sh.getLastRow() >= 2) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().forEach(function (r) {
      if (String(r[0]).indexOf(prefix) === 0) count++;
    });
  }
  return prefix + ('00' + (count + 1)).slice(-3);
}

function clean_(b) {
  function s(v, max) {
    return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
  }
  function half(v) {
    return String(v || '').replace(/[０-９Ａ-Ｚａ-ｚ＠．]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/[－ー―‐]/g, '-');
  }
  return {
    visit: s(b.visit, 10), owner: s(b.owner, 40), kana: s(b.kana, 40), tel: s(half(b.tel), 20),
    email: s(half(b.email), 120), contact: s(b.contact, 10), species: s(b.species, 10),
    speciesOther: s(b.speciesOther, 30), petName: s(b.petName, 30), age: s(b.age, 20),
    weight: s(b.weight, 20), note: s(b.note, 500)
  };
}

/** 表に入れる時、数式として動かないようにする（=, +, -, @ で始まる文字） */
function cellSafe_(v) {
  var s = String(v == null ? '' : v);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

// ===================== メール =====================

function slotText_(s) {
  if (!s) return 'なし';
  var p = s.d.split('-');
  var dt = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
  var wd = ['日', '月', '火', '水', '木', '金', '土'][dt.getUTCDay()];
  return (+p[1]) + '月' + (+p[2]) + '日（' + wd + '） ' + s.t;
}

function mailClinic_(x) {
  var f = x.f;
  var url = SpreadsheetApp.getActiveSpreadsheet().getUrl();
  var body = [
    'Web予約の申し込みがありました（仮予約）。',
    '確定のご連絡をして、表の「状態」を「確定」に変えてください。',
    '',
    '受付番号：' + x.id,
    '内容：' + x.menu,
    '第1希望：' + slotText_(x.c1),
    '第2希望：' + slotText_(x.c2),
    '',
    '当院のご利用：' + f.visit,
    'お名前：' + f.owner + '（' + f.kana + '）',
    '電話番号：' + f.tel,
    'メール：' + (f.email || 'なし'),
    'ご連絡の方法：' + f.contact,
    '動物：' + (f.species === 'その他' ? f.speciesOther : f.species) + '・' + f.petName,
    '年齢：' + (f.age || '－') + ' / 体重：' + (f.weight || '－'),
    '症状・ご相談：',
    f.note || 'なし',
    '',
    '予約の表：' + url
  ].join('\n');
  var opt = { to: x.conf.notify, subject: '【Web予約】' + slotText_(x.c1) + ' ' + x.menu + ' ／ ' + f.owner + ' 様', body: body, name: x.conf.clinicName + ' Web予約' };
  if (f.email) opt.replyTo = f.email;
  MailApp.sendEmail(opt);
}

function mailOwner_(x) {
  var f = x.f;
  var body = [
    f.owner + ' 様',
    '',
    x.conf.clinicName + 'です。Web予約のお申し込みを受け付けました。',
    'まだ予約は確定していません。当院から、お電話かメールで確定のご連絡をします。',
    '',
    '受付番号：' + x.id,
    '内容：' + x.menu,
    '第1希望：' + slotText_(x.c1),
    '第2希望：' + slotText_(x.c2),
    '動物：' + (f.species === 'その他' ? f.speciesOther : f.species) + '・' + f.petName,
    '',
    '2日たっても連絡がない時や、急ぎの時は、お電話ください。',
    '電話：' + x.conf.tel,
    '',
    'このメールは送信専用です。お心当たりがない場合は、お手数ですが破棄してください。',
    x.conf.clinicName
  ].join('\n');
  MailApp.sendEmail({ to: f.email, subject: '【' + x.conf.clinicName + '】Web予約を受け付けました（受付番号 ' + x.id + '）', body: body, name: x.conf.clinicName });
}

// ===================== Googleカレンダーとの連携 =====================

/** 連携するカレンダー。設定で切ってある時・開けない時は null（予約は、表だけで今までどおり動く） */
function calendar_(conf) {
  if (!conf || !conf.calOn) return null;
  try {
    return conf.calId ? CalendarApp.getCalendarById(conf.calId) : CalendarApp.getDefaultCalendar();
  } catch (e) {
    console.error('calendar open failed', e);
    return null;
  }
}

/** 終日の予定の日付（スクリプトの時間帯で読む） */
function adstr_(date) {
  var tz = TZ;
  try { tz = Session.getScriptTimeZone() || TZ; } catch (e) { tz = TZ; }
  return Utilities.formatDate(date, tz, 'yyyy-MM-dd');
}

/** 'yyyy-MM-dd' を、終日の予定に使う日付にする */
function dateObj_(d) {
  var p = d.split('-');
  return new Date(+p[0], +p[1] - 1, +p[2]);
}

function allSlots_() { return CFG.slots.AM.concat(CFG.slots.PM); }
function mins_(hhmm) { var p = hhmm.split(':'); return (+p[0]) * 60 + (+p[1]); }

/** 全角の数字と「：」を半角にする */
function halfDigits_(s) {
  return String(s || '').replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }).replace(/：/g, ':');
}

/**
 * 題名の頭の時刻を読む。返す値は {a: 開始の分, b: 終了の分}。読めなければ null。
 * 例：「10:00🐩…」「10:15…」「15:30〜16:00…」「16時…」「9時半…」
 */
function titleTime_(title) {
  var t = halfDigits_(title).replace(/^\s+/, '');
  var m = t.match(/^(\d{1,2}):(\d{2})(?:\s*[〜~\-－–—]\s*(\d{1,2}):(\d{2}))?/);
  if (m) {
    var a = (+m[1]) * 60 + (+m[2]);
    if (+m[1] > 23 || +m[2] > 59) return null;
    var b = m[3] !== undefined ? (+m[3]) * 60 + (+m[4]) : a + 1;
    return { a: a, b: b > a ? b : a + 1 };
  }
  m = t.match(/^(\d{1,2})時(半|(\d{1,2})分)?/);
  if (m && +m[1] <= 23) {
    var a2 = (+m[1]) * 60 + (m[2] === '半' ? 30 : (m[3] ? +m[3] : 0));
    return { a: a2, b: a2 + 1 };
  }
  return null;
}

/**
 * 題名の途中にある「10:30頃」「10時半ごろ」「11:00来院」の形の時刻を読む。
 * 頭に時刻が無い、1日だけの終日の予定にだけ使う。
 * 時刻のすぐ後ろに「頃・ごろ・ころ・来院・予約」がある時だけ読む（「8:30-14:00」のような預かりの時間や、電話番号は読まない）。
 * すぐ前に「午後」がある 1〜11時は、12時間足す。
 */
function titleTimeLoose_(title) {
  var t = halfDigits_(title);
  var tail = '\\s*(?:頃|ごろ|ころ|に?来院|の?予約)';
  var m = t.match(new RegExp('(^|[^\\d:])(午後\\s*)?(\\d{1,2}):(\\d{2})' + tail));
  var h, mi;
  if (m) { h = +m[3]; mi = +m[4]; }
  else {
    m = t.match(new RegExp('(^|[^\\d:])(午後\\s*)?(\\d{1,2})時(半|(\\d{1,2})分)?' + tail));
    if (!m) return null;
    h = +m[3]; mi = m[4] === '半' ? 30 : (m[5] ? +m[5] : 0);
  }
  if (m[2] && h < 12) h += 12;
  if (h > 23 || mi > 59) return null;
  return { a: h * 60 + mi, b: h * 60 + mi + 1 };
}

/**
 * カレンダーから、うまっている枠の数（used）と、休診の日（off: 'ALL'｜'AM'｜'PM'）を読む。
 * 題名・電話番号は持ち出さない。読めない時は空を返す（予約は今までどおり動く）。
 */
function calBusy_(conf, from, to, fresh) {
  var empty = { used: {}, off: {} };
  if (!conf || !conf.calOn) return empty;
  var cache = CacheService.getScriptCache();
  var key = 'calbusy_' + from + '_' + to + '_' + (conf.calId || '');
  if (!fresh) {
    try { var hit = cache.get(key); if (hit) return JSON.parse(hit); } catch (e0) { /* 読めなければ、取り直す */ }
  }
  var out = { used: {}, off: {} };
  try {
    var cal = calendar_(conf);
    if (!cal) return empty;
    var slots = allSlots_();
    var evs = cal.getEvents(new Date(from + 'T00:00:00+09:00'), new Date(addDays_(to, 1) + 'T00:00:00+09:00'));
    evs.forEach(function (ev) {
      if (ev.getTag(CAL_TAG)) return;                       // Web予約が作った予定は、表の側で数えている
      var title = halfDigits_(ev.getTitle() || '');
      if (title.indexOf('【Web') >= 0) return;
      var allDay = ev.isAllDayEvent();
      var d0, d1;
      if (allDay) {
        d0 = adstr_(ev.getAllDayStartDate());
        d1 = addDays_(adstr_(ev.getAllDayEndDate()), -1);
        if (d1 < d0) d1 = d0;
      } else {
        d0 = dstr_(ev.getStartTime());
        d1 = d0;
      }
      if (title.indexOf('休診') >= 0 || title.indexOf('休業') >= 0) {   // 「まりあ休み」「冬休み」などの「休み」は入れない
        var am = title.indexOf('午前') >= 0, pm = title.indexOf('午後') >= 0;
        var half = am && !pm ? 'AM' : (pm && !am ? 'PM' : 'ALL');
        eachDay_(d0, d1, from, to, function (d) {
          var cur = out.off[d];
          out.off[d] = (!cur || cur === half) ? half : 'ALL';
        });
        return;
      }
      var span = null;
      if (allDay) {
        span = titleTime_(title) || (d0 === d1 ? titleTimeLoose_(title) : null);
      } else {
        var a = mins_(Utilities.formatDate(ev.getStartTime(), TZ, 'HH:mm'));
        var endDay = dstr_(ev.getEndTime());
        var b = endDay > d0 ? 24 * 60 : mins_(Utilities.formatDate(ev.getEndTime(), TZ, 'HH:mm'));
        span = { a: a, b: b > a ? b : a + 1 };
      }
      if (!span || d0 < from || d0 > to) return;
      slots.forEach(function (s) {
        var sa = mins_(s);
        if (span.a < sa + 30 && span.b > sa) {
          var k = d0 + ' ' + s;
          out.used[k] = (out.used[k] || 0) + 1;
        }
      });
    });
  } catch (err) {
    console.error('calendar read failed', err);
    return empty;
  }
  try { cache.put(key, JSON.stringify(out), 120); } catch (e1) { /* 大きすぎる時は、ためない */ }
  return out;
}

/** 表の件数に、カレンダーの件数を足す */
function mergeUsed_(a, b) {
  var out = {};
  Object.keys(a || {}).forEach(function (k) { out[k] = a[k]; });
  Object.keys(b || {}).forEach(function (k) { out[k] = (out[k] || 0) + b[k]; });
  return out;
}

/** カレンダーの「休診」を、日の区分に重ねる */
function applyCalOff_(map, off) {
  Object.keys(off || {}).forEach(function (d) {
    var cur = map[d];
    if (off[d] === 'ALL') {
      map[d] = { t: '休診日', m: cur ? cur.m : '', n: (cur && cur.n) || 'お休み' };
      return;
    }
    if (!cur) return;
    cur.t = dropHalf_(cur.t, off[d]);
    cur.n = cur.n || (off[d] === 'AM' ? '午前はお休み' : '午後はお休み');
  });
  return map;
}

/** カレンダーに出す題名。病院の書き方（時刻・絵文字・【初】・お名前）にそろえる */
function calTitle_(x) {
  var sp = String(x.species || '');
  var emoji = '🐾';
  Object.keys(CAL_EMOJI).forEach(function (k) { if (sp.indexOf(k) === 0) emoji = CAL_EMOJI[k]; });
  return x.t + emoji + (x.state === '確定' ? '【Web】' : '【Web仮】') + (x.visit === '初めて' ? '【初】' : '') +
    x.owner + '様 ' + x.petName + '　' + x.menu;
}

function calDesc_(x) {
  var url = '';
  try { url = SpreadsheetApp.getActiveSpreadsheet().getUrl(); } catch (e) { url = ''; }
  return [
    'Web予約（' + (x.state === '確定' ? '確定' : '仮予約。確定のご連絡がまだです') + '）',
    '受付番号：' + x.id,
    '内容：' + x.menu,
    '第2希望：' + (x.c2 || 'なし'),
    'お名前：' + x.owner + (x.kana ? '（' + x.kana + '）' : ''),
    '電話番号：' + x.tel,
    'メール：' + (x.email || 'なし'),
    '動物：' + x.species + '・' + x.petName + '　年齢：' + (x.age || '－') + '　体重：' + (x.weight || '－'),
    '症状・ご相談：' + (x.note || 'なし'),
    '',
    '予約の表：' + url
  ].join('\n');
}

/** 予定を1つ作って、予定のIDを返す。連携を切ってある時は '' */
function calAdd_(conf, x) {
  var cal = calendar_(conf);
  if (!cal) return '';
  var ev = cal.createAllDayEvent(calTitle_(x), dateObj_(x.d), { description: calDesc_(x) });
  ev.setTag(CAL_TAG, x.id);
  return ev.getId();
}

/** 予約の表の見出しに「カレンダーの予定ID」が無ければ足す */
function ensureCalHeader_() {
  var sh = sheet_(SHEET_REQ);
  if (!sh || sh.getLastRow() < 1) return;
  var col = COL['カレンダーの予定ID'] + 1;
  var cell = sh.getRange(1, col, 1, 1);
  if (String(cell.getValues()[0][0] || '') === '') cell.setValues([['カレンダーの予定ID']]);
}

/**
 * 予約の表 → カレンダー。今日より先の申し込みについて、
 *   予定がまだ無ければ作る／確定なら【Web】にして確定日時へ動かす／キャンセルなら予定を消す。
 * 返す値は、手を入れた件数（連携できない時は -1）。
 */
function syncCalendar_() {
  var conf = readConf_();
  var cal = calendar_(conf);
  if (!cal) return -1;
  var sh = sheet_(SHEET_REQ);
  if (!sh || sh.getLastRow() < 2) return 0;
  ensureCalHeader_();
  var today = today_();
  var idCol = COL['カレンダーの予定ID'];
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, REQ_HEADERS.length).getValues();
  var changed = 0;
  vals.forEach(function (r, i) {
    var id = String(r[COL['受付番号']] || '').trim();
    if (!id) return;
    var state = String(r[COL['状態']] || '').trim();
    var evId = String(r[idCol] || '').trim();
    var d = dstr_(r[COL['確定日']]), t = tstr_(r[COL['確定時刻']]);
    if (!d || !t) { d = dstr_(r[COL['第1希望日']]); t = tstr_(r[COL['第1希望時刻']]); }
    if (!d || !t || d < today) return;
    var cell = sh.getRange(i + 2, idCol + 1, 1, 1);
    try {
      var ev = evId ? cal.getEventById(evId) : null;
      if (state === 'キャンセル') {
        if (ev) ev.deleteEvent();
        if (evId) { cell.setValues([['']]); changed++; }
        return;
      }
      var x = {
        id: id, d: d, t: t, state: state, visit: String(r[COL['当院のご利用']] || ''), owner: String(r[COL['お名前']] || '').replace(/^'/, ''),
        kana: String(r[COL['ふりがな']] || ''), tel: String(r[COL['電話番号']] || '').replace(/^'/, ''), email: String(r[COL['メール']] || ''),
        species: String(r[COL['動物の種類']] || ''), petName: String(r[COL['動物のお名前']] || '').replace(/^'/, ''),
        age: String(r[COL['年齢']] || ''), weight: String(r[COL['体重']] || ''), note: String(r[COL['症状・ご相談']] || '').replace(/^'/, ''),
        menu: String(r[COL['内容']] || ''),
        c2: (dstr_(r[COL['第2希望日']]) && tstr_(r[COL['第2希望時刻']])) ? slotText_({ d: dstr_(r[COL['第2希望日']]), t: tstr_(r[COL['第2希望時刻']]) }) : 'なし'
      };
      if (!evId) {
        cell.setValues([[calAdd_(conf, x)]]);
        changed++;
        return;
      }
      if (!ev) return;   // スタッフがカレンダーで消した予定は、作り直さない
      var touched = false;
      // 題名は、スタッフの書き足しを残す。頭の時刻と【Web仮】/【Web】だけを直す
      var cur = ev.getTitle() || '';
      var mark = state === '確定' ? '【Web】' : '【Web仮】';
      var next = cur.replace(/^\s*\d{1,2}[:：]\d{2}/, t).replace(/【Web仮?】/, mark);
      if (next !== cur) { ev.setTitle(next); touched = true; }
      if (adstr_(ev.getAllDayStartDate()) !== d) { ev.setAllDayDate(dateObj_(d)); touched = true; }
      if (touched) changed++;
    } catch (err) {
      console.error('calendar sync failed', id, err);
    }
  });
  return changed;
}

/** メニュー：予約の表をカレンダーへ反映する */
function syncCalendar() {
  var n = syncCalendar_();
  var msg = n < 0 ? 'カレンダーを開けませんでした。設定の「カレンダー連携」と「カレンダーID」を確かめてください。'
    : 'カレンダーへ反映しました（' + n + ' 件）。';
  SpreadsheetApp.getActiveSpreadsheet().toast(msg, 'Web予約', 6);
}

/** 表を書きかえた時に呼ばれる（「カレンダー連携を始める」で登録される）。状態・確定日・確定時刻の列だけ見る */
function onEditSync(e) {
  try {
    if (!e || !e.range) return;
    if (e.range.getSheet().getName() !== SHEET_REQ) return;
    var c0 = e.range.getColumn(), c1 = c0 + e.range.getNumColumns() - 1;
    var watch = [COL['状態'] + 1, COL['確定日'] + 1, COL['確定時刻'] + 1];
    if (!watch.some(function (c) { return c >= c0 && c <= c1; })) return;
    syncCalendar_();
  } catch (err) {
    console.error('onEditSync failed', err);
  }
}

/** メニュー：カレンダー連携を始める（初回に1回）。許可を求め、表の書きかえで自動に反映するようにする */
function enableCalendarSync() {
  setup();
  var conf = readConf_();
  var cal = calendar_(conf);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!cal) { ss.toast('カレンダーを開けませんでした。設定の「カレンダー連携」と「カレンダーID」を確かめてください。', 'Web予約', 8); return; }
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    if (tr.getHandlerFunction() === 'onEditSync') ScriptApp.deleteTrigger(tr);
  });
  ScriptApp.newTrigger('onEditSync').forSpreadsheet(ss).onEdit().create();
  var n = syncCalendar_();
  ss.toast('カレンダー「' + cal.getName() + '」と連携しました（反映 ' + Math.max(0, n) + ' 件）。', 'Web予約', 8);
}

/**
 * カレンダーの許可だけを付け直す（前の許可でカレンダーの印が外れた時に使う）。
 * 実行すると、足りない許可だけを求める画面が出る。許可のあと、カレンダー連携を有効にする。
 */
function grantCalendarPermission() {
  ScriptApp.requireScopes(ScriptApp.AuthMode.FULL, ['https://www.googleapis.com/auth/calendar']);
  enableCalendarSync();
}

// ===================== 枠の開け閉め（スタッフが手で閉じた枠・空けた枠） =====================

/**
 * 表「枠の開け閉め」を読む。返す値は '日付 時刻' → { s: 'x'（空きなし）｜'o'（空きあり）, memo: メモ }。
 * 同じ枠が2行ある時は、下の行を使う。日付・時刻・状態が読めない行は使わない。
 */
function readMarks_(from, to) {
  var out = {};
  var sh = sheet_(SHEET_MARK);
  if (!sh || sh.getLastRow() < 2) return out;
  var slots = allSlots_();
  sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().forEach(function (r) {
    var d = dstr_(r[0]), t = tstr_(r[1]);
    var st = String(r[2] || '').trim();
    var s = st === '空きなし' ? 'x' : (st === '空きあり' ? 'o' : '');
    if (!d || !s || slots.indexOf(t) < 0) return;
    if ((from && d < from) || (to && d > to)) return;
    out[d + ' ' + t] = { s: s, memo: String(r[3] || '').trim().slice(0, 30) };
  });
  return out;
}

/**
 * 数えた件数に、手の印を重ねる。
 *   空きなし … 上限まで うまっている ことにする（ホームページでは ×）
 *   空きあり … 上限に届いていても、1件ぶん空いていることにする
 */
function applyMarks_(used, marks, cap) {
  var out = {};
  Object.keys(used).forEach(function (k) { out[k] = used[k]; });
  Object.keys(marks).forEach(function (k) {
    var n = out[k] || 0;
    if (marks[k].s === 'x') out[k] = Math.max(n, cap);
    else if (n >= cap) out[k] = cap - 1;
  });
  return out;
}

/** 手の印を表に書き直す（今日より前の日の印は、ここで消える） */
function writeMarks_(marks, today) {
  var sh = sheet_(SHEET_MARK);
  if (!sh) { setup(); sh = sheet_(SHEET_MARK); }
  var now = Utilities.formatDate(new Date(), TZ, 'yyyy/MM/dd HH:mm');
  var rows = Object.keys(marks).sort().filter(function (k) { return k.slice(0, 10) >= today; }).map(function (k) {
    var m = marks[k];
    return [k.slice(0, 10), k.slice(11), m.s === 'x' ? '空きなし' : '空きあり', cellSafe_(m.memo || ''), m.at || now];
  });
  var old = Math.max(0, sh.getLastRow() - 1);
  while (rows.length < old) rows.push(['', '', '', '', '']);
  if (rows.length) sh.getRange(2, 1, rows.length, MARK_HEADERS.length).setValues(rows);
}

/** 表にある「変更日時」を残したまま読む（書き直す時に、触っていない行の日時を変えないため） */
function readMarksFull_(today) {
  var marks = readMarks_(today, '');
  var sh = sheet_(SHEET_MARK);
  if (!sh || sh.getLastRow() < 2) return marks;
  sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues().forEach(function (r) {
    var k = dstr_(r[0]) + ' ' + tstr_(r[1]);
    if (!marks[k]) return;
    var isDate = Object.prototype.toString.call(r[4]) === '[object Date]';
    marks[k].at = isDate ? Utilities.formatDate(r[4], TZ, 'yyyy/MM/dd HH:mm') : String(r[4] || '');
  });
  return marks;
}

// ===================== スタッフ用の管理画面 =====================

/** 合言葉が空なら、8文字の合言葉を作って設定の表に入れる（まぎらわしい 0・O・1・I は使わない） */
function ensureStaffKey_(confSheet) {
  var last = confSheet.getLastRow();
  if (last < 1) return;
  var vals = confSheet.getRange(1, 1, last, 2).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).trim() !== 'スタッフ用の合言葉') continue;
    if (String(vals[i][1] == null ? '' : vals[i][1]).trim()) return;
    var abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var hex = (Utilities.getUuid() + Utilities.getUuid()).replace(/[^0-9a-f]/gi, '');
    var key = '';
    for (var j = 0; j < 8; j++) key += abc.charAt(parseInt(hex.substr(j * 2, 2), 16) % 32);
    confSheet.getRange(i + 1, 2, 1, 1).setValues([[key]]);
    return;
  }
}

/** 設定の「スタッフ用の合言葉」が「なし」なら、合言葉なしで開く（住所を知っている人は誰でも使える） */
function isOpenStaffKey_(v) {
  return /^(なし|無し|ナシ|none|off)$/i.test(String(v == null ? '' : v).trim());
}

/** 合言葉の確かめ。まちがいが10分に20回を超えたら、10分のあいだ開けない */
function staffAuth_(conf, key) {
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('staff_fail') || 0);
  if (fails >= 20) return 'locked';
  var want = String(conf.staffKey || '');
  if (isOpenStaffKey_(want)) return 'ok';   // 設定で「なし」にした時は、合言葉なしで開く
  if (want.length < 6) return 'unset';
  var got = String(key == null ? '' : key).trim();
  if (got && got.toUpperCase() === want.toUpperCase()) return 'ok';
  if (!got) return 'bad';   // 何も入れずに開いただけの時は、まちがいに数えない
  cache.put('staff_fail', String(fails + 1), 600);
  return 'bad';
}

/** 管理画面からの呼び出しの入口（合言葉を確かめてから動く） */
function staffApi_(b) {
  b = b || {};
  var conf = readConf_();
  var auth = staffAuth_(conf, b.key);
  if (auth === 'locked') return { ok: false, code: 'locked', message: '合言葉のまちがいが続いたため、10分ほど開けません。' };
  if (auth === 'unset') return { ok: false, code: 'unset', message: '合言葉がまだ決まっていません。予約の表のメニュー「Web予約 → 表を整える」を押すと、設定の表に入ります。' };
  if (auth !== 'ok') return { ok: false, code: 'auth', message: '合言葉がちがいます。' };
  if (b.action === 'staff_month' || b.action === 'staff_month_set') {
    var mnote = b.action === 'staff_month_set' ? staffMonthSet_(b) : '';
    var mv = staffMonth_(b.ym);
    if (mnote) mv.note = mnote;
    return mv;
  }
  var note = '';
  if (b.action === 'staff_set') note = staffSet_(conf, b);
  var view = staffView_(conf);
  if (note) view.note = note;
  if (isOpenStaffKey_(conf.staffKey)) view.open = true;
  return view;
}

/** 管理画面（HTML）から直接呼ぶ入口。受け取るのは JSON の文字 */
function staffCall(raw) {
  try {
    raw = String(raw == null ? '' : raw);
    if (raw.length > 20000) return { ok: false, code: 'invalid', message: '内容が長すぎます。' };
    return staffApi_(JSON.parse(raw || '{}'));
  } catch (err) {
    var errorId = 'E' + Utilities.getUuid().slice(0, 8);
    console.error(errorId, err && err.stack ? err.stack : err);
    return { ok: false, code: 'error', errorId: errorId, message: 'うまく動きませんでした。少し待って、もう一度お試しください。（' + errorId + '）' };
  }
}

/** 管理画面に出す中身。枠ごとの件数と印だけを返す（お名前・電話番号・予定の題名は返さない） */
function staffView_(conf) {
  var today = today_();
  var first = addDays_(today, 1), last = addDays_(today, conf.windowDays);
  var busy = calBusy_(conf, today, addDays_(last, 1), true);
  var dayMap = readDays_(conf, today, addDays_(last, 1), busy);
  var web = usedCounts_(first, last);
  var marks = readMarks_(first, last);
  var wd = ['日', '月', '火', '水', '木', '金', '土'];
  var days = [];
  for (var d = first; d <= last; d = addDays_(d, 1)) {
    var info = dayMap[d] || { t: '', m: '', n: '' };
    var open = CFG.typeSlots[info.t] || [];
    var cells = {};
    ['AM', 'PM'].forEach(function (half) {
      CFG.slots[half].forEach(function (t) {
        var k = d + ' ' + t;
        var w = web[k] || 0, c = busy.used[k] || 0, m = marks[k];
        var p;
        if (open.indexOf(half) < 0) p = 'off';
        else {
          var eff = w + c;
          if (m && m.s === 'x') eff = Math.max(eff, conf.cap);
          else if (m && m.s === 'o' && eff >= conf.cap) eff = conf.cap - 1;
          var rem = conf.cap - eff;
          p = rem <= 0 ? 'x' : (conf.cap >= 2 && rem === 1 ? 'few' : 'o');
        }
        cells[t] = { p: p, m: m ? m.s : '', memo: m ? m.memo : '', web: w, cal: c };
      });
    });
    days.push({ d: d, w: wd[new Date(d + 'T00:00:00Z').getUTCDay()], t: info.t, n: info.n || '', c: cells });
  }
  return { ok: true, today: today, cap: conf.cap, slots: CFG.slots, days: days, name: conf.clinicName,
    at: Utilities.formatDate(new Date(), TZ, 'HH:mm') };
}

/**
 * 管理画面からの変更。changes は [{ d: 日付, t: 時刻, to: 'x'｜'o'｜'auto' }, …]（300件まで）。
 *   x    … 空きなしにする（予約が減っても、開け直すまで × のまま）
 *   o    … 空きありにする（予約が上限に届いている枠は、1件ぶんだけ空ける）
 *   auto … 手の印を消して、件数どおりに戻す
 * 休診の日・半日など、もともと受け付けていない枠は変えない。
 */
function staffSet_(conf, b) {
  var list = Object.prototype.toString.call(b.changes) === '[object Array]' ? b.changes.slice(0, 300) : [];
  var memo = String(b.memo == null ? '' : b.memo).replace(/[\r\n\t]/g, ' ').trim().slice(0, 30);
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  var done = 0, skipped = 0;
  try {
    var today = today_();
    var first = addDays_(today, 1), last = addDays_(today, conf.windowDays);
    var busy = calBusy_(conf, today, addDays_(last, 1), true);
    var dayMap = readDays_(conf, today, addDays_(last, 1), busy);
    var natural = mergeUsed_(usedCounts_(first, last), busy.used);
    var marks = readMarksFull_(today);
    var slots = allSlots_();
    list.forEach(function (ch) {
      var d = String((ch && ch.d) || ''), t = String((ch && ch.t) || ''), to = String((ch && ch.to) || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || slots.indexOf(t) < 0 || ['x', 'o', 'auto'].indexOf(to) < 0) return;
      if (d < first || d > last) { skipped++; return; }
      var half = CFG.slots.AM.indexOf(t) >= 0 ? 'AM' : 'PM';
      var type = dayMap[d] ? dayMap[d].t : '';
      if ((CFG.typeSlots[type] || []).indexOf(half) < 0) { skipped++; return; }
      var k = d + ' ' + t;
      if (to === 'x') marks[k] = { s: 'x', memo: memo };
      else if (to === 'o' && (natural[k] || 0) >= conf.cap) marks[k] = { s: 'o', memo: memo };
      else delete marks[k];
      done++;
    });
    if (done) writeMarks_(marks, today);
  } finally {
    lock.releaseLock();
  }
  if (!list.length) return '';
  return done + ' 枠を変えました。' + (skipped ? '（休診などで受け付けていない ' + skipped + ' 枠は、そのままです）' : '');
}

// ===================== 月の診療予定（管理画面から入れる）
/** 管理画面で選べる月。今月から3か月先まで */
function staffMonths_() {
  var t = today_().split('-'), y = +t[0], m = +t[1], out = [];
  for (var i = 0; i < 4; i++) {
    var mm = m + i, yy = y + Math.floor((mm - 1) / 12);
    mm = ((mm - 1) % 12) + 1;
    out.push(yy + '-' + ('0' + mm).slice(-2));
  }
  return out;
}

/** その月の日ごとの区分（診療日の表のまま）と、祝日の名前。未入力の日には、日曜・祝日だけ「休診日」の案を付ける */
function staffMonth_(ym) {
  var months = staffMonths_();
  ym = String(ym || '');
  if (months.indexOf(ym) < 0) ym = months[1];
  var y = +ym.slice(0, 4), m = +ym.slice(5, 7);
  var raw = readRawDays_(), hol = jpHolidays_(y);
  var wd = ['日', '月', '火', '水', '木', '金', '土'];
  var days = [];
  for (var d = 1; d <= 31; d++) {
    var dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1) break;
    var s = ym + '-' + ('0' + d).slice(-2);
    var r = raw[s], w = dt.getUTCDay();
    var x = { d: s, w: wd[w], t: r ? r.t : '', h: hol[s] || '' };
    if (!x.t && (w === 0 || x.h)) x.s = '休診日';
    days.push(x);
  }
  return { ok: true, mode: 'month', ym: ym, months: months, types: TYPES, days: days };
}

/** 月の区分をまとめて保存する。すでにある日付の行は区分だけ直し、無い日付は下に足す */
function staffMonthSet_(b) {
  var list = Object.prototype.toString.call(b.changes) === '[object Array]' ? b.changes.slice(0, 124) : [];
  var months = staffMonths_();
  var want = {}, n = 0;
  list.forEach(function (ch) {
    var d = String((ch && ch.d) || ''), t = String((ch && ch.t) || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || months.indexOf(d.slice(0, 7)) < 0 || TYPES.indexOf(t) < 0) return;
    if (!want[d]) n++;
    want[d] = t;
  });
  if (!n) return list.length ? '変えられる日がありませんでした。' : '';
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sh = sheet_(SHEET_DAYS);
    if (!sh) { setup(); sh = sheet_(SHEET_DAYS); }
    var last = sh.getLastRow();
    var vals = last >= 2 ? sh.getRange(2, 1, last - 1, 2).getValues() : [];
    vals.forEach(function (r, i) {
      var d = dstr_(r[0]);
      if (want[d] === undefined) return;
      if (String(r[1] || '').trim() !== want[d]) sh.getRange(i + 2, 2, 1, 1).setValues([[want[d]]]);
      delete want[d];
    });
    var add = [], holCache = {};
    Object.keys(want).sort().forEach(function (d) {
      var y = d.slice(0, 4);
      if (!holCache[y]) holCache[y] = jpHolidays_(+y);
      add.push([d, want[d], holCache[y][d] ? '祝日（' + holCache[y][d] + '）' : '']);
    });
    if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, 3).setValues(add);
  } finally {
    lock.releaseLock();
  }
  return n + ' 日分を保存しました。ホームページの予約表にも出ます。';
}

/** 管理画面のページを返す */
function staffPage_() {
  return HtmlService.createHtmlOutput(STAFF_HTML)
    .setTitle('予約状況の管理｜南相馬アニマルクリニック')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 表のメニューから、管理画面の開き方を出す */
function showStaffHelp() {
  setup();
  var conf = readConf_();
  var msg = '管理画面のURL：\n' + WEBAPP_URL + '?page=staff' +
    '\n\n合言葉：' + (conf.staffKey || '（設定の表の「スタッフ用の合言葉」）') +
    '\n\nスマホでは、開いた画面を「ホーム画面に追加」しておくと便利です。';
  SpreadsheetApp.getUi().alert('スタッフ用の管理画面', msg, SpreadsheetApp.getUi().ButtonSet.OK);
}

// >>> STAFF_HTML（apps-script/staff.html から build_staff.py が作る。ここは手で直さない）
var STAFF_HTML = [
  '<!DOCTYPE html>',
  '<html lang="ja">',
  '<head>',
  '<meta charset="utf-8">',
  '<base target="_top">',
  '<title>予約状況の管理</title>',
  '<link href="https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,400..700&family=Noto+Sans+JP:wght@400;500;700&display=swap" rel="stylesheet">',
  '<style>',
  ':root{--ink:#1B2A4A;--text:#33405A;--muted:#5D6B82;--sky:#EAF3FA;--line:#DCE6EF;--accent:#2A6FB0;--accent-d:#1D5590;--pink:#FCEBEE;--red:#C8323C;--amber:#B26A00;--amber-bg:#FFF4D6;--ok-bg:#EEF6FC;--off:#F3F5F8}',
  '*{box-sizing:border-box}',
  'html,body{margin:0;background:#fff}',
  'body{font-family:\'Inter\',\'Noto Sans JP\',\'Hiragino Sans\',sans-serif;font-optical-sizing:auto;color:var(--text);font-size:16px;line-height:1.7;-webkit-text-size-adjust:100%}',
  'button,input,select{font:inherit;color:inherit}',
  '.wrap{max-width:600px;margin:0 auto;padding:14px 14px 60px}',
  '.top{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}',
  '.top h1{font-size:21px;line-height:1.3;margin:0;color:var(--ink);font-weight:700;letter-spacing:.01em}',
  '.top small{display:block;font-size:12.5px;color:var(--muted);font-weight:400;margin-top:2px}',
  '.btn{border:1px solid var(--line);background:#fff;border-radius:12px;padding:10px 14px;min-height:44px;cursor:pointer;font-weight:500;color:var(--ink)}',
  '.btn:active{transform:translateY(1px)}',
  '.btn.pri{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:700}',
  '.btn.red{background:#fff;border-color:#E7B4B8;color:var(--red);font-weight:700}',
  '.btn.sm{padding:6px 12px;min-height:38px;font-size:14px}',
  '.btn[disabled]{opacity:.5;cursor:default}',
  '.card{border:1px solid var(--line);border-radius:16px;padding:16px;margin:12px 0;background:#fff}',
  '.card h2{font-size:18px;margin:0 0 6px;color:var(--ink)}',
  '.card p{margin:0 0 10px}',
  '.login input[type=text]{width:100%;border:1.5px solid var(--line);border-radius:12px;padding:12px 14px;font-size:20px;letter-spacing:.12em;text-transform:uppercase;margin:6px 0 10px}',
  '.login label.keep{display:flex;gap:8px;align-items:center;font-size:14.5px;margin-bottom:12px}',
  '.err{background:var(--pink);color:var(--red);border-radius:12px;padding:10px 14px;font-size:14.5px;margin:10px 0}',
  '.days{display:flex;gap:8px;overflow-x:auto;padding:4px 2px 10px;margin:0 -2px;-webkit-overflow-scrolling:touch;scrollbar-width:thin}',
  '.chip{flex:0 0 auto;width:62px;border:1.5px solid var(--line);background:#fff;border-radius:14px;padding:7px 4px 6px;text-align:center;cursor:pointer;line-height:1.25;position:relative}',
  '.chip b{display:block;font-size:19px;color:var(--ink);font-weight:700}',
  '.chip i{display:block;font-style:normal;font-size:12px;color:var(--muted)}',
  '.chip em{display:block;font-style:normal;font-size:11px;color:var(--muted);margin-top:2px;white-space:nowrap}',
  '.chip.sun i,.chip.sun b{color:var(--red)}',
  '.chip.closed{background:var(--off)}',
  '.chip.closed b{color:#8A95A8}',
  '.chip.on{border-color:var(--accent);background:var(--sky);box-shadow:0 0 0 2px rgba(42,111,176,.18)}',
  '.chip u{position:absolute;top:-6px;right:-4px;text-decoration:none;background:var(--red);color:#fff;border-radius:10px;font-size:11px;font-weight:700;min-width:20px;height:20px;line-height:20px;padding:0 5px}',
  '.mon{font-size:12.5px;color:var(--muted);margin:2px 0 0}',
  '.dayhead{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin:6px 0 2px}',
  '.dayhead h2{font-size:22px;margin:0;color:var(--ink)}',
  '.tag{display:inline-block;border-radius:999px;padding:2px 12px;font-size:13px;font-weight:700;background:var(--sky);color:var(--accent-d)}',
  '.tag.off{background:var(--off);color:#6B768A}',
  '.note{font-size:14px;color:var(--muted);margin:2px 0 8px}',
  '.memo{display:flex;gap:8px;align-items:center;margin:10px 0 4px}',
  '.memo span{font-size:14px;color:var(--muted);white-space:nowrap}',
  '.memo input{flex:1;min-width:0;border:1.5px solid var(--line);border-radius:10px;padding:8px 12px;font-size:16px}',
  '.half{margin-top:14px}',
  '.halfhead{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}',
  '.halfhead h3{font-size:16px;margin:0;color:var(--ink)}',
  '.halfhead div{display:flex;gap:6px}',
  '.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}',
  '.cell{border:2px solid var(--line);border-radius:16px;background:#fff;padding:10px 12px 9px;text-align:left;cursor:pointer;min-height:92px;display:grid;grid-template-columns:1fr auto;grid-template-rows:auto auto 1fr;column-gap:8px;position:relative}',
  '.cell .t{font-size:19px;font-weight:700;color:var(--ink);line-height:1.3}',
  '.cell .mk{grid-row:1 / span 2;grid-column:2;font-size:34px;line-height:1;font-weight:700;align-self:center}',
  '.cell .st{font-size:14.5px;font-weight:700;line-height:1.4}',
  '.cell .why{grid-column:1 / span 2;font-size:12.5px;color:var(--muted);line-height:1.45;margin-top:3px}',
  '.cell.is-o{border-color:#B9D6EE;background:var(--ok-bg)}',
  '.cell.is-o .mk,.cell.is-o .st{color:var(--accent)}',
  '.cell.is-few{border-color:#EBD08F;background:var(--amber-bg)}',
  '.cell.is-few .mk,.cell.is-few .st{color:var(--amber)}',
  '.cell.is-x{border-color:#E7B4B8;background:var(--pink)}',
  '.cell.is-x .mk,.cell.is-x .st{color:var(--red)}',
  '.cell.is-off{background:var(--off);cursor:default}',
  '.cell.is-off .mk,.cell.is-off .st,.cell.is-off .t{color:#8A95A8}',
  '.cell.wait{opacity:.55}',
  '.cell.wait::after{content:\'\';position:absolute;right:10px;bottom:10px;width:16px;height:16px;border:2.5px solid var(--accent);border-right-color:transparent;border-radius:50%;animation:sp .7s linear infinite}',
  '@keyframes sp{to{transform:rotate(360deg)}}',
  '.ask{background:#fff;border:1.5px solid #E7B4B8;border-radius:14px;padding:12px;margin-bottom:10px}',
  '.ask p{margin:0 0 10px;font-size:14.5px}',
  '.ask div{display:flex;gap:8px}',
  '.dayops{display:flex;gap:8px;margin-top:16px}',
  '.dayops .btn{flex:1;white-space:nowrap;font-size:15px;padding:10px 6px}',
  'details.multi{border:1px solid var(--line);border-radius:16px;padding:0 16px;margin:18px 0 12px}',
  'details.multi summary{cursor:pointer;padding:14px 0;font-weight:700;color:var(--ink);list-style:none}',
  'details.multi summary::after{content:\'＋\';float:right;color:var(--muted)}',
  'details.multi[open] summary::after{content:\'－\'}',
  '.row{display:flex;gap:10px;align-items:center;margin:0 0 12px;flex-wrap:wrap}',
  '.row label{font-size:14px;color:var(--muted)}',
  '.row.two label{width:3.5em}',
  '.row.two input{flex:1;min-width:0;max-width:240px}',
  '.row input[type=date]{border:1.5px solid var(--line);border-radius:10px;padding:8px 10px;font-size:16px;min-height:44px}',
  '.seg{display:flex;border:1.5px solid var(--line);border-radius:12px;overflow:hidden}',
  '.seg label{flex:1;text-align:center;padding:9px 14px;font-size:15px;color:var(--ink);cursor:pointer;border-right:1.5px solid var(--line);min-width:72px}',
  '.seg label:last-child{border-right:0}',
  '.seg input{position:absolute;opacity:0;pointer-events:none}',
  '.seg input:checked+span{font-weight:700;color:var(--accent-d)}',
  '.seg label:has(input:checked){background:var(--sky)}',
  '.legend{font-size:13.5px;color:var(--muted);margin-top:18px}',
  '.legend p{margin:0 0 6px}',
  '.legend b{color:var(--ink)}',
  '.toast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);background:var(--ink);color:#fff;border-radius:14px;padding:11px 18px;font-size:14.5px;max-width:92vw;box-shadow:0 6px 24px rgba(27,42,74,.25);opacity:0;pointer-events:none;transition:opacity .2s}',
  '.toast.show{opacity:1}',
  '.bar{height:3px;background:linear-gradient(90deg,var(--accent),#7DB3E0,var(--accent));background-size:200% 100%;animation:bar 1s linear infinite;border-radius:2px;visibility:hidden;margin-bottom:6px}',
  '.bar.on{visibility:visible}',
  '@keyframes bar{to{background-position:-200% 0}}',
  '.foot{margin-top:14px;font-size:13px}',
  '.foot a{color:var(--muted)}',
  '.tabs{display:flex;gap:6px;background:var(--off);border-radius:14px;padding:4px;margin:4px 0 10px}',
  '.tabs button{flex:1;border:0;background:transparent;border-radius:11px;padding:10px 6px;min-height:44px;font-weight:700;color:var(--muted);cursor:pointer}',
  '.tabs button.on{background:#fff;color:var(--ink);box-shadow:0 1px 4px rgba(27,42,74,.12)}',
  '.months{display:flex;gap:8px;overflow-x:auto;padding:2px 0 8px}',
  '.months button{flex:0 0 auto}',
  '.months button.on{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:700}',
  '.pal{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:6px 0 12px}',
  '.pal button{border:2px solid var(--line);background:#fff;border-radius:12px;min-height:46px;padding:6px 4px;font-weight:700;font-size:14.5px;cursor:pointer;line-height:1.25}',
  '.pal button.on{box-shadow:0 0 0 3px rgba(42,111,176,.25);border-color:var(--ink)}',
  '.k-診療日{color:#1B1B1B}.k-看護師対応日{color:#2E8B2E}.k-午前診療{color:#1E73D2}.k-午後診療{color:#E0700F}.k-休診日{color:#D2232A}',
  '.bg-診療日{background:#F2F2F2}.bg-看護師対応日{background:#EAF6E6}.bg-午前診療{background:#E6F0FB}.bg-午後診療{background:#FDF0E2}.bg-休診日{background:#FCE8EA}',
  '.cal{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}',
  '.cal .wh{text-align:center;font-size:12.5px;font-weight:700;color:var(--muted);padding:2px 0}',
  '.cal .wh.sun{color:var(--red)}.cal .wh.sat{color:var(--accent)}',
  '.cal button.dd{border:1.5px solid var(--line);border-radius:10px;min-height:62px;padding:4px 2px;cursor:pointer;background:#fff;text-align:center;line-height:1.2;position:relative}',
  '.cal button.dd b{display:block;font-size:16px;color:var(--ink)}',
  '.cal button.dd span{display:block;font-size:11px;font-weight:700;margin-top:3px;word-break:keep-all}',
  '.cal button.dd.sun b{color:var(--red)}',
  '.cal button.dd.empty{border-style:dashed;background:#fff}',
  '.cal button.dd.empty span{color:#9AA4B5}',
  '.cal button.dd.chg{border-color:var(--ink);border-width:2px}',
  '.cal button.dd.chg::after{content:\'\';position:absolute;top:4px;right:4px;width:7px;height:7px;border-radius:50%;background:var(--accent)}',
  '.cal button.dd i{display:block;font-style:normal;font-size:9.5px;color:var(--red);margin-top:1px}',
  '.sum{font-size:14px;margin:12px 0 4px;background:var(--pink);border-radius:12px;padding:10px 12px;color:var(--ink)}',
  '.sum.warn{background:var(--amber-bg)}',
  '.savebar{position:sticky;bottom:0;margin-top:10px;padding:10px 0;background:#fff}',
  '.savebar .btn{width:100%;font-size:17px;min-height:52px}',
  '[hidden]{display:none !important}',
  '@media (min-width:560px){.grid{grid-template-columns:repeat(4,1fr)}.cell{min-height:112px}}',
  '</style>',
  '</head>',
  '<body>',
  '<div class="wrap">',
  '  <div class="top">',
  '    <h1>予約状況の管理<small id="sub">南相馬アニマルクリニック</small></h1>',
  '    <button class="btn sm" id="reload" type="button" hidden>更新</button>',
  '  </div>',
  '  <div class="bar" id="bar"></div>',
  '',
  '  <div class="card login" id="login" hidden>',
  '    <h2>合言葉を入れてください</h2>',
  '    <p>院長とスタッフだけが使える画面です。合言葉は、予約のスプレッドシートの「設定」にあります。</p>',
  '    <input type="text" id="key" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40" aria-label="合言葉">',
  '    <label class="keep"><input type="checkbox" id="keep" checked> この端末に覚えておく</label>',
  '    <button class="btn pri" id="enter" type="button">開く</button>',
  '    <div class="err" id="loginErr" hidden></div>',
  '  </div>',
  '',
  '  <div class="tabs" id="tabs" hidden>',
  '    <button type="button" data-tab="slot" class="on">枠の開け閉め</button>',
  '    <button type="button" data-tab="month">月の診療予定</button>',
  '  </div>',
  '',
  '  <div id="monthView" hidden>',
  '    <div class="months" id="months"></div>',
  '    <p class="note">① 下の色を選ぶ　② 日付を押す。ホームページの予定表と同じ色です。押した日は、その区分になります。</p>',
  '    <div class="pal" id="pal"></div>',
  '    <div class="cal" id="cal"></div>',
  '    <div class="row" style="margin-top:10px"><button class="btn" id="mfill" type="button">未入力の日を、選んだ色で全部うめる</button></div>',
  '    <div id="msum"></div>',
  '    <p class="note">青い点のある日は、まだ保存していない日です。日曜と祝日には、先に「休診日」を入れてあります。</p>',
  '    <div class="savebar"><button class="btn pri" id="msave" type="button" disabled>保存する</button></div>',
  '  </div>',
  '',
  '  <div id="app" hidden>',
  '    <div class="days" id="days" role="tablist" aria-label="日付"></div>',
  '    <div id="day"></div>',
  '',
  '    <details class="multi" id="multi">',
  '      <summary>複数の日をまとめて閉じる</summary>',
  '      <div class="row two"><label for="mFrom">はじめ</label><input type="date" id="mFrom"></div>',
  '      <div class="row two"><label for="mTo">おわり</label><input type="date" id="mTo"></div>',
  '      <div class="row">',
  '        <div class="seg" role="radiogroup" aria-label="時間帯">',
  '          <label><input type="radio" name="mHalf" value="AM"><span>午前</span></label>',
  '          <label><input type="radio" name="mHalf" value="PM" checked><span>午後</span></label>',
  '          <label><input type="radio" name="mHalf" value="ALL"><span>1日</span></label>',
  '        </div>',
  '      </div>',
  '      <div class="row"><button class="btn red" id="mClose" type="button">× 空きなしにする</button><button class="btn" id="mOpen" type="button">元に戻す</button></div>',
  '      <p class="note">休診日など、もともと受け付けていない枠は変わりません。</p>',
  '    </details>',
  '',
  '    <div class="legend">',
  '      <p><b>◎</b> 空きあり　<b>△</b> 残り1件　<b>×</b> 空きなし　<b>－</b> 受付なし（休診など）</p>',
  '      <p>枠を押すと、◎ と × が入れ替わります。ホームページの予約表には、次に開いた時から出ます。</p>',
  '      <p>Web予約で選べるのは、明日からの日付です。お名前や電話番号は、この画面には出ません。</p>',
  '    </div>',
  '    <p class="foot"><a href="#" id="forget">この端末から合言葉を消す</a></p>',
  '  </div>',
  '</div>',
  '<div class="toast" id="toast" role="status" aria-live="polite"></div>',
  '',
  '<script>',
  '(function () {',
  '  var KEY = \'\', VIEW = null, SEL = \'\', BUSY = false, ASK = \'\';',
  '  var LS = \'msv_staff_key\';',
  '  function $(id) { return document.getElementById(id); }',
  '  function esc(s) { return String(s == null ? \'\' : s).replace(/[&<>"\']/g, function (c) { return { \'&\': \'&amp;\', \'<\': \'&lt;\', \'>\': \'&gt;\', \'"\': \'&quot;\', "\'": \'&#39;\' }[c]; }); }',
  '  function store(v) { try { if (v) localStorage.setItem(LS, v); else localStorage.removeItem(LS); } catch (e) { /* 覚えられない端末では、毎回入れてもらう */ } }',
  '  function stored() { try { return localStorage.getItem(LS) || \'\'; } catch (e) { return \'\'; } }',
  '',
  '  function call(body, cb) {',
  '    body.key = KEY;',
  '    var raw = JSON.stringify(body);',
  '    var fail = { ok: false, code: \'net\', message: \'通信できませんでした。電波の良い所で、もう一度お試しください。\' };',
  '    if (window.google && google.script && google.script.run) {',
  '      google.script.run.withSuccessHandler(function (r) { cb(r || fail); }).withFailureHandler(function () { cb(fail); }).staffCall(raw);',
  '    } else if (window.STAFF_MOCK) {',
  '      setTimeout(function () { cb(window.STAFF_MOCK(JSON.parse(raw))); }, 120);',
  '    } else {',
  '      cb({ ok: false, code: \'net\', message: \'この画面は、公開したWebアプリのURLから開いてください。\' });',
  '    }',
  '  }',
  '  function busy(on) { BUSY = on; $(\'bar\').className = \'bar\' + (on ? \' on\' : \'\'); }',
  '  var toastT = 0;',
  '  function toast(msg) {',
  '    var t = $(\'toast\'); t.textContent = msg; t.className = \'toast show\';',
  '    clearTimeout(toastT); toastT = setTimeout(function () { t.className = \'toast\'; }, 3200);',
  '  }',
  '',
  '  function showLogin(msg) {',
  '    $(\'app\').hidden = true; $(\'tabs\').hidden = true; $(\'monthView\').hidden = true; $(\'reload\').hidden = true; $(\'login\').hidden = false;',
  '    var e = $(\'loginErr\'); e.hidden = !msg; e.textContent = msg || \'\';',
  '    $(\'key\').value = \'\';',
  '  }',
  '  function onResult(r, quiet) {',
  '    busy(false);',
  '    if (!r || !r.ok) {',
  '      var code = r && r.code;',
  '      if (code === \'auth\' || code === \'unset\' || code === \'locked\') { if (code === \'auth\') { KEY = \'\'; store(\'\'); } showLogin(r.message); return false; }',
  '      toast((r && r.message) || \'うまく動きませんでした。\');',
  '      render();',
  '      return false;',
  '    }',
  '    VIEW = r;',
  '    if (!SEL || !dayOf(SEL)) {',
  '      SEL = r.days.length ? r.days[0].d : \'\';',
  '      for (var i = 0; i < r.days.length; i++) if (r.days[i].t && r.days[i].t !== \'休診日\') { SEL = r.days[i].d; break; }   // はじめは、いちばん近い受付日',
  '    }',
  '    $(\'login\').hidden = true; $(\'tabs\').hidden = false; if (TAB === \'slot\') $(\'app\').hidden = false; $(\'reload\').hidden = false;',
  '    $(\'forget\').hidden = !!r.open;   // 合言葉なしの時は「合言葉を消す」を出さない',
  '    $(\'sub\').textContent = (r.name || \'南相馬アニマルクリニック\') + \'・\' + r.at + \' 時点\';',
  '    render();',
  '    if (r.note && !quiet) toast(r.note);',
  '    return true;',
  '  }',
  '  function load() { busy(true); call({ action: \'staff_get\' }, function (r) { onResult(r, true); }); }',
  '  function send(changes, memo) {',
  '    if (BUSY || !changes.length) return;',
  '    busy(true); ASK = \'\';',
  '    call({ action: \'staff_set\', changes: changes, memo: memo || \'\' }, function (r) { onResult(r, false); });',
  '  }',
  '',
  '  function dayOf(d) { if (!VIEW) return null; for (var i = 0; i < VIEW.days.length; i++) if (VIEW.days[i].d === d) return VIEW.days[i]; return null; }',
  '  function typeShort(t) {',
  '    return { \'診療日\': \'診療\', \'午前診療\': \'午前のみ\', \'午後診療\': \'午後のみ\', \'看護師対応日\': \'看護師\', \'看護師（午前）\': \'看護師 午前\', \'看護師（午後）\': \'看護師 午後\', \'休診日\': \'休診\' }[t] || \'未入力\';',
  '  }',
  '  function jdate(d) { var p = d.split(\'-\'); return (+p[1]) + \'月\' + (+p[2]) + \'日\'; }',
  '',
  '  function render() {',
  '    if (!VIEW) return;',
  '    var h = \'\', lastMon = \'\';',
  '    VIEW.days.forEach(function (x) {',
  '      var manual = 0, k;',
  '      for (k in x.c) if (x.c[k].m === \'x\') manual++;',
  '      var closed = x.t === \'休診日\' || !x.t;',
  '      var mon = x.d.slice(5, 7);',
  '      h += \'<button type="button" role="tab" class="chip\' + (x.w === \'日\' ? \' sun\' : \'\') + (closed ? \' closed\' : \'\') + (x.d === SEL ? \' on\' : \'\') + \'" data-d="\' + x.d + \'" aria-selected="\' + (x.d === SEL) + \'">\' +',
  '        \'<i>\' + (mon !== lastMon ? (+mon) + \'月 \' : \'\') + x.w + \'</i><b>\' + (+x.d.slice(8)) + \'</b><em>\' + esc(typeShort(x.t)) + \'</em>\' + (manual ? \'<u aria-label="手で閉じた枠 \' + manual + \'">\' + manual + \'</u>\' : \'\') + \'</button>\';',
  '      lastMon = mon;',
  '    });',
  '    $(\'days\').innerHTML = h;',
  '    var on = $(\'days\').querySelector(\'.chip.on\');',
  '    if (on && on.scrollIntoView && !render.done) { on.scrollIntoView({ inline: \'center\', block: \'nearest\' }); }',
  '    render.done = true;',
  '',
  '    var x = dayOf(SEL);',
  '    if (!x) { $(\'day\').innerHTML = \'\'; return; }',
  '    var closed = x.t === \'休診日\' || !x.t;',
  '    var memoVal = ($(\'memo\') && $(\'memo\').value) || \'\';',
  '    var out = \'<div class="dayhead"><h2>\' + jdate(x.d) + \'（\' + x.w + \'）</h2><span class="tag\' + (closed ? \' off\' : \'\') + \'">\' + esc(x.t || \'区分が未入力\') + \'</span></div>\';',
  '    if (x.n) out += \'<p class="note">\' + esc(x.n) + \'</p>\';',
  '    if (!x.t) out += \'<p class="note">「診療日」の表に区分が入っていないため、Web予約は受け付けていません。</p>\';',
  '    else if (closed && !x.n) out += \'<p class="note">休診日のため、Web予約は受け付けていません。</p>\';',
  '    if (!closed) out += \'<div class="memo"><span>メモ</span><input type="text" id="memo" maxlength="30" placeholder="例：往診・オペ（入れなくても大丈夫）" value="\' + esc(memoVal) + \'"></div>\';',
  '    [[\'AM\', \'午前\'], [\'PM\', \'午後\']].forEach(function (hf) {',
  '      var any = false;',
  '      VIEW.slots[hf[0]].forEach(function (t) { if (x.c[t].p !== \'off\') any = true; });',
  '      out += \'<div class="half"><div class="halfhead"><h3>\' + hf[1] + \'</h3>\' +',
  '        (any ? \'<div><button type="button" class="btn sm red" data-bulk="\' + hf[0] + \'" data-to="x">\' + hf[1] + \'を閉じる</button><button type="button" class="btn sm" data-bulk="\' + hf[0] + \'" data-to="auto">戻す</button></div>\' : \'\') +',
  '        \'</div>\';',
  '      VIEW.slots[hf[0]].forEach(function (t) {',
  '        if (ASK === t) out += \'<div class="ask"><p>\' + t + \' は、予約が上限の \' + VIEW.cap + \'件まで入っています。<br>1件ぶんだけ空けますか？</p><div><button type="button" class="btn pri sm" data-force="\' + t + \'">1件ぶん空ける</button><button type="button" class="btn sm" data-cancel="1">やめる</button></div></div>\';',
  '      });',
  '      out += \'<div class="grid">\';',
  '      VIEW.slots[hf[0]].forEach(function (t) {',
  '        var c = x.c[t], n = c.web + c.cal;',
  '        var mk = { o: \'◎\', few: \'△\', x: \'×\', off: \'－\' }[c.p];',
  '        var st = { o: \'空きあり\', few: \'残り1件\', x: \'空きなし\', off: \'受付なし\' }[c.p];',
  '        var why = \'\';',
  '        if (c.p === \'off\') why = \'\';',
  '        else if (c.m === \'x\') why = \'手で閉じています\' + (c.memo ? \'（\' + c.memo + \'）\' : \'\');',
  '        else if (c.m === \'o\' && n >= VIEW.cap) why = \'手で1件ぶん空けています\';',
  '        if (c.p !== \'off\' && n) why += (why ? \'・\' : \'\') + \'予約 \' + n + \'件\' + (c.web && c.cal ? \'（Web \' + c.web + \'・カレンダー \' + c.cal + \'）\' : (c.web ? \'（Web）\' : \'（カレンダー）\'));',
  '        if (c.p === \'x\' && !c.m) why = \'予約 \' + n + \'件で満員\';',
  '        out += \'<button type="button" class="cell is-\' + c.p + \'" data-t="\' + t + \'"\' + (c.p === \'off\' ? \' disabled\' : \'\') +',
  '          \' aria-label="\' + t + \' \' + st + \'"><span class="t">\' + t + \'</span><span class="mk" aria-hidden="true">\' + mk + \'</span><span class="st">\' + st + \'</span><span class="why">\' + esc(why) + \'</span></button>\';',
  '      });',
  '      out += \'</div></div>\';',
  '    });',
  '    if (!closed) out += \'<div class="dayops"><button type="button" class="btn red" data-bulk="ALL" data-to="x">1日すべて閉じる</button><button type="button" class="btn" data-bulk="ALL" data-to="auto">1日を元に戻す</button></div>\';',
  '    $(\'day\').innerHTML = out;',
  '',
  '    var first = VIEW.days.length ? VIEW.days[0].d : \'\', last = VIEW.days.length ? VIEW.days[VIEW.days.length - 1].d : \'\';',
  '    [\'mFrom\', \'mTo\'].forEach(function (id) { var el = $(id); el.min = first; el.max = last; if (!el.value) el.value = SEL || first; });',
  '  }',
  '',
  '  function memo() { var m = $(\'memo\'); return m ? m.value.trim() : \'\'; }',
  '  function slotsOf(half) { return half === \'ALL\' ? VIEW.slots.AM.concat(VIEW.slots.PM) : VIEW.slots[half]; }',
  '',
  '  $(\'days\').addEventListener(\'click\', function (e) {',
  '    var b = e.target.closest ? e.target.closest(\'.chip\') : null;',
  '    if (!b || BUSY) return;',
  '    SEL = b.getAttribute(\'data-d\'); ASK = \'\';',
  '    var m = $(\'memo\'); if (m) m.value = \'\';',
  '    $(\'mFrom\').value = SEL; $(\'mTo\').value = SEL;',
  '    render();',
  '  });',
  '  $(\'day\').addEventListener(\'click\', function (e) {',
  '    if (BUSY || !e.target.closest) return;',
  '    var x = dayOf(SEL); if (!x) return;',
  '    var f = e.target.closest(\'[data-force]\');',
  '    if (f) { send([{ d: SEL, t: f.getAttribute(\'data-force\'), to: \'o\' }], memo()); return; }',
  '    if (e.target.closest(\'[data-cancel]\')) { ASK = \'\'; render(); return; }',
  '    var bulk = e.target.closest(\'[data-bulk]\');',
  '    if (bulk) {',
  '      var to = bulk.getAttribute(\'data-to\');',
  '      send(slotsOf(bulk.getAttribute(\'data-bulk\')).filter(function (t) { return x.c[t].p !== \'off\'; }).map(function (t) { return { d: SEL, t: t, to: to }; }), memo());',
  '      return;',
  '    }',
  '    var cell = e.target.closest(\'.cell\');',
  '    if (!cell || cell.disabled) return;',
  '    var t = cell.getAttribute(\'data-t\'), c = x.c[t];',
  '    if (c.p === \'x\' && !c.m) { ASK = ASK === t ? \'\' : t; render(); return; }   // 件数でうまっている枠は、確かめてから空ける',
  '    cell.className += \' wait\';',
  '    send([{ d: SEL, t: t, to: c.p === \'x\' ? \'o\' : \'x\' }], memo());',
  '  });',
  '  function multi(to) {',
  '    if (BUSY || !VIEW) return;',
  '    var a = $(\'mFrom\').value, b = $(\'mTo\').value;',
  '    if (!a || !b) { toast(\'はじめの日と、おわりの日を選んでください。\'); return; }',
  '    if (b < a) { var s = a; a = b; b = s; }',
  '    var half = \'PM\', r = document.getElementsByName(\'mHalf\');',
  '    for (var i = 0; i < r.length; i++) if (r[i].checked) half = r[i].value;',
  '    var list = [];',
  '    VIEW.days.forEach(function (x) {',
  '      if (x.d < a || x.d > b) return;',
  '      slotsOf(half).forEach(function (t) { if (x.c[t].p !== \'off\') list.push({ d: x.d, t: t, to: to }); });',
  '    });',
  '    if (!list.length) { toast(\'その期間に、変えられる枠がありません。\'); return; }',
  '    send(list, memo());',
  '  }',
  '  $(\'mClose\').addEventListener(\'click\', function () { multi(\'x\'); });',
  '  $(\'mOpen\').addEventListener(\'click\', function () { multi(\'auto\'); });',
  '  $(\'reload\').addEventListener(\'click\', function () { if (BUSY) return; if (TAB === \'month\') { if (MV) loadMonth(MV.ym); } else load(); });',
  '  $(\'forget\').addEventListener(\'click\', function (e) { e.preventDefault(); KEY = \'\'; store(\'\'); VIEW = null; showLogin(\'\'); });',
  '  function enter() {',
  '    var v = $(\'key\').value.trim();',
  '    if (!v || BUSY) return;',
  '    KEY = v;',
  '    busy(true);',
  '    call({ action: \'staff_get\' }, function (r) { if (onResult(r, true) && $(\'keep\').checked) store(KEY); });',
  '  }',
  '  $(\'enter\').addEventListener(\'click\', enter);',
  '  $(\'key\').addEventListener(\'keydown\', function (e) { if (e.key === \'Enter\') enter(); });',
  '',
  '',
  '  // ===== 月の診療予定 =====',
  '  var TAB = \'slot\', MV = null, PEN = {}, BRUSH = \'診療日\';',
  '  var SHORT = { \'診療日\': \'診療\', \'看護師対応日\': \'看護師\', \'午前診療\': \'午前\', \'午後診療\': \'午後\', \'休診日\': \'休診\' };',
  '  var ORDER = [\'診療日\', \'看護師対応日\', \'午前診療\', \'午後診療\', \'休診日\'];',
  '  function setTab(t) {',
  '    TAB = t;',
  '    var bs = $(\'tabs\').querySelectorAll(\'button\');',
  '    for (var i = 0; i < bs.length; i++) bs[i].className = bs[i].getAttribute(\'data-tab\') === t ? \'on\' : \'\';',
  '    $(\'app\').hidden = t !== \'slot\'; $(\'monthView\').hidden = t !== \'month\';',
  '    if (t === \'month\' && !MV) loadMonth(\'\');',
  '  }',
  '  function pendingCount() { return Object.keys(PEN).length; }',
  '  function loadMonth(ym) {',
  '    if (pendingCount() && !confirmLeave()) return;',
  '    busy(true);',
  '    call({ action: \'staff_month\', ym: ym }, onMonth);',
  '  }',
  '  function confirmLeave() { return window.confirm(\'保存していない変更があります。保存せずに移りますか？\'); }',
  '  function onMonth(r) {',
  '    busy(false);',
  '    if (!r || !r.ok) {',
  '      var code = r && r.code;',
  '      if (code === \'auth\' || code === \'unset\' || code === \'locked\') { showLogin(r.message); return; }',
  '      toast((r && r.message) || \'うまく動きませんでした。\'); return;',
  '    }',
  '    MV = r; PEN = {};',
  '    r.days.forEach(function (x) { if (!x.t && x.s) PEN[x.d] = x.s; });   // 日曜・祝日の案を先に入れておく',
  '    if (r.note) toast(r.note);',
  '    renderMonth();',
  '  }',
  '  function curType(x) { return PEN[x.d] !== undefined ? PEN[x.d] : x.t; }',
  '  function renderMonth() {',
  '    if (!MV) return;',
  '    var mh = \'\';',
  '    MV.months.forEach(function (ym) { mh += \'<button type="button" class="btn sm\' + (ym === MV.ym ? \' on\' : \'\') + \'" data-ym="\' + ym + \'">\' + (+ym.slice(0, 4)) + \'年\' + (+ym.slice(5)) + \'月</button>\'; });',
  '    $(\'months\').innerHTML = mh;',
  '    var ph = \'\';',
  '    ORDER.forEach(function (t) { ph += \'<button type="button" class="bg-\' + t + \' k-\' + t + (t === BRUSH ? \' on\' : \'\') + \'" data-brush="\' + t + \'">\' + t + \'</button>\'; });',
  '    $(\'pal\').innerHTML = ph;',
  '    var wh = [\'日\', \'月\', \'火\', \'水\', \'木\', \'金\', \'土\'];',
  '    var ch = \'\';',
  '    wh.forEach(function (w, i) { ch += \'<div class="wh\' + (i === 0 ? \' sun\' : i === 6 ? \' sat\' : \'\') + \'">\' + w + \'</div>\'; });',
  '    var lead = wh.indexOf(MV.days[0].w);',
  '    for (var i = 0; i < lead; i++) ch += \'<div></div>\';',
  '    var offs = [], empty = 0;',
  '    MV.days.forEach(function (x) {',
  '      var t = curType(x), dn = +x.d.slice(8);',
  '      if (t === \'休診日\') offs.push(dn);',
  '      if (!t) empty++;',
  '      ch += \'<button type="button" class="dd\' + (x.w === \'日\' || x.h ? \' sun\' : \'\') + (t ? \' bg-\' + t : \' empty\') + (PEN[x.d] !== undefined ? \' chg\' : \'\') + \'" data-day="\' + x.d + \'" aria-label="\' + (+x.d.slice(5, 7)) + \'月\' + dn + \'日 \' + (t || \'未入力\') + \'">\' +',
  '        \'<b>\' + dn + \'</b><span class="\' + (t ? \'k-\' + t : \'\') + \'">\' + (t ? SHORT[t] : \'未入力\') + \'</span>\' + (x.h ? \'<i>\' + esc(x.h) + \'</i>\' : \'\') + \'</button>\';',
  '    });',
  '    $(\'cal\').innerHTML = ch;',
  '    var m = +MV.ym.slice(5);',
  '    var sum = \'<div class="sum">\' + m + \'月の休診日は \' + (offs.length ? offs.join(\'・\') + \' 日\' : \'まだありません\') + \'</div>\';',
  '    if (empty) sum += \'<div class="sum warn">まだ入っていない日が \' + empty + \' 日あります。入っていない日は、Web予約を受け付けません。</div>\';',
  '    $(\'msum\').innerHTML = sum;',
  '    var n = pendingCount();',
  '    $(\'mfill\').disabled = !empty;',
  '    $(\'mfill\').textContent = empty ? \'未入力の \' + empty + \' 日を「\' + BRUSH + \'」でうめる\' : \'未入力の日はありません\';',
  '    $(\'msave\').disabled = !n;',
  '    $(\'msave\').textContent = n ? \'保存する（\' + n + \' 日分）\' : \'保存ずみ\';',
  '  }',
  '  $(\'tabs\').addEventListener(\'click\', function (e) {',
  '    var b = e.target.closest && e.target.closest(\'[data-tab]\');',
  '    if (!b || BUSY) return;',
  '    var t = b.getAttribute(\'data-tab\');',
  '    if (t === TAB) return;',
  '    if (TAB === \'month\' && pendingCount() && !confirmLeave()) return;',
  '    if (TAB === \'month\') { MV = null; PEN = {}; }',
  '    setTab(t);',
  '    if (t === \'slot\') load();   // 月の予定を変えた後は、枠の画面も新しくする',
  '  });',
  '  $(\'monthView\').addEventListener(\'click\', function (e) {',
  '    if (BUSY || !e.target.closest) return;',
  '    var ym = e.target.closest(\'[data-ym]\');',
  '    if (ym) { if (ym.getAttribute(\'data-ym\') !== MV.ym) loadMonth(ym.getAttribute(\'data-ym\')); return; }',
  '    var br = e.target.closest(\'[data-brush]\');',
  '    if (br) { BRUSH = br.getAttribute(\'data-brush\'); renderMonth(); return; }',
  '    var dd = e.target.closest(\'[data-day]\');',
  '    if (dd) {',
  '      var d = dd.getAttribute(\'data-day\'), x = null;',
  '      MV.days.forEach(function (y) { if (y.d === d) x = y; });',
  '      if (!x) return;',
  '      if (x.t === BRUSH) delete PEN[d];   // 表と同じ区分に戻したら、変更なし',
  '      else PEN[d] = BRUSH;',
  '      renderMonth();',
  '    }',
  '  });',
  '  $(\'mfill\').addEventListener(\'click\', function () {',
  '    if (BUSY || !MV) return;',
  '    MV.days.forEach(function (x) { if (!curType(x)) PEN[x.d] = BRUSH; });',
  '    renderMonth();',
  '  });',
  '  $(\'msave\').addEventListener(\'click\', function () {',
  '    if (BUSY || !MV) return;',
  '    var ch = Object.keys(PEN).map(function (d) { return { d: d, t: PEN[d] }; });',
  '    if (!ch.length) return;',
  '    busy(true);',
  '    call({ action: \'staff_month_set\', ym: MV.ym, changes: ch }, onMonth);',
  '  });',
  '  window.addEventListener(\'beforeunload\', function (e) { if (TAB === \'month\' && pendingCount()) { e.preventDefault(); e.returnValue = \'\'; } });',
  '',
  '  KEY = stored();',
  '  load();   // 合言葉なしの設定なら、そのまま開く。要る時は、入力の画面になる',
  '})();',
  '</script>',
  '</body>',
  '</html>'
].join('\n');
// <<< STAFF_HTML

// ===================== 設定・道具 =====================

function readConf_() {
  var conf = {};
  Object.keys(DEFAULTS).forEach(function (k) { conf[k] = DEFAULTS[k]; });
  var sh = sheet_(SHEET_CONF);
  if (sh && sh.getLastRow() >= 1) {
    sh.getRange(1, 1, sh.getLastRow(), 2).getValues().forEach(function (r) {
      var k = String(r[0]).trim();
      if (k && r[1] !== '' && r[1] != null) conf[k] = r[1];
    });
  }
  var cap = Math.round(Number(conf['1枠の上限']));
  var win = Math.round(Number(conf['受付する日数']));
  return {
    notify: String(conf['通知先メール']).trim() || DEFAULTS['通知先メール'],
    cap: cap >= 1 && cap <= 10 ? cap : DEFAULTS['1枠の上限'],
    windowDays: win >= 7 && win <= 90 ? win : DEFAULTS['受付する日数'],
    clinicName: String(conf['病院名']).trim() || DEFAULTS['病院名'],
    tel: String(conf['電話番号']).trim() || DEFAULTS['電話番号'],
    holidaysClosed: !/^(いいえ|しない|no|false|0)$/i.test(String(conf['祝日は休診']).trim()),
    calOn: !/^(いいえ|しない|no|false|0)$/i.test(String(conf['カレンダー連携']).trim()),
    calId: String(conf['カレンダーID'] == null ? '' : conf['カレンダーID']).trim(),
    staffKey: String(conf['スタッフ用の合言葉'] == null ? '' : conf['スタッフ用の合言葉']).trim()
  };
}

function sheet_(name) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name); }

function dstr_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    if (isNaN(v.getTime())) return '';
    return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  }
  var m = String(v).trim().replace(/[\/.年月]/g, '-').replace(/日/g, '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  return m ? m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : '';
}

function tstr_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    var tz = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone() || TZ;
    return Utilities.formatDate(v, tz, 'HH:mm');
  }
  var m = String(v).trim().replace(/^'/, '').match(/^(\d{1,2}):(\d{2})/);
  return m ? ('0' + m[1]).slice(-2) + ':' + m[2] : '';
}

function addDays_(s, n) {
  var p = s.split('-');
  var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n));
  return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function fail_(err) {
  var errorId = 'E' + Utilities.getUuid().slice(0, 8);
  console.error(errorId, err && err.stack ? err.stack : err);
  return { ok: false, code: 'error', errorId: errorId, message: 'うまく受け付けられませんでした。お手数ですが、お電話でご連絡ください。' };
}

// ===================== スタッフ向けメニュー =====================

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Web予約')
    .addItem('来月の日付を「診療日」に入れる', 'addNextMonth')
    .addItem('今月の日付を「診療日」に入れる', 'addThisMonth')
    .addSeparator()
    .addItem('カレンダー連携を始める（初回に1回）', 'enableCalendarSync')
    .addItem('予約の表をカレンダーへ反映する', 'syncCalendar')
    .addSeparator()
    .addItem('スタッフ用の管理画面の開き方', 'showStaffHelp')
    .addItem('表を整える（初回・崩れた時）', 'setup')
    .addToUi();
}

function addThisMonth() { addMonth_(0); }
function addNextMonth() { addMonth_(1); }

/** 指定した月の日付を「診療日」の表に足す（すでにある日付は足さない）。日曜と祝日は「休診日」を仮に入れる。 */
function addMonth_(offset) {
  setup();
  var now = new Date(Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'12:00:00"));
  var y = now.getFullYear(), m = now.getMonth() + offset;
  var first = new Date(Date.UTC(y, m, 1));
  var sh = sheet_(SHEET_DAYS);
  var have = readRawDays_();
  var hol = jpHolidays_(first.getUTCFullYear());
  var existing = {};
  if (sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().forEach(function (r) { existing[dstr_(r[0])] = 1; });
  var rows = [];
  for (var d = new Date(first); d.getUTCMonth() === first.getUTCMonth(); d.setUTCDate(d.getUTCDate() + 1)) {
    var s = d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
    if (existing[s] || have[s]) continue;
    if (hol[s]) rows.push([s, '休診日', '祝日（' + hol[s] + '）']);
    else rows.push([s, d.getUTCDay() === 0 ? '休診日' : '', '']);
  }
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, 3).setValues(rows);
  SpreadsheetApp.getActiveSpreadsheet().toast('日付を ' + rows.length + ' 日分 入れました。「区分」を選んでください。', 'Web予約', 6);
}

/** 4つの表を用意して、見出し・選べる項目・書式を整える（何度実行しても大丈夫） */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var req = ss.getSheetByName(SHEET_REQ) || ss.insertSheet(SHEET_REQ);
  if (req.getLastRow() === 0) req.appendRow(REQ_HEADERS);
  ensureCalHeader_();
  req.setFrozenRows(1);
  req.getRange(1, 1, 1, REQ_HEADERS.length).setFontWeight('bold').setBackground('#EAF3FA');
  req.getRange(2, 1, 1000, REQ_HEADERS.length).setNumberFormat('@');
  req.getRange(2, COL['状態'] + 1, 1000, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(STATES, true).setAllowInvalid(false).build());

  var days = ss.getSheetByName(SHEET_DAYS) || ss.insertSheet(SHEET_DAYS);
  if (days.getLastRow() === 0) days.appendRow(['日付', '区分', 'メモ']);
  days.setFrozenRows(1);
  days.getRange(1, 1, 1, 3).setFontWeight('bold').setBackground('#EAF3FA');
  days.getRange(2, 1, 500, 1).setNumberFormat('@');
  days.getRange(2, 2, 500, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(TYPES, true).setAllowInvalid(false).build());

  var off = ss.getSheetByName(SHEET_OFF) || ss.insertSheet(SHEET_OFF);
  if (off.getLastRow() === 0) off.appendRow(OFF_HEADERS);
  off.setFrozenRows(1);
  off.getRange(1, 1, 1, OFF_HEADERS.length).setFontWeight('bold').setBackground('#FDEDEF');
  var offRows = Math.max(1, off.getMaxRows() - 1);
  off.getRange(2, 1, offRows, 2).setNumberFormat('yyyy/mm/dd').setDataValidation(
    SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).build());
  off.getRange(2, 3, offRows, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(OFF_KINDS, true).setAllowInvalid(false).build());

  var conf = ss.getSheetByName(SHEET_CONF) || ss.insertSheet(SHEET_CONF);
  var haveKeys = {};
  if (conf.getLastRow() >= 1) conf.getRange(1, 1, conf.getLastRow(), 1).getValues().forEach(function (r) { haveKeys[String(r[0]).trim()] = 1; });
  Object.keys(DEFAULTS).forEach(function (k) { if (!haveKeys[k]) conf.appendRow([k, DEFAULTS[k]]); });
  ensureStaffKey_(conf);

  var mark = ss.getSheetByName(SHEET_MARK) || ss.insertSheet(SHEET_MARK);
  if (mark.getLastRow() === 0) mark.appendRow(MARK_HEADERS);
  mark.setFrozenRows(1);
  mark.getRange(1, 1, 1, MARK_HEADERS.length).setFontWeight('bold').setBackground('#FFF4D6');
  mark.getRange(2, 1, 1000, 2).setNumberFormat('@');
  mark.getRange(2, 3, 1000, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(MARK_STATES, true).setAllowInvalid(false).build());
  // 「カレンダーID」は空のままで、自分のメインのカレンダーを使う
  conf.getRange(1, 1, conf.getLastRow(), 1).setFontWeight('bold');
}
