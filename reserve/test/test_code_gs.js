// Apps Script（Code.gs）を、Google の道具をまねた「模擬の表」で動かして確かめる。
// 使い方: node reserve/test/test_code_gs.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');

function fmt(date, tz, pattern) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(date).reduce((a, p) => (a[p.type] = p.value, a), {});
  const hh = parts.hour === '24' ? '00' : parts.hour;
  return pattern.replace("'T'", 'T').replace('yyyy', parts.year).replace('yy', parts.year.slice(2))
    .replace('MM', parts.month).replace('dd', parts.day).replace('HH', hh).replace('mm', parts.minute).replace(':ss', ':00');
}

function localYmd(date) {
  return date.getFullYear() + '-' + ('0' + (date.getMonth() + 1)).slice(-2) + '-' + ('0' + date.getDate()).slice(-2);
}

function makeEnv() {
  const sheets = {};
  function Sheet(name) {
    this.name = name; this.rows = [];
  }
  Sheet.prototype.getLastRow = function () { return this.rows.length; };
  Sheet.prototype.getMaxRows = function () { return Math.max(1000, this.rows.length); };
  Sheet.prototype.appendRow = function (r) { this.rows.push(r.slice()); };
  Sheet.prototype.getRange = function (r, c, nr, nc) {
    const sh = this;
    nr = nr || 1; nc = nc || 1;
    return {
      getValues() {
        const out = [];
        for (let i = 0; i < nr; i++) {
          const row = sh.rows[r - 1 + i] || [];
          out.push(Array.from({ length: nc }, (_, j) => (row[c - 1 + j] === undefined ? '' : row[c - 1 + j])));
        }
        return out;
      },
      setValues(v) {
        v.forEach((row, i) => {
          const target = sh.rows[r - 1 + i] || (sh.rows[r - 1 + i] = []);
          row.forEach((x, j) => { target[c - 1 + j] = x; });
        });
        return this;
      },
      setFontWeight() { return this; }, setBackground() { return this; }, setNumberFormat() { return this; }, setDataValidation() { return this; }
    };
  };
  Sheet.prototype.setFrozenRows = function () {};
  const ss = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (sheets[n] = new Sheet(n)),
    getUrl: () => 'https://docs.google.com/spreadsheets/d/TEST',
    getSpreadsheetTimeZone: () => 'Asia/Tokyo',
    toast: () => {}
  };
  const mails = [];
  const cacheStore = {};
  // 模擬のカレンダー
  const cal = { events: [], broken: false, name: 'clinic@example.com', triggers: [] };
  let evSeq = 0;
  function Ev(o) { Object.assign(this, { id: 'ev' + (++evSeq) + '@google.com', tags: {}, deleted: false }, o); }
  Ev.prototype.getTag = function (k) { return this.tags[k] || null; };
  Ev.prototype.setTag = function (k, v) { this.tags[k] = v; return this; };
  Ev.prototype.getTitle = function () { return this.title; };
  Ev.prototype.setTitle = function (v) { this.title = v; return this; };
  Ev.prototype.isAllDayEvent = function () { return !!this.allDay; };
  Ev.prototype.getAllDayStartDate = function () { return new Date(this.d0 + 'T00:00:00+09:00'); };
  Ev.prototype.getAllDayEndDate = function () { return new Date(addDays(this.d1 || this.d0, 1) + 'T00:00:00+09:00'); };
  Ev.prototype.setAllDayDate = function (date) { this.d0 = localYmd(date); this.d1 = this.d0; return this; };
  Ev.prototype.getStartTime = function () { return this.start; };
  Ev.prototype.getEndTime = function () { return this.end; };
  Ev.prototype.getId = function () { return this.id; };
  Ev.prototype.deleteEvent = function () { this.deleted = true; };
  const calObj = {
    getName: () => cal.name,
    getEvents: (a, b) => {
      if (cal.broken) throw new Error('calendar down');
      return cal.events.filter((e) => !e.deleted && (e.allDay
        ? new Date(e.d0 + 'T00:00:00+09:00') < b && new Date(addDays(e.d1 || e.d0, 1) + 'T00:00:00+09:00') > a
        : e.start < b && e.end > a));
    },
    createAllDayEvent: (title, date, opt) => {
      if (cal.broken) throw new Error('calendar down');
      const d = localYmd(date);
      const ev = new Ev({ title, allDay: true, d0: d, d1: d, description: (opt || {}).description || '' });
      cal.events.push(ev); return ev;
    },
    getEventById: (id) => cal.events.find((e) => e.id === id && !e.deleted) || null
  };
  cal.add = (o) => { const ev = new Ev(o); cal.events.push(ev); return ev; };
  cal.allDay = (d, title, d1) => cal.add({ title, allDay: true, d0: d, d1: d1 || d });
  cal.timed = (d, from, to, title) => cal.add({ title, allDay: false, start: new Date(d + 'T' + from + ':00+09:00'), end: new Date(d + 'T' + to + ':00+09:00') });
  const ctx = {
    console: { error() {}, log() {} },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      newDataValidation: () => { const b = { requireValueInList: () => b, requireDate: () => b, setAllowInvalid: () => b, build: () => ({}) }; return b; },
      getUi: () => ({ createMenu: () => { const m = { addItem: () => m, addSeparator: () => m, addToUi: () => m }; return m; } })
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cacheStore ? cacheStore[k] : null), put: (k, v) => { cacheStore[k] = v; }, remove: (k) => { delete cacheStore[k]; } }) },
    MailApp: { sendEmail: (o) => mails.push(o) },
    CalendarApp: {
      getDefaultCalendar: () => { if (cal.broken) throw new Error('calendar down'); return calObj; },
      getCalendarById: (id) => { cal.askedId = id; return calObj; }
    },
    Session: { getScriptTimeZone: () => 'Asia/Tokyo' },
    ScriptApp: {
      getProjectTriggers: () => cal.triggers.slice(),
      deleteTrigger: (tr) => { cal.triggers = cal.triggers.filter((x) => x !== tr); },
      newTrigger: (fn) => { const b = { forSpreadsheet: () => b, onEdit: () => b, create: () => { const tr = { getHandlerFunction: () => fn }; cal.triggers.push(tr); return tr; } }; return b; }
    },
    Utilities: { formatDate: fmt, getUuid: () => '12345678-aaaa-bbbb-cccc-1234567890ab' },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ content: s, setMimeType() { return this; } }) },
    HtmlService: { createHtmlOutput: (html) => { const o = { html, title: '', meta: {}, setTitle(x) { o.title = x; return o; }, addMetaTag(k, v) { o.meta[k] = v; return o; } }; return o; } }
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: 'Code.gs' });
  ctx.setup();
  return { ctx, sheets, mails, cal, cacheStore };
}

function jstToday() { return fmt(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd'); }
function addDays(s, n) {
  const p = s.split('-').map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
  return d.toISOString().slice(0, 10);
}
function post(env, body) {
  return JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify(body) } }).content);
}
function get(env) { return JSON.parse(env.ctx.doGet({ parameter: { action: 'availability' } }).content); }

function baseBody(d, over) {
  return Object.assign({
    v: 1, menu: 'general', c1: { d, t: '10:00' }, c2: null, visit: '初めて', owner: '南相馬 花子', kana: 'みなみそうま はなこ',
    tel: '090-1234-5678', email: 'hana@example.com', contact: 'どちらでも', species: '犬', speciesOther: '',
    petName: 'ココ', age: '3歳', weight: '4.2kg', note: '昨日から吐いています', website: '', elapsed: 9000, from: ''
  }, over || {});
}

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok  -', name); }

const today = jstToday();
const d1 = addDays(today, 2);   // 診療日
const dNurse = addDays(today, 3); // 看護師対応日
const dAm = addDays(today, 4);  // 午前診療
const dFar = addDays(today, 40); // 受付期間の外

function freshEnv() {
  const env = makeEnv();
  // 祝日で結果が日によって変わらないよう、ここまでの試験は祝日の休みを切っておく（祝日は下の試験で確かめる）
  env.sheets['設定'].rows.forEach((r) => { if (r[0] === '祝日は休診') r[1] = 'いいえ'; });
  const days = env.sheets['診療日'];
  days.appendRow([d1, '診療日', '']);
  days.appendRow([dNurse, '看護師対応日', '']);
  days.appendRow([dAm, '午前診療', '']);
  days.appendRow([dFar, '診療日', '']);
  return env;
}

test('空き状況：受付期間内の日だけを返し、個人情報は返さない', () => {
  const env = freshEnv();
  post(env, baseBody(d1));
  const a = get(env);
  assert.strictEqual(a.ok, true);
  assert.strictEqual(a.today, today);
  const ds = a.days.map((x) => x.d);
  assert.ok(ds.includes(d1) && ds.includes(dNurse) && !ds.includes(dFar));
  assert.strictEqual(a.used[d1 + ' 10:00'], 1);
  assert.strictEqual(a.cap, 2);
  const txt = JSON.stringify(a);
  assert.ok(!txt.includes('090-1234-5678') && !txt.includes('花子'), '個人情報が含まれている');
  assert.strictEqual(a.cfg.menus.length, 9);
});

test('申し込み：表に1行残り、受付番号が付き、病院と飼い主さんにメールが届く', () => {
  const env = freshEnv();
  const r = post(env, baseBody(d1));
  assert.strictEqual(r.ok, true);
  assert.ok(/^W\d{6}-001$/.test(r.id), r.id);
  const rows = env.sheets['予約'].rows;
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[1][0], r.id);
  assert.strictEqual(rows[1][2], '仮予約');
  assert.strictEqual(env.mails.length, 2);
  assert.strictEqual(env.mails[0].to, 'minamisoma.vet@gmail.com');
  assert.strictEqual(env.mails[0].replyTo, 'hana@example.com');
  assert.strictEqual(env.mails[1].to, 'hana@example.com');
  const r2 = post(env, baseBody(d1, { tel: '080-1111-2222', c1: { d: d1, t: '10:30' } }));
  assert.ok(/-002$/.test(r2.id), r2.id);
});

test('いたずら送信（見えない欄・早すぎる送信）は保存しない', () => {
  const env = freshEnv();
  assert.strictEqual(post(env, baseBody(d1, { website: 'http://spam' })).ok, true);
  assert.strictEqual(post(env, baseBody(d1, { elapsed: 1200 })).ok, true);
  assert.strictEqual(env.sheets['予約'].rows.length, 1);
  assert.strictEqual(env.mails.length, 0);
});

test('入力の確かめ：電話番号・メール連絡時のアドレス・種類', () => {
  const env = freshEnv();
  let r = post(env, baseBody(d1, { tel: '12345' }));
  assert.strictEqual(r.code, 'invalid');
  assert.ok(r.message.includes('電話番号'));
  r = post(env, baseBody(d1, { contact: 'メール', email: '' }));
  assert.ok(r.message.includes('メールアドレス'));
  r = post(env, baseBody(d1, { species: 'ライオン' }));
  assert.ok(r.message.includes('動物の種類'));
  r = post(env, baseBody(d1, { tel: '０９０－１２３４－５６７８' }));
  assert.strictEqual(r.ok, true, '全角の電話番号も受け付ける');
});

test('獣医師の診察は看護師対応日に入れない（看護師の内容は入れる）', () => {
  const env = freshEnv();
  assert.strictEqual(post(env, baseBody(dNurse)).code, 'closed');
  assert.strictEqual(post(env, baseBody(dNurse, { menu: 'medicine' })).ok, true);
});

test('午前診療の日の午後、休みの日、受付期間の外は入れない', () => {
  const env = freshEnv();
  assert.strictEqual(post(env, baseBody(dAm, { c1: { d: dAm, t: '14:00' } })).code, 'closed');
  assert.strictEqual(post(env, baseBody(dFar, { c1: { d: dFar, t: '10:00' } })).code, 'closed');
  assert.strictEqual(post(env, baseBody(today, { c1: { d: today, t: '10:00' } })).code, 'closed', '当日はWebでは受けない');
});

test('1枠の上限に達したら「満員」で返す。キャンセルは数えない', () => {
  const env = freshEnv();
  assert.ok(post(env, baseBody(d1, { tel: '090-0000-0001' })).ok);
  assert.ok(post(env, baseBody(d1, { tel: '090-0000-0002' })).ok);
  assert.strictEqual(post(env, baseBody(d1, { tel: '090-0000-0003' })).code, 'full');
  env.sheets['予約'].rows[1][2] = 'キャンセル';
  assert.ok(post(env, baseBody(d1, { tel: '090-0000-0004' })).ok);
});

test('確定日時が入っていれば、第1希望ではなく確定日時で数える', () => {
  const env = freshEnv();
  post(env, baseBody(d1));
  const row = env.sheets['予約'].rows[1];
  row[8] = d1; row[9] = '11:00';
  const a = get(env);
  assert.strictEqual(a.used[d1 + ' 11:00'], 1);
  assert.ok(!a.used[d1 + ' 10:00']);
});

test('数式として動く文字は、そのまま表に入れない', () => {
  const env = freshEnv();
  post(env, baseBody(d1, { owner: '=HYPERLINK("http://x","y")', note: '+1 test' }));
  const row = env.sheets['予約'].rows[1];
  assert.ok(row[11].startsWith("'="), row[11]);
  assert.ok(row[20].startsWith("'+"), row[20]);
});

test('同じ電話番号から30分に4回目は止める', () => {
  const env = freshEnv();
  for (let i = 0; i < 3; i++) assert.ok(post(env, baseBody(d1, { c1: { d: d1, t: ['10:00', '10:30', '11:00'][i] } })).ok);
  assert.strictEqual(post(env, baseBody(d1, { c1: { d: d1, t: '11:30' } })).code, 'rate');
});

test('受け付けられない第2希望は外して、メモに残す', () => {
  const env = freshEnv();
  const r = post(env, baseBody(d1, { c2: { d: dNurse, t: '10:00' } }));
  assert.strictEqual(r.ok, true);
  const row = env.sheets['予約'].rows[1];
  assert.strictEqual(row[6], '');
  assert.ok(row[22].includes('第2希望'));
});

test('壊れた送信や長すぎる送信でも、落ちずに分かる返事をする', () => {
  const env = freshEnv();
  const bad = JSON.parse(env.ctx.doPost({ postData: { contents: '{bad json' } }).content);
  assert.strictEqual(bad.ok, false);
  assert.ok(/^E/.test(bad.errorId));
  const long = JSON.parse(env.ctx.doPost({ postData: { contents: 'x'.repeat(30000) } }).content);
  assert.strictEqual(long.code, 'invalid');
});

// ===================== 祝日・休業予定 =====================

test('祝日の計算：2026年と2027年（振替休日・国民の休日を含む）', () => {
  const env = makeEnv();
  const h26 = env.ctx.jpHolidays_(2026);
  assert.deepStrictEqual(Object.keys(h26).sort(), [
    '2026-01-01', '2026-01-12', '2026-02-11', '2026-02-23', '2026-03-20', '2026-04-29', '2026-05-03', '2026-05-04',
    '2026-05-05', '2026-05-06', '2026-07-20', '2026-08-11', '2026-09-21', '2026-09-22', '2026-09-23', '2026-10-12',
    '2026-11-03', '2026-11-23']);
  assert.strictEqual(h26['2026-05-06'], '振替休日');
  assert.strictEqual(h26['2026-09-22'], '国民の休日');
  const h27 = env.ctx.jpHolidays_(2027);
  assert.strictEqual(h27['2027-01-11'], '成人の日');
  assert.strictEqual(h27['2027-03-21'], '春分の日');
  assert.strictEqual(h27['2027-03-22'], '振替休日');
  assert.strictEqual(h27['2027-09-23'], '秋分の日');
  assert.ok(!h27['2027-09-22'], '2027年は国民の休日にならない');
});

function fixedEnv(todayStr) {
  const env = makeEnv();
  env.ctx.today_ = () => todayStr;
  return env;
}

test('祝日は、診療日の表で「診療日」でも予約を受けない（設定で切れる）', () => {
  const env = fixedEnv('2026-12-20');
  const days = env.sheets['診療日'];
  days.appendRow(['2027-01-01', '診療日', '']);   // 元日
  days.appendRow(['2026-12-28', '診療日', '']);
  let a = get(env);
  const jan1 = a.days.find((x) => x.d === '2027-01-01');
  assert.strictEqual(jan1.t, '休診日');
  assert.strictEqual(jan1.n, '元日');
  assert.strictEqual(post(env, baseBody('2027-01-01')).code, 'closed');
  assert.strictEqual(post(env, baseBody('2026-12-28')).ok, true);
  env.sheets['設定'].rows.forEach((r) => { if (r[0] === '祝日は休診') r[1] = 'いいえ'; });
  a = get(env);
  assert.strictEqual(a.days.find((x) => x.d === '2027-01-01').t, '診療日');
});

test('診療日の表にまだ入っていない祝日も「休み」として返す', () => {
  const env = fixedEnv('2026-12-20');
  const a = get(env);
  const jan1 = a.days.find((x) => x.d === '2027-01-01');
  assert.ok(jan1 && jan1.t === '休診日' && jan1.n === '元日');
  assert.ok(!a.days.find((x) => x.d === '2026-12-28'), '入っていない普通の日は返さない（受け付けない）');
});

test('休業予定の「休診」は期間の全日を休みにし、お知らせを返す', () => {
  const env = fixedEnv('2026-12-01');
  const days = env.sheets['診療日'];
  ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-14'].forEach((d) => days.appendRow([d, '診療日', '']));
  env.sheets['休業予定'].appendRow(['2026/12/10', '2026/12/12', '休診', '学会のため']);
  const a = get(env);
  ['2026-12-10', '2026-12-11', '2026-12-12'].forEach((d) => {
    const x = a.days.find((y) => y.d === d);
    assert.strictEqual(x.t, '休診日', d);
    assert.strictEqual(x.n, '学会のため');
  });
  assert.strictEqual(a.days.find((x) => x.d === '2026-12-14').t, '診療日');
  assert.strictEqual(post(env, baseBody('2026-12-11')).code, 'closed');
  assert.strictEqual(post(env, baseBody('2026-12-14')).ok, true);
});

test('午前休み・午後休みは、その半日だけ受けない（看護師対応日も）', () => {
  const env = fixedEnv('2026-12-01');
  const days = env.sheets['診療日'];
  days.appendRow(['2026-12-08', '診療日', '']);
  days.appendRow(['2026-12-09', '診療日', '']);
  days.appendRow(['2026-12-15', '看護師対応日', '']);
  days.appendRow(['2026-12-16', '午前診療', '']);
  const off = env.sheets['休業予定'];
  off.appendRow(['2026-12-08', '', '午前休み', '']);
  off.appendRow(['2026-12-09', '2026-12-09', '午後休み', '院長外出']);
  off.appendRow(['2026-12-15', '', '午前休み', '']);
  off.appendRow(['2026-12-16', '', '午前休み', '']);
  const a = get(env);
  const t = (d) => a.days.find((x) => x.d === d).t;
  assert.strictEqual(t('2026-12-08'), '午後診療');
  assert.strictEqual(t('2026-12-09'), '午前診療');
  assert.strictEqual(a.days.find((x) => x.d === '2026-12-09').n, '院長外出');
  assert.strictEqual(t('2026-12-15'), '看護師（午後）');
  assert.strictEqual(t('2026-12-16'), '休診日');
  assert.strictEqual(JSON.stringify(a.cfg.typeSlots['看護師（午後）']), '["PM"]');
  assert.strictEqual(post(env, baseBody('2026-12-08', { c1: { d: '2026-12-08', t: '10:00' } })).code, 'closed');
  assert.strictEqual(post(env, baseBody('2026-12-08', { tel: '090-0000-0101', c1: { d: '2026-12-08', t: '14:00' } })).ok, true);
  assert.strictEqual(post(env, baseBody('2026-12-09', { tel: '090-0000-0102', c1: { d: '2026-12-09', t: '14:00' } })).code, 'closed');
  assert.strictEqual(post(env, baseBody('2026-12-15', { tel: '090-0000-0103', menu: 'medicine', c1: { d: '2026-12-15', t: '10:00' } })).code, 'closed');
  assert.strictEqual(post(env, baseBody('2026-12-15', { tel: '090-0000-0104', menu: 'medicine', c1: { d: '2026-12-15', t: '14:00' } })).ok, true);
  assert.strictEqual(post(env, baseBody('2026-12-15', { tel: '090-0000-0105', c1: { d: '2026-12-15', t: '14:00' } })).code, 'closed', '看護師の日に獣医師の診察は入れない');
});

test('「祝日でも診療」と入れた祝日は、診療日の表どおりに受ける', () => {
  const env = fixedEnv('2026-12-28');
  env.sheets['診療日'].appendRow(['2027-01-11', '午前診療', '']);   // 成人の日
  env.sheets['休業予定'].appendRow(['2027-01-11', '', '祝日でも診療', '']);
  const a = get(env);
  assert.strictEqual(a.days.find((x) => x.d === '2027-01-11').t, '午前診療');
  assert.strictEqual(post(env, baseBody('2027-01-11')).ok, true);
});

test('休業予定の表が壊れていても落ちない（区分の無い行・日付の無い行・逆の期間）', () => {
  const env = fixedEnv('2026-12-01');
  env.sheets['診療日'].appendRow(['2026-12-10', '診療日', '']);
  env.sheets['診療日'].appendRow(['2026-12-11', '診療日', '']);
  const off = env.sheets['休業予定'];
  off.appendRow(['2026-12-10', '', '？', 'x']);
  off.appendRow(['', '2026-12-10', '休診', 'x']);
  off.appendRow(['2026-12-11', '2026-12-10', '休診', '']);
  const a = get(env);
  assert.strictEqual(a.ok, true);
  assert.strictEqual(a.days.find((x) => x.d === '2026-12-10').t, '休診日', '逆の期間は入れ替えて使う');
  assert.strictEqual(a.days.find((x) => x.d === '2026-12-11').n, 'お休み');
});

test('表を整えると、休業予定の表と「祝日は休診」の設定が足される（今ある設定は消さない）', () => {
  const env = makeEnv();
  assert.strictEqual(JSON.stringify(env.sheets['休業予定'].rows[0]), JSON.stringify(['開始日', '終了日', '区分', 'お知らせ（Web予約に表示）']));
  const conf = env.sheets['設定'];
  conf.rows = conf.rows.filter((r) => r[0] !== '祝日は休診');
  conf.rows.forEach((r) => { if (r[0] === '1枠の上限') r[1] = 3; });
  env.ctx.setup();
  assert.ok(conf.rows.some((r) => r[0] === '祝日は休診' && r[1] === 'はい'));
  assert.ok(conf.rows.some((r) => r[0] === '1枠の上限' && r[1] === 3));
  assert.strictEqual(conf.rows.filter((r) => r[0] === '1枠の上限').length, 1);
});

test('来月の日付を入れる時、日曜と祝日に「休診日」を仮に入れる', () => {
  const env = makeEnv();
  env.ctx.addMonth_(1);
  const rows = env.sheets['診療日'].rows.slice(1);
  assert.ok(rows.length >= 28);
  const y = +rows[0][0].slice(0, 4);
  const hol = env.ctx.jpHolidays_(y);
  rows.forEach((r) => {
    const sunday = new Date(r[0] + 'T00:00:00Z').getUTCDay() === 0;
    if (hol[r[0]]) {
      assert.strictEqual(r[1], '休診日', r[0]);
      assert.ok(r[2].includes(hol[r[0]]), r[0]);
    } else {
      assert.strictEqual(r[1], sunday ? '休診日' : '', r[0]);
    }
  });
});

// ===================== Googleカレンダーとの連携 =====================

test('カレンダー：題名の頭の時刻を枠に数える（10:15 は 10:00 の枠・範囲・「16時」）。題名や電話番号は返さない', () => {
  const env = freshEnv();
  env.cal.allDay(d1, '10:00🐩【初】山田様　口臭6歳　090-0000-1111');
  env.cal.allDay(d1, '10:15🐈‍⬛佐藤　♂陰部から出血');
  env.cal.allDay(d1, '１１：００🐩鈴木ポチ　水下痢');
  env.cal.allDay(d1, '15:30〜16:00業者さん見積もり');
  env.cal.allDay(d1, '14時半 業者さん');
  env.cal.allDay(d1, '16時ミーティング');          // 枠の外
  const a = get(env);
  assert.strictEqual(a.used[d1 + ' 10:00'], 2);
  assert.strictEqual(a.used[d1 + ' 11:00'], 1);
  assert.strictEqual(a.used[d1 + ' 15:30'], 1);
  assert.strictEqual(a.used[d1 + ' 14:30'], 1);
  assert.ok(!a.used[d1 + ' 15:00'] && !a.used[d1 + ' 10:30']);
  const txt = JSON.stringify(a);
  assert.ok(!txt.includes('山田') && !txt.includes('0000-1111') && !txt.includes('佐藤') && !txt.includes('業者'), 'カレンダーの中身が外に出ている');
});

test('カレンダー：時刻の無い予定・スタッフの休み・何日も続く予定は数えない', () => {
  const env = freshEnv();
  env.cal.allDay(d1, '田中さん手術');
  env.cal.allDay(d1, 'スタッフ休み');
  env.cal.allDay(d1, '午後 高橋くん抜歯1、歯石1');
  env.cal.allDay(addDays(d1, -1), '渡辺モモ ホテル8:30-14:00', addDays(d1, 10));
  const a = get(env);
  assert.deepStrictEqual(a.used, {});
  assert.strictEqual(a.days.find((x) => x.d === d1).t, '診療日');
});

test('カレンダー：題名の途中の「10:30頃来院」「午後2時ごろ」も数える。預かりの時間・電話番号・何日も続く予定は読まない', () => {
  const env = freshEnv();
  env.cal.allDay(d1, '山田様　13歳の子スケーリング10:30頃来院');
  env.cal.allDay(d1, '佐藤タマ ワクチン 午後２時ごろ');
  env.cal.allDay(d1, '鈴木ポチ 爪切り 11時半予約');
  env.cal.allDay(d1, '田中さん 15:00来院 090-0000-1111');
  const a = get(env);
  assert.strictEqual(a.used[d1 + ' 10:30'], 1);
  assert.strictEqual(a.used[d1 + ' 14:00'], 1);
  assert.strictEqual(a.used[d1 + ' 11:30'], 1);
  assert.strictEqual(a.used[d1 + ' 15:00'], 1);
  assert.strictEqual(Object.keys(a.used).length, 4);

  const env2 = freshEnv();
  env2.cal.allDay(d1, '渡辺モモ ホテル8:30-14:00');                       // 預かりの時間
  env2.cal.allDay(d1, '高橋様 電話 0244-10-3000 折り返し');                // 電話番号
  env2.cal.allDay(d1, '小林ハナ 13歳 体重10.30kg');                        // 年齢・体重
  env2.cal.allDay(addDays(d1, -1), '中村タロ 預かり 10:30頃お迎え', addDays(d1, 3)); // 何日も続く予定
  env2.cal.allDay(d1, '伊藤様 110:30頃');                                  // 時刻ではない数字
  assert.deepStrictEqual(get(env2).used, {});
});

test('カレンダー：時刻つきの予定は、重なる枠を1件ずつ数える', () => {
  const env = freshEnv();
  env.cal.timed(d1, '14:00', '15:00', '打ち合わせ');
  env.cal.timed(d1, '11:40', '12:30', '来客');
  const a = get(env);
  assert.strictEqual(a.used[d1 + ' 14:00'], 1);
  assert.strictEqual(a.used[d1 + ' 14:30'], 1);
  assert.ok(!a.used[d1 + ' 15:00']);
  assert.strictEqual(a.used[d1 + ' 11:30'], 1);
});

test('カレンダー：「休診」の予定の日は受けない。「午後休診」は午後だけ', () => {
  const env = freshEnv();
  env.cal.allDay(d1, '臨時休診（学会）');
  env.cal.allDay(dNurse, '午後休診');
  const a = get(env);
  const x = a.days.find((y) => y.d === d1);
  assert.strictEqual(x.t, '休診日');
  assert.ok(x.n);
  assert.strictEqual(a.days.find((y) => y.d === dNurse).t, '看護師（午前）');
  assert.strictEqual(post(env, baseBody(d1)).code, 'closed');
  assert.strictEqual(post(env, baseBody(dNurse, { menu: 'nail', c1: { d: dNurse, t: '14:00' } })).code, 'closed');
  assert.ok(post(env, baseBody(dNurse, { menu: 'nail', c1: { d: dNurse, t: '10:00' } })).ok);
});

test('カレンダー：「年末年始休業」のように「休業」と書いた予定も、期間の全日を受けない。「冬休み」「スタッフ休み」では止めない', () => {
  const env = freshEnv();
  env.cal.allDay(d1, '年末年始休業', dNurse);
  env.cal.allDay(dAm, '冬休み');
  env.cal.allDay(dAm, 'スタッフ休み');
  const a = get(env);
  assert.strictEqual(a.days.find((x) => x.d === d1).t, '休診日');
  assert.strictEqual(a.days.find((x) => x.d === dNurse).t, '休診日');
  assert.strictEqual(a.days.find((x) => x.d === dAm).t, '午前診療');
  assert.strictEqual(post(env, baseBody(dNurse, { menu: 'nail', c1: { d: dNurse, t: '10:00' } })).code, 'closed');
});

test('カレンダーで枠がうまっていたら、申し込みは「満員」で返す', () => {
  const env = freshEnv();
  env.cal.allDay(d1, '10:00🐩中村タロ 皮下点滴');
  env.cal.allDay(d1, '10:15🐩小林ハナ　再診');
  const r = post(env, baseBody(d1));
  assert.strictEqual(r.code, 'full');
  assert.ok(post(env, baseBody(d1, { c1: { d: d1, t: '10:30' } })).ok);
});

test('申し込みが入ると、カレンダーに【Web仮】の予定ができる。二重には数えない', () => {
  const env = freshEnv();
  const r = post(env, baseBody(d1, { c2: { d: d1, t: '11:00' } }));
  assert.ok(r.ok);
  assert.strictEqual(env.cal.events.length, 1);
  const ev = env.cal.events[0];
  assert.strictEqual(ev.title, '10:00🐩【Web仮】【初】南相馬 花子様 ココ　一般診療・体調の相談');
  assert.strictEqual(ev.d0, d1);
  assert.ok(ev.allDay);
  assert.strictEqual(ev.tags.webRsv, r.id);
  assert.ok(ev.description.includes('090-1234-5678') && ev.description.includes(r.id) && ev.description.includes('11:00'));
  const row = env.sheets['予約'].rows[1];
  assert.strictEqual(row[23], ev.id);
  assert.strictEqual(env.sheets['予約'].rows[0][23], 'カレンダーの予定ID');
  const a = get(env);
  assert.strictEqual(a.used[d1 + ' 10:00'], 1, '表とカレンダーで二重に数えている');
  assert.ok(!JSON.stringify(a).includes('花子'));
});

test('表で「確定」にすると【Web】になり確定日時へ動く。「キャンセル」にすると予定が消える', () => {
  const env = freshEnv();
  const r1 = post(env, baseBody(d1, { tel: '090-0000-0001' }));
  const r2 = post(env, baseBody(d1, { tel: '090-0000-0002', c1: { d: d1, t: '11:00' }, species: '猫', visit: '2回目以降' }));
  assert.ok(r1.ok && r2.ok);
  const rows = env.sheets['予約'].rows;
  env.cal.events[0].title = env.cal.events[0].title + '　※保険証あり';   // スタッフの書き足し
  rows[1][2] = '確定'; rows[1][8] = dAm; rows[1][9] = '11:30';
  rows[2][2] = 'キャンセル';
  env.ctx.onEditSync({ range: { getSheet: () => ({ getName: () => '予約' }), getColumn: () => 3, getNumColumns: () => 1 } });
  const ev1 = env.cal.events[0], ev2 = env.cal.events[1];
  assert.strictEqual(ev1.title, '11:30🐩【Web】【初】南相馬 花子様 ココ　一般診療・体調の相談　※保険証あり');
  assert.strictEqual(ev1.d0, dAm);
  assert.ok(ev2.deleted);
  assert.strictEqual(rows[2][23], '');
  // 関係のない列の書きかえでは動かない／もう一度動かしても変わらない
  assert.strictEqual(env.ctx.syncCalendar_(), 0);
});

test('「カレンダー連携を始める」で、予定の無い申し込みに予定を作り、自動反映を登録する（何度押しても1つ）', () => {
  const env = freshEnv();
  env.cal.broken = true;
  const r = post(env, baseBody(d1));
  assert.ok(r.ok, 'カレンダーが落ちていても、申し込みは受け付ける');
  assert.strictEqual(env.cal.events.length, 0);
  assert.strictEqual(env.mails.length, 2);
  env.cal.broken = false;
  env.ctx.enableCalendarSync();
  env.ctx.enableCalendarSync();
  assert.strictEqual(env.cal.triggers.length, 1);
  assert.strictEqual(env.cal.events.length, 1);
  assert.strictEqual(env.sheets['予約'].rows[1][23], env.cal.events[0].id);
});

test('カレンダーを読めない時も、空き状況は今までどおり返す', () => {
  const env = freshEnv();
  env.cal.broken = true;
  const a = get(env);
  assert.ok(a.ok);
  assert.ok(a.days.find((x) => x.d === d1));
});

test('設定で「カレンダー連携」を「いいえ」にすると、読みも書きもしない', () => {
  const env = freshEnv();
  env.sheets['設定'].rows.forEach((r) => { if (r[0] === 'カレンダー連携') r[1] = 'いいえ'; });
  env.cal.allDay(d1, '10:00🐩中村タロ');
  env.cal.allDay(d1, '臨時休診');
  const a = get(env);
  assert.deepStrictEqual(a.used, {});
  assert.strictEqual(a.days.find((x) => x.d === d1).t, '診療日');
  assert.ok(post(env, baseBody(d1)).ok);
  assert.strictEqual(env.cal.events.length, 2);
});

test('カレンダーの読みは2分ためる。申し込みの時は読み直す', () => {
  const env = freshEnv();
  get(env);
  env.cal.allDay(d1, '10:00A'); env.cal.allDay(d1, '10:20B');
  assert.ok(!get(env).used[d1 + ' 10:00'], 'ためた結果を使う');
  assert.strictEqual(post(env, baseBody(d1)).code, 'full', '申し込みの時は読み直す');
});

// ===================== 枠の開け閉め・スタッフ用の管理画面 =====================

function keyOf(env) { return env.sheets['設定'].rows.find((r) => r[0] === 'スタッフ用の合言葉')[1]; }
function staff(env, body, key) {
  return JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify(Object.assign({ key: key === undefined ? keyOf(env) : key }, body)) } }).content);
}
function cellOf(view, d, t) { return view.days.find((x) => x.d === d).c[t]; }
function markRows(env) { return env.sheets['枠の開け閉め'].rows.slice(1).filter((r) => r[0]); }

test('表を整えると、合言葉（8文字）と「枠の開け閉め」の表ができる。今ある合言葉は変えない', () => {
  const env = freshEnv();
  const k = keyOf(env);
  assert.ok(/^[A-HJ-NP-Z2-9]{8}$/.test(k), '合言葉の形: ' + k);
  assert.strictEqual(env.sheets['枠の開け閉め'].rows[0].join('|'), '日付|時刻|状態|メモ|変更日時');
  env.sheets['設定'].rows.find((r) => r[0] === 'スタッフ用の合言葉')[1] = 'JIBUNDE99';
  env.ctx.setup();
  assert.strictEqual(keyOf(env), 'JIBUNDE99');
});

test('管理画面：合言葉が無い・ちがう時は何も返さず、何も変えない。20回まちがえると10分開けない', () => {
  const env = freshEnv();
  const bad = staff(env, { action: 'staff_set', changes: [{ d: d1, t: '10:00', to: 'x' }] }, 'WRONGKEY');
  assert.strictEqual(bad.code, 'auth');
  assert.ok(!bad.days);
  assert.strictEqual(staff(env, { action: 'staff_get' }, '').code, 'auth');
  assert.strictEqual(markRows(env).length, 0);
  assert.ok(!get(env).used[d1 + ' 10:00']);
  assert.ok(staff(env, { action: 'staff_get' }, keyOf(env).toLowerCase() + ' ').ok, '大文字小文字・前後の空白は問わない');
  for (let i = 0; i < 20; i++) staff(env, { action: 'staff_get' }, 'X' + i);
  assert.strictEqual(staff(env, { action: 'staff_get' }).code, 'locked', '正しい合言葉でも、しばらく開けない');

  const env2 = freshEnv();
  env2.sheets['設定'].rows.find((r) => r[0] === 'スタッフ用の合言葉')[1] = 'abc';   // 短すぎる合言葉は使えない
  assert.strictEqual(staff(env2, { action: 'staff_get' }, 'abc').code, 'unset');
});

test('管理画面：◎の枠を押すと「空きなし」になり、ホームページでは満員。もう一度押すと◎に戻る', () => {
  const env = freshEnv();
  let v = staff(env, { action: 'staff_get' });
  assert.ok(v.ok);
  assert.strictEqual(v.days[0].d, addDays(today, 1));
  assert.strictEqual(cellOf(v, d1, '10:00').p, 'o');
  v = staff(env, { action: 'staff_set', changes: [{ d: d1, t: '10:00', to: 'x' }], memo: '電話予約' });
  assert.strictEqual(cellOf(v, d1, '10:00').p, 'x');
  assert.strictEqual(cellOf(v, d1, '10:00').m, 'x');
  assert.strictEqual(cellOf(v, d1, '10:00').memo, '電話予約');
  const a = get(env);
  assert.strictEqual(a.used[d1 + ' 10:00'], 2);
  assert.ok(!JSON.stringify(a).includes('電話予約'), 'メモはホームページに出さない');
  assert.strictEqual(post(env, baseBody(d1)).code, 'full');
  assert.strictEqual(env.mails.length, 0);
  v = staff(env, { action: 'staff_set', changes: [{ d: d1, t: '10:00', to: 'o' }] });
  assert.strictEqual(cellOf(v, d1, '10:00').p, 'o');
  assert.strictEqual(markRows(env).length, 0);
  assert.ok(!get(env).used[d1 + ' 10:00']);
  assert.ok(post(env, baseBody(d1)).ok);
});

test('管理画面：午後をまとめて閉じる・1日を元に戻す。休診の半日は変えない', () => {
  const env = freshEnv();
  const pm = ['14:00', '14:30', '15:00', '15:30'];
  let v = staff(env, { action: 'staff_set', memo: '往診', changes: pm.map((t) => ({ d: d1, t, to: 'x' })) });
  pm.forEach((t) => assert.strictEqual(cellOf(v, d1, t).p, 'x'));
  assert.strictEqual(cellOf(v, d1, '11:30').p, 'o');
  assert.ok(/4 枠/.test(v.note));
  const a = get(env);
  pm.forEach((t) => assert.strictEqual(a.used[d1 + ' ' + t], 2));
  // 午前診療の日の午後・受付期間の外・でたらめな時刻は変えない
  v = staff(env, { action: 'staff_set', changes: [{ d: dAm, t: '14:00', to: 'x' }, { d: dFar, t: '10:00', to: 'x' }, { d: d1, t: '09:00', to: 'x' }, { d: 'x', t: '10:00', to: 'x' }, { d: d1, t: '10:00', to: 'zzz' }] });
  assert.strictEqual(markRows(env).length, 4);
  assert.strictEqual(cellOf(v, dAm, '14:00').p, 'off');
  assert.ok(/受け付けていない 2 枠/.test(v.note));
  // 元に戻す
  v = staff(env, { action: 'staff_set', changes: ['10:00', '10:30', '11:00', '11:30'].concat(pm).map((t) => ({ d: d1, t, to: 'auto' })) });
  assert.strictEqual(markRows(env).length, 0);
  pm.forEach((t) => assert.strictEqual(cellOf(v, d1, t).p, 'o'));
});

test('管理画面：予約が上限まで入った枠を「空きあり」にすると1件ぶんだけ空く。申し込みが入ると、また満員に戻る', () => {
  const env = freshEnv();
  env.cal.allDay(d1, '10:00🐩架空 太郎');
  env.cal.allDay(d1, '10:15🐈‍⬛架空 花');
  let v = staff(env, { action: 'staff_get' });
  assert.strictEqual(cellOf(v, d1, '10:00').p, 'x');
  assert.strictEqual(cellOf(v, d1, '10:00').m, '');
  assert.strictEqual(cellOf(v, d1, '10:00').cal, 2);
  v = staff(env, { action: 'staff_set', changes: [{ d: d1, t: '10:00', to: 'o' }] });
  assert.strictEqual(cellOf(v, d1, '10:00').p, 'few');
  assert.strictEqual(cellOf(v, d1, '10:00').m, 'o');
  assert.strictEqual(get(env).used[d1 + ' 10:00'], 1);
  assert.ok(post(env, baseBody(d1, { tel: '090-0000-0001' })).ok);
  assert.strictEqual(markRows(env).length, 0, '空けた印は、申し込みが入ったら役目を終える');
  assert.strictEqual(post(env, baseBody(d1, { tel: '090-0000-0002' })).code, 'full');
  v = staff(env, { action: 'staff_get' });
  assert.strictEqual(cellOf(v, d1, '10:00').p, 'x');
  assert.strictEqual(cellOf(v, d1, '10:00').web, 1);
});

test('管理画面に出るのは件数だけ。お名前・電話番号・症状・予定の題名は出ない', () => {
  const env = freshEnv();
  env.cal.allDay(d1, '11:00🐩山田ポチ　下痢　090-0000-1111');
  assert.ok(post(env, baseBody(d1)).ok);
  const txt = JSON.stringify(staff(env, { action: 'staff_get' }));
  ['南相馬 花子', 'ココ', '090-1234-5678', 'hana@example.com', '吐いています', '山田', '下痢', '0000-1111'].forEach((w) => assert.ok(!txt.includes(w), w + ' が出ている'));
  assert.ok(!txt.includes(keyOf(env)), '合言葉も返さない');
});

test('「枠の開け閉め」の表を手で直してもよい（日付の書き方・下の行が勝つ・読めない行は使わない・過ぎた日は消える）', () => {
  const env = freshEnv();
  const sh = env.sheets['枠の開け閉め'];
  sh.appendRow([d1.replace(/-/g, '/'), '14:00', '空きなし', 'オペ', '']);
  sh.appendRow([d1, '9:99', '空きなし', '', '']);
  sh.appendRow([d1, '15:00', 'とじる', '', '']);
  sh.appendRow([d1, '14:30', '空きなし', '', '']);
  sh.appendRow([d1, '14:30', '空きあり', '', '']);
  sh.appendRow([addDays(today, -3), '10:00', '空きなし', '', '2026/01/01 09:00']);
  const a = get(env);
  assert.strictEqual(a.used[d1 + ' 14:00'], 2);
  assert.ok(!a.used[d1 + ' 15:00'] && !a.used[d1 + ' 14:30']);
  staff(env, { action: 'staff_set', changes: [{ d: d1, t: '10:00', to: 'x' }] });
  const rows = markRows(env);
  assert.deepStrictEqual(rows.map((r) => r[0] + ' ' + r[1] + ' ' + r[2]), [d1 + ' 10:00 空きなし', d1 + ' 14:00 空きなし', d1 + ' 14:30 空きあり']);
  assert.strictEqual(rows[1][3], 'オペ');
});

test('管理画面：設定の合言葉を「なし」にすると、合言葉なしで開いて枠を変えられる。戻すと、また要る', () => {
  const env = freshEnv();
  const row = env.sheets['設定'].rows.find((r) => r[0] === 'スタッフ用の合言葉');
  const key = row[1];
  row[1] = 'なし';
  const v = staff(env, { action: 'staff_get' }, '');
  assert.ok(v.ok && v.open, '合言葉なしで開く');
  const d1 = v.days.find((d) => d.t === '診療日').d;
  assert.ok(staff(env, { action: 'staff_set', changes: [{ d: d1, t: '10:00', to: 'x' }] }, '').ok, '合言葉なしで閉じられる');
  env.ctx.setup();
  assert.strictEqual(row[1], 'なし', '表を整えても「なし」は書きかえない');
  row[1] = key;
  assert.strictEqual(staff(env, { action: 'staff_get' }, '').code, 'auth', '合言葉を戻すと、また要る');
});

test('管理画面のページ：?page=staff でHTMLを返す。中身は staff.html と同じで、合言葉は入っていない', () => {
  const env = freshEnv();
  const out = env.ctx.doGet({ parameter: { page: 'staff' } });
  const src = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'staff.html'), 'utf8').replace(/\n+$/, '');
  assert.strictEqual(out.html, src, 'python3 reserve/build_staff.py を動かして、Code.gs に埋め込み直してください');
  assert.ok(out.meta.viewport);
  assert.ok(!out.html.includes(keyOf(env)));
  // 画面から直接呼ぶ入口も、合言葉が要る
  assert.strictEqual(env.ctx.staffCall(JSON.stringify({ action: 'staff_get', key: 'nope' })).code, 'auth');
  assert.ok(env.ctx.staffCall(JSON.stringify({ action: 'staff_get', key: keyOf(env) })).ok);
  assert.strictEqual(env.ctx.staffCall('{こわれた文字').code, 'error');
});

test('カレンダー連携を切っていても、枠の開け閉めは使える', () => {
  const env = freshEnv();
  env.sheets['設定'].rows.forEach((r) => { if (r[0] === 'カレンダー連携') r[1] = 'いいえ'; });
  const v = staff(env, { action: 'staff_set', changes: [{ d: dNurse, t: '10:00', to: 'x' }] });
  assert.strictEqual(cellOf(v, dNurse, '10:00').p, 'x');
  assert.strictEqual(post(env, baseBody(dNurse, { menu: 'nail', c1: { d: dNurse, t: '10:00' } })).code, 'full');
});

test('管理画面：月の診療予定を画面から入れると「診療日」の表に入り、ホームページの予約表にも出る', () => {
  const env = freshEnv();
  const ym = today.slice(0, 7);
  let v = staff(env, { action: 'staff_month', ym });
  assert.strictEqual(v.ok, true);
  assert.strictEqual(v.ym, ym);
  assert.strictEqual(v.months.length, 4);
  assert.ok(v.days.length >= 28);
  assert.strictEqual(v.days.find((x) => x.d === d1).t, '診療日', '表にある日は、そのまま');
  const sun = v.days.find((x) => x.w === '日' && !x.t);
  if (sun) assert.strictEqual(sun.s, '休診日', '未入力の日曜には休診日の案');
  // 合言葉がちがうと、何も変えない
  assert.strictEqual(staff(env, { action: 'staff_month_set', ym, changes: [{ d: d1, t: '休診日' }] }, 'WRONG').code, 'auth');
  const rowsBefore = env.sheets['診療日'].rows.length;
  // 既存の日を変え、無い日を足す。おかしな区分・範囲外の月は使わない
  const newDay = addDays(today, 3);
  const exist = env.sheets['診療日'].rows.some((r) => String(r[0]) === newDay);
  v = staff(env, { action: 'staff_month_set', ym, changes: [
    { d: d1, t: '午後診療' }, { d: newDay, t: '看護師対応日' }, { d: d1, t: 'ずる' }, { d: '2099-01-01', t: '診療日' }] });
  assert.strictEqual(v.ok, true);
  assert.ok(/日分を保存しました/.test(v.note), v.note);
  const rows = env.sheets['診療日'].rows;
  assert.strictEqual(rows.filter((r) => String(r[0]) === d1).length, 1, '同じ日付の行を二重に作らない');
  assert.strictEqual(rows.find((r) => String(r[0]) === d1)[1], '午後診療');
  if (!exist && newDay.slice(0, 7) === ym) assert.strictEqual(rows.length, rowsBefore + 1);
  assert.ok(!rows.some((r) => String(r[0]) === '2099-01-01'));
  // 予約の表（公開）に反映
  const a = get(env);
  const day = a.days.find((x) => x.d === d1);
  if (day) assert.strictEqual(day.t, '午後診療');
  // 個人情報は返さない
  assert.ok(!JSON.stringify(v).includes('090-'));
});

console.log('\n' + passed + ' tests passed');
