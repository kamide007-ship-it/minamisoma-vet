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
 *   設定     … 通知先メール・1枠の上限・受付する日数・祝日は休診にするか・カレンダー連携 など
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
  'カレンダーID': ''
};

var CAL_TAG = 'webRsv';          // Web予約が作った予定の目印（この予定は、カレンダー側では数えない）
var CAL_EMOJI = { '犬': '🐩', '猫': '🐈‍⬛', 'うさぎ': '🐇', 'フェレット': '🐾', '小鳥': '🐦', 'ハムスター': '🐹', 'モルモット': '🐹' };

var SPECIES = ['犬', '猫', 'うさぎ', 'フェレット', '小鳥', 'ハムスター', 'モルモット', 'その他'];

// ===================== 入り口 =====================

function doGet(e) {
  try {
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
  return {
    ok: true, today: today, days: days, used: mergeUsed_(usedCounts_(today, last), busy.used), cap: conf.cap,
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
    var used = mergeUsed_(usedCounts_(today, lastDay), busy.used);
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
    calId: String(conf['カレンダーID'] == null ? '' : conf['カレンダーID']).trim()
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
  // 「カレンダーID」は空のままで、自分のメインのカレンダーを使う
  conf.getRange(1, 1, conf.getLastRow(), 1).setFontWeight('bold');
}
