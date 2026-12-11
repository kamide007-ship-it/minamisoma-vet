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
  const ctx = {
    console: { error() {}, log() {} },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      newDataValidation: () => { const b = { requireValueInList: () => b, requireDate: () => b, setAllowInvalid: () => b, build: () => ({}) }; return b; },
      getUi: () => ({ createMenu: () => { const m = { addItem: () => m, addSeparator: () => m, addToUi: () => m }; return m; } })
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cacheStore ? cacheStore[k] : null), put: (k, v) => { cacheStore[k] = v; } }) },
    MailApp: { sendEmail: (o) => mails.push(o) },
    Utilities: { formatDate: fmt, getUuid: () => '12345678-aaaa-bbbb-cccc-1234567890ab' },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ content: s, setMimeType() { return this; } }) }
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: 'Code.gs' });
  ctx.setup();
  return { ctx, sheets, mails };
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

console.log('\n' + passed + ' tests passed');
