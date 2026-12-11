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
 *   診療日 … 日付と区分（診療日/午前診療/午後診療/看護師対応日/休診日）。スタッフが月に1回入れる
 *   設定   … 通知先メール・1枠の上限・受付する日数など
 */

var TZ = 'Asia/Tokyo';
var SHEET_REQ = '予約';
var SHEET_DAYS = '診療日';
var SHEET_CONF = '設定';

var REQ_HEADERS = ['受付番号', '受付日時', '状態', '内容', '第1希望日', '第1希望時刻', '第2希望日', '第2希望時刻',
  '確定日', '確定時刻', '当院のご利用', 'お名前', 'ふりがな', '電話番号', 'メール', 'ご連絡の方法',
  '動物の種類', '動物のお名前', '年齢', '体重', '症状・ご相談', '経路', 'メモ'];
var COL = {}; REQ_HEADERS.forEach(function (h, i) { COL[h] = i; });

var STATES = ['仮予約', '確定', 'キャンセル'];
var TYPES = ['診療日', '午前診療', '午後診療', '看護師対応日', '休診日'];

var CFG = {
  slots: { AM: ['10:00', '10:30', '11:00', '11:30'], PM: ['14:00', '14:30', '15:00', '15:30'] },
  typeSlots: { '診療日': ['AM', 'PM'], '午前診療': ['AM'], '午後診療': ['PM'], '看護師対応日': ['AM', 'PM'], '休診日': [] },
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
  '電話番号': '0244-32-1583'
};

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
  var today = dstr_(new Date());
  var last = addDays_(today, conf.windowDays + 1);
  var days = [];
  var map = readDays_();
  Object.keys(map).sort().forEach(function (d) {
    if (d >= today && d <= last) days.push({ d: d, t: map[d].t, m: map[d].m });
  });
  return {
    ok: true, today: today, days: days, used: usedCounts_(today, last), cap: conf.cap,
    cfg: { slots: CFG.slots, typeSlots: CFG.typeSlots, vetTypes: CFG.vetTypes, windowDays: conf.windowDays, cap: conf.cap, menus: CFG.menus }
  };
}

function readDays_() {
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
  var id, c2note = '';
  try {
    var conf = readConf_();
    var today = dstr_(new Date());
    var dayMap = readDays_();
    var used = usedCounts_(today, addDays_(today, conf.windowDays + 1));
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
    sheet_(SHEET_REQ).appendRow(row.map(cellSafe_));
    cache.put(rlKey, String(n + 1), 1800);
  } finally {
    lock.releaseLock();
  }

  var info = { id: id, menu: menu.name, c1: b.c1, c2: c2, f: f, conf: readConf_() };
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
    tel: String(conf['電話番号']).trim() || DEFAULTS['電話番号']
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
    .addItem('表を整える（初回・崩れた時）', 'setup')
    .addToUi();
}

function addThisMonth() { addMonth_(0); }
function addNextMonth() { addMonth_(1); }

/** 指定した月の日付を「診療日」の表に足す（すでにある日付は足さない）。日曜は「休診日」を仮に入れる。 */
function addMonth_(offset) {
  setup();
  var now = new Date(Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'12:00:00"));
  var y = now.getFullYear(), m = now.getMonth() + offset;
  var first = new Date(Date.UTC(y, m, 1));
  var sh = sheet_(SHEET_DAYS);
  var have = readDays_();
  var existing = {};
  if (sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().forEach(function (r) { existing[dstr_(r[0])] = 1; });
  var rows = [];
  for (var d = new Date(first); d.getUTCMonth() === first.getUTCMonth(); d.setUTCDate(d.getUTCDate() + 1)) {
    var s = d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
    if (existing[s] || have[s]) continue;
    rows.push([s, d.getUTCDay() === 0 ? '休診日' : '', '']);
  }
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, 3).setValues(rows);
  SpreadsheetApp.getActiveSpreadsheet().toast('日付を ' + rows.length + ' 日分 入れました。「区分」を選んでください。', 'Web予約', 6);
}

/** 3つの表を用意して、見出し・選べる項目・書式を整える（何度実行しても大丈夫） */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var req = ss.getSheetByName(SHEET_REQ) || ss.insertSheet(SHEET_REQ);
  if (req.getLastRow() === 0) req.appendRow(REQ_HEADERS);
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

  var conf = ss.getSheetByName(SHEET_CONF) || ss.insertSheet(SHEET_CONF);
  if (conf.getLastRow() === 0) {
    Object.keys(DEFAULTS).forEach(function (k) { conf.appendRow([k, DEFAULTS[k]]); });
    conf.getRange(1, 1, Object.keys(DEFAULTS).length, 1).setFontWeight('bold');
  }
}
