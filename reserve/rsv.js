/*
 * 南相馬アニマルクリニック Web予約（申し込み）
 *
 * 置き方（Jimdo のウィジェット/HTML）:
 *   <div id="rsv-app" data-api="https://script.google.com/macros/s/XXXX/exec"> の箱を置く
 *   <link rel="stylesheet" href=".../reserve/rsv.css">
 *   <script src=".../reserve/rsv.js" defer> を読み込む
 *
 * トップページに置く時は <div id="rsv-app" class="rsv-embed" ...> にします（ページの横幅は変えません）。
 * 同じページの症状チャットから「mv:chat-handoff」が届いたら、相談の内容をフォームに入れます。
 *
 * data-api が空か "demo" の時は、試しの空き状況で動きます（送信はしません）。
 * 申し込みは「仮予約」です。病院が確認して、電話かメールで確定します。
 */
(function () {
  'use strict';

  var root = document.getElementById('rsv-app');
  if (!root || root.getAttribute('data-ready')) return;
  root.setAttribute('data-ready', '1');

  var API = (root.getAttribute('data-api') || '').trim();
  var DEMO = !API || API === 'demo';
  var HANDOFF_KEY = 'mv-chat-handoff';

  // ---------- 設定（Apps Script からも同じ内容が返ります） ----------
  var CFG = {
    tel: '0244-32-1583',
    telHref: 'tel:0244321583',
    slots: { AM: ['10:00', '10:30', '11:00', '11:30'], PM: ['14:00', '14:30', '15:00', '15:30'] },
    typeSlots: { '診療日': ['AM', 'PM'], '午前診療': ['AM'], '午後診療': ['PM'], '看護師対応日': ['AM', 'PM'],
      '看護師（午前）': ['AM'], '看護師（午後）': ['PM'], '休診日': [] },
    vetTypes: ['診療日', '午前診療', '午後診療'],
    windowDays: 30,
    cap: 2,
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

  var SPECIES = ['犬', '猫', 'うさぎ', 'フェレット', '小鳥', 'ハムスター', 'モルモット', 'その他'];
  var WD = ['日', '月', '火', '水', '木', '金', '土'];
  var TYPE_SHORT = { '診療日': '診療', '午前診療': '午前', '午後診療': '午後', '看護師対応日': '看護',
    '看護師（午前）': '看護', '看護師（午後）': '看護', '休診日': '休み' };

  // ---------- 状態 ----------
  var S = {
    step: 1, menu: null, c1: null, c2: null, picking: 1, page: 0,
    data: null, loading: false, loadError: '',
    form: { visit: '', owner: '', kana: '', tel: '', email: '', contact: 'どちらでも', species: '', speciesOther: '', petName: '', age: '', weight: '', note: '', agree: false, website: '' },
    errors: {}, sending: false, sendError: '', done: null, handoff: null,
    t0: Date.now()
  };

  // ---------- 小さな道具 ----------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(dt) { return dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate()); }
  function parseYmd(s) { var p = s.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); }
  function addDays(s, n) { var d = parseYmd(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); }
  function jstToday() { return ymd(new Date(Date.now() + 9 * 3600 * 1000)); }
  function wday(s) { return parseYmd(s).getUTCDay(); }
  function md(s) { var d = parseYmd(s); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate(); }
  function longDate(s) { var d = parseYmd(s); return (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日（' + WD[d.getUTCDay()] + '）'; }
  function toHalf(s) {
    return String(s || '').replace(/[０-９Ａ-Ｚａ-ｚ＠．－ー―‐]/g, function (c) {
      var map = { '－': '-', 'ー': '-', '―': '-', '‐': '-' };
      return map[c] || String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
    });
  }
  function menuByKey(k) { for (var i = 0; i < CFG.menus.length; i++) if (CFG.menus[i].key === k) return CFG.menus[i]; return null; }
  function scrollTop() {
    var y = root.getBoundingClientRect().top + window.pageYOffset - 96;
    try { window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' }); } catch (e) { window.scrollTo(0, y); }
  }
  function readHandoff() {
    try {
      var raw = window.sessionStorage.getItem(HANDOFF_KEY);
      if (!raw) return null;
      var h = JSON.parse(raw);
      if (!h || !h.text || Date.now() - (h.at || 0) > 2 * 3600 * 1000) return null;
      return h;
    } catch (e) { return null; }
  }
  function clearHandoff() { try { window.sessionStorage.removeItem(HANDOFF_KEY); } catch (e) { /* 何もしない */ } }

  // ---------- 試しの空き状況（data-api が無い時） ----------
  function demoData() {
    var today = jstToday();
    var dec = {
      1: '看護師対応日', 2: '午前診療', 3: '看護師対応日', 4: '看護師対応日', 5: '看護師対応日', 6: '休診日',
      7: '看護師対応日', 8: '看護師対応日', 9: '午後診療', 10: '診療日', 11: '診療日', 12: '診療日', 13: '休診日',
      14: '看護師対応日', 15: '看護師対応日', 16: '午後診療', 17: '診療日', 18: '診療日', 19: '診療日', 20: '休診日',
      21: '看護師対応日', 22: '看護師対応日', 23: '診療日', 24: '診療日', 25: '診療日', 26: '診療日', 27: '休診日',
      28: '看護師対応日', 29: '看護師対応日', 30: '休診日', 31: '休診日'
    };
    var weekly = ['休診日', '看護師対応日', '看護師対応日', '午後診療', '診療日', '診療日', '診療日'];
    var days = [], used = {};
    for (var i = 0; i <= CFG.windowDays + 1; i++) {
      var d = addDays(today, i), p = d.split('-'), t;
      if (+p[1] === 12 && dec[+p[2]]) t = dec[+p[2]];
      else if (+p[1] === 1 && +p[2] <= 3) t = '休診日';
      else if (+p[1] === 1 && +p[2] <= 5) t = '看護師対応日';
      else t = weekly[wday(d)];
      days.push({ d: d, t: t, m: '' });
      ['AM', 'PM'].forEach(function (h) {
        CFG.slots[h].forEach(function (tm) {
          var key = d + ' ' + tm, x = 0;
          for (var j = 0; j < key.length; j++) x = (x * 31 + key.charCodeAt(j)) % 997;
          if (x % 5 === 0) used[key] = 2; else if (x % 3 === 0) used[key] = 1;
        });
      });
    }
    return { ok: true, today: today, days: days, used: used, cap: CFG.cap, demo: true };
  }

  function loadData() {
    S.loading = true; S.loadError = ''; render();
    if (DEMO) {
      setTimeout(function () { S.data = demoData(); S.loading = false; render(); }, 300);
      return;
    }
    var url = API + (API.indexOf('?') < 0 ? '?' : '&') + 'action=availability&_=' + Date.now();
    fetch(url, { method: 'GET', redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) throw new Error((j && j.error) || 'bad');
        if (j.cfg) {
          ['slots', 'typeSlots', 'vetTypes', 'windowDays', 'cap', 'menus'].forEach(function (k) { if (j.cfg[k]) CFG[k] = j.cfg[k]; });
        }
        S.data = j; S.loading = false; render();
      })
      .catch(function () {
        S.loading = false;
        S.loadError = '空き状況を読み込めませんでした。少し待ってから、もう一度お試しください。';
        render();
      });
  }

  // ---------- 空きの判定 ----------
  function dayMap() {
    if (S._dm && S._dmFor === S.data) return S._dm;
    var m = {};
    (S.data.days || []).forEach(function (x) { m[x.d] = x; });
    S._dm = m; S._dmFor = S.data;
    return m;
  }
  function cellState(d, time) {
    var today = S.data.today || jstToday();
    var first = addDays(today, 1), last = addDays(today, CFG.windowDays);
    if (d === today) return 'tel';
    if (d < first || d > last) return 'na';
    var info = dayMap()[d];
    var type = info ? info.t : '';
    var allowed = CFG.typeSlots[type] || [];
    var half = CFG.slots.AM.indexOf(time) >= 0 ? 'AM' : 'PM';
    if (allowed.indexOf(half) < 0) return 'na';
    if (S.menu && S.menu.group === 'vet' && CFG.vetTypes.indexOf(type) < 0) return 'na';
    var cap = S.data.cap || CFG.cap;
    var used = (S.data.used || {})[d + ' ' + time] || 0;
    var rem = cap - used;
    if (rem <= 0) return 'full';
    if (cap >= 2 && rem === 1) return 'few';
    return 'ok';
  }
  function sameSlot(a, b) { return a && b && a.d === b.d && a.t === b.t; }

  // ---------- 画面 ----------
  function progress() {
    var labels = ['内容', '日時', '情報', '確認'];
    var html = '<ol class="rsv-steps" aria-label="申し込みの進み具合">';
    labels.forEach(function (l, i) {
      var n = i + 1, cls = n < S.step ? 'is-done' : (n === S.step ? 'is-now' : '');
      html += '<li class="' + cls + '"' + (n === S.step ? ' aria-current="step"' : '') + '><span>' + n + '</span>' + l + '</li>';
    });
    return html + '</ol>';
  }

  function header() {
    return '<div class="rsv-head"><h2 class="rsv-title">Web予約の<wbr>申し込み</h2>' +
      '<p class="rsv-lead">ご希望の日時をお選びください。<br>病院が確認して、お電話かメールで予約を確定します。</p>' +
      '<p class="rsv-urgent">急ぎの症状・当日のご予約は、お電話ください。<a href="' + CFG.telHref + '">' + CFG.tel + '</a></p>' +
      (S.data && S.data.demo ? '<p class="rsv-demo">これは試しの表示です。空き状況は見本で、送信はされません。</p>' : '') +
      '</div>';
  }

  function viewMenu() {
    var html = '<section class="rsv-panel"><h3 class="rsv-h3">1. 診てほしい<wbr>内容を<wbr>選んで<wbr>ください</h3>';
    if (S.handoff) {
      html += '<div class="rsv-handoff"><b>症状の相談チャットの内容を引き継ぎます</b><p>' + esc(S.handoff.text) + '</p>' +
        '<button type="button" class="rsv-link" data-act="drop-handoff">引き継がない</button></div>';
    }
    var groups = [['vet', '獣医師の診察'], ['nurse', '看護師の対応（看護師対応日も選べます）']];
    groups.forEach(function (g) {
      html += '<p class="rsv-group">' + g[1] + '</p><div class="rsv-menus">';
      CFG.menus.filter(function (m) { return m.group === g[0]; }).forEach(function (m) {
        var on = S.menu && S.menu.key === m.key;
        html += '<button type="button" class="rsv-menu' + (on ? ' is-on' : '') + '" data-act="menu" data-key="' + esc(m.key) + '" aria-pressed="' + on + '">' +
          '<b>' + esc(m.name) + '</b><small>' + esc(m.desc) + '</small></button>';
      });
      html += '</div>';
    });
    html += '<div class="rsv-others">' +
      '<a class="rsv-other" href="' + CFG.telHref + '"><b>馬の往診のご相談</b><small>お電話でご相談ください</small></a>' +
      '<a class="rsv-other is-red" href="' + CFG.telHref + '"><b>急ぎの症状</b><small>呼吸が苦しい・けいれん・誤食など。すぐにお電話を</small></a>' +
      '</div></section>';
    return html;
  }

  function viewGrid() {
    var html = '<section class="rsv-panel"><h3 class="rsv-h3">2. ご希望の<wbr>日時を<wbr>選んで<wbr>ください</h3>';
    html += '<p class="rsv-chosen">内容：<b>' + esc(S.menu.name) + '</b> <button type="button" class="rsv-link" data-act="goto" data-step="1">変更</button></p>';
    if (S.loading) return html + '<p class="rsv-wait" role="status">空き状況を読み込んでいます…</p></section>';
    if (S.loadError) {
      return html + '<div class="rsv-error" role="alert"><p>' + esc(S.loadError) + '</p>' +
        '<button type="button" class="rsv-btn" data-act="reload">もう一度読み込む</button>' +
        '<p>お急ぎの方は <a href="' + CFG.telHref + '">' + CFG.tel + '</a> へ。</p></div></section>';
    }
    if (!S.data) return html + '</section>';

    var today = S.data.today || jstToday();
    var total = CFG.windowDays + 1, per = 7;
    var pages = Math.ceil(total / per);
    if (S.page > pages - 1) S.page = pages - 1;
    var start = S.page * per;
    var days = [];
    for (var i = start; i < Math.min(start + per, total); i++) days.push(addDays(today, i));
    var map = dayMap();

    html += '<div class="rsv-pick">' + pickLine(1) + pickLine(2) + '</div>';
    html += '<div class="rsv-weeknav">' +
      '<button type="button" class="rsv-nav" data-act="page" data-dir="-1"' + (S.page <= 0 ? ' disabled' : '') + ' aria-label="前の週">‹ 前の週</button>' +
      '<span class="rsv-range">' + md(days[0]) + ' 〜 ' + md(days[days.length - 1]) + '</span>' +
      '<button type="button" class="rsv-nav" data-act="page" data-dir="1"' + (S.page >= pages - 1 ? ' disabled' : '') + ' aria-label="次の週">次の週 ›</button></div>';

    html += '<div class="rsv-tablewrap"><table class="rsv-table"><thead><tr><th class="rsv-tcorner" scope="col">時間</th>';
    days.forEach(function (d) {
      var w = wday(d), info = map[d], t = info ? info.t : '';
      var cls = (w === 0 || t === '休診日') ? 'is-sun' : (w === 6 ? 'is-sat' : '');
      var badge = d === today ? '今日' : (TYPE_SHORT[t] || '未定');
      var note = info && info.n ? info.n : '';
      html += '<th scope="col" class="' + cls + '"' + (note ? ' title="' + esc(note) + '"' : '') + '><span class="rsv-d">' + md(d) + '</span><span class="rsv-w">' + WD[w] + '</span>' +
        '<span class="rsv-tb rsv-tb-' + esc(badge) + '">' + esc(badge) + '</span>' + (note ? '<span class="rsv-tn">' + esc(note) + '</span>' : '') + '</th>';
    });
    html += '</tr></thead><tbody>';
    var rows = CFG.slots.AM.concat(['__noon__']).concat(CFG.slots.PM);
    rows.forEach(function (tm) {
      if (tm === '__noon__') {
        html += '<tr class="rsv-noon"><th scope="row" colspan="' + (days.length + 1) + '">12:00〜14:00 検査・手術の時間</th></tr>';
        return;
      }
      html += '<tr><th scope="row" class="rsv-time">' + tm + '</th>';
      days.forEach(function (d) {
        var st = cellState(d, tm);
        var label = longDate(d) + ' ' + tm;
        if (st === 'tel') {
          html += '<td><a class="rsv-cell is-tel" href="' + CFG.telHref + '" aria-label="' + label + ' 当日はお電話で">TEL</a></td>';
        } else if (st === 'na') {
          html += '<td><span class="rsv-cell is-na" aria-label="' + label + ' 受付なし">－</span></td>';
        } else if (st === 'full') {
          html += '<td><span class="rsv-cell is-full" aria-label="' + label + ' 満員">×</span></td>';
        } else {
          var slot = { d: d, t: tm };
          var n = sameSlot(S.c1, slot) ? 1 : (sameSlot(S.c2, slot) ? 2 : 0);
          var mark = n ? '第' + n : (st === 'few' ? '△' : '◎');
          html += '<td><button type="button" class="rsv-cell is-' + st + (n ? ' is-sel' : '') + '" data-act="cell" data-d="' + d + '" data-t="' + tm + '" aria-pressed="' + (n ? 'true' : 'false') + '" aria-label="' + label + (st === 'few' ? ' 残りわずか' : ' 空きあり') + (n ? ' 第' + n + '希望' : '') + '">' + mark + '</button></td>';
        }
      });
      html += '</tr>';
    });
    html += '</tbody></table></div>';
    html += '<ul class="rsv-legend"><li><b class="ok">◎</b>空きあり</li><li><b class="few">△</b>残りわずか</li><li><b class="full">×</b>満員</li><li><b>－</b>受付なし</li><li><b>TEL</b>当日はお電話で</li></ul>';
    if (S.menu.group === 'vet') html += '<p class="rsv-note">看護師対応日は獣医師の診察がないため、選べません。</p>';
    html += '<div class="rsv-actions"><button type="button" class="rsv-btn is-sub" data-act="goto" data-step="1">戻る</button>' +
      '<button type="button" class="rsv-btn" data-act="to3"' + (S.c1 ? '' : ' disabled') + '>次へ（情報の入力）</button></div></section>';
    return html;
  }

  function pickLine(n) {
    var c = n === 1 ? S.c1 : S.c2;
    var active = S.picking === n;
    if (n === 2 && !S.c1) return '';
    var html = '<div class="rsv-pickline' + (active ? ' is-active' : '') + '"><span class="rsv-picklabel">第' + n + '希望' + (n === 2 ? '（任意）' : '') + '</span>';
    if (c) {
      html += '<b>' + longDate(c.d) + ' ' + c.t + '</b> <button type="button" class="rsv-link" data-act="clear" data-n="' + n + '">取り消す</button>';
    } else if (active) {
      html += '<span class="rsv-hint">表の◎か△を押してください</span>';
    } else {
      html += '<button type="button" class="rsv-link" data-act="picking" data-n="' + n + '">第' + n + '希望も選ぶ</button>';
    }
    return html + '</div>';
  }

  function field(name, label, opt) {
    opt = opt || {};
    var v = S.form[name], err = S.errors[name];
    var req = opt.req ? '<em class="rsv-req">必須</em>' : '<em class="rsv-opt">任意</em>';
    var id = 'rsv-f-' + name;
    var html = '<div class="rsv-field' + (err ? ' has-err' : '') + '"><label for="' + id + '">' + label + req + '</label>';
    if (opt.type === 'textarea') {
      html += '<textarea id="' + id + '" name="' + name + '" rows="4" maxlength="' + (opt.max || 500) + '" placeholder="' + esc(opt.ph || '') + '"' + (err ? ' aria-invalid="true"' : '') + '>' + esc(v) + '</textarea>';
    } else {
      html += '<input id="' + id + '" name="' + name + '" type="' + (opt.type || 'text') + '" value="' + esc(v) + '" maxlength="' + (opt.max || 60) + '"' +
        (opt.ac ? ' autocomplete="' + opt.ac + '"' : '') + (opt.im ? ' inputmode="' + opt.im + '"' : '') +
        ' placeholder="' + esc(opt.ph || '') + '"' + (err ? ' aria-invalid="true"' : '') + '>';
    }
    if (opt.help) html += '<small class="rsv-help">' + opt.help + '</small>';
    if (err) html += '<small class="rsv-err" role="alert">' + esc(err) + '</small>';
    return html + '</div>';
  }

  function chips(name, label, list, req) {
    var err = S.errors[name];
    var html = '<div class="rsv-field' + (err ? ' has-err' : '') + '" role="group" aria-label="' + label + '"><span class="rsv-flabel">' + label + (req ? '<em class="rsv-req">必須</em>' : '') + '</span><div class="rsv-chips">';
    list.forEach(function (x) {
      var on = S.form[name] === x;
      html += '<button type="button" class="rsv-chip' + (on ? ' is-on' : '') + '" data-act="chip" data-name="' + name + '" data-val="' + esc(x) + '" aria-pressed="' + on + '">' + esc(x) + '</button>';
    });
    html += '</div>';
    if (err) html += '<small class="rsv-err" role="alert">' + esc(err) + '</small>';
    return html + '</div>';
  }

  function viewForm() {
    var html = '<section class="rsv-panel"><h3 class="rsv-h3">3. 飼い主さまと<wbr>動物の<wbr>情報</h3>';
    html += summaryMini();
    html += '<form class="rsv-form" novalidate data-act="form">';
    html += '<fieldset><legend>飼い主さま</legend>';
    html += chips('visit', '当院のご利用', ['初めて', '2回目以降'], true);
    html += field('owner', 'お名前', { req: true, ac: 'name', max: 40, ph: '例：南相馬 花子' });
    html += field('kana', 'ふりがな', { req: true, max: 40, ph: '例：みなみそうま はなこ' });
    html += field('tel', '電話番号', { req: true, type: 'tel', ac: 'tel', im: 'tel', max: 20, ph: '例：090-1234-5678', help: '確定のご連絡に使います。' });
    html += field('email', 'メールアドレス', { type: 'email', ac: 'email', im: 'email', max: 120, ph: '例：name@example.com', help: '入れると、受付のお知らせが届きます。' });
    html += chips('contact', 'ご連絡の方法', ['どちらでも', '電話', 'メール'], false);
    html += '</fieldset><fieldset><legend>動物</legend>';
    html += chips('species', '動物の種類', SPECIES, true);
    if (S.form.species === 'その他') html += field('speciesOther', '動物の種類（その他）', { req: true, max: 30, ph: '例：チンチラ、カメ' });
    html += field('petName', 'お名前', { req: true, max: 30, ph: '例：ココ' });
    html += '<div class="rsv-row">' + field('age', '年齢', { max: 20, ph: '例：3歳、8ヶ月' }) + field('weight', '体重', { max: 20, ph: '例：4.2kg' }) + '</div>';
    html += field('note', '症状・ご相談の内容', { type: 'textarea', max: 500, ph: '例：昨日の夜から3回吐いています。元気はあります。' });
    html += '</fieldset>';
    html += '<div class="rsv-hp" aria-hidden="true"><label>ウェブサイト<input name="website" tabindex="-1" autocomplete="off" value=""></label></div>';
    html += '<div class="rsv-field rsv-agree' + (S.errors.agree ? ' has-err' : '') + '"><label><input type="checkbox" name="agree"' + (S.form.agree ? ' checked' : '') + '> ' +
      '入力した情報を、予約の確認と診療のためだけに使うことに同意します。</label>' +
      (S.errors.agree ? '<small class="rsv-err" role="alert">' + esc(S.errors.agree) + '</small>' : '') + '</div>';
    html += '<div class="rsv-actions"><button type="button" class="rsv-btn is-sub" data-act="goto" data-step="2">戻る</button>' +
      '<button type="submit" class="rsv-btn">確認へ進む</button></div></form></section>';
    return html;
  }

  function summaryMini() {
    var html = '<div class="rsv-mini"><p>内容：<b>' + esc(S.menu.name) + '</b></p><p>第1希望：<b>' + longDate(S.c1.d) + ' ' + S.c1.t + '</b></p>';
    if (S.c2) html += '<p>第2希望：<b>' + longDate(S.c2.d) + ' ' + S.c2.t + '</b></p>';
    return html + '<button type="button" class="rsv-link" data-act="goto" data-step="2">日時を変更</button></div>';
  }

  function viewConfirm() {
    var f = S.form;
    var rows = [
      ['内容', S.menu.name],
      ['第1希望', longDate(S.c1.d) + ' ' + S.c1.t],
      ['第2希望', S.c2 ? longDate(S.c2.d) + ' ' + S.c2.t : 'なし'],
      ['当院のご利用', f.visit],
      ['お名前', f.owner + '（' + f.kana + '）'],
      ['電話番号', f.tel],
      ['メール', f.email || 'なし'],
      ['ご連絡の方法', f.contact],
      ['動物', (f.species === 'その他' ? f.speciesOther : f.species) + '・' + f.petName],
      ['年齢・体重', [f.age || '－', f.weight || '－'].join(' / ')],
      ['症状・ご相談', f.note || 'なし']
    ];
    var html = '<section class="rsv-panel"><h3 class="rsv-h3">4. 内容の<wbr>確認</h3><dl class="rsv-dl">';
    rows.forEach(function (r) { html += '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]).replace(/\n/g, '<br>') + '</dd>'; });
    html += '</dl><p class="rsv-note">この申し込みは「仮予約」です。病院からの確定のご連絡をお待ちください。</p>';
    if (S.sendError) {
      html += '<div class="rsv-error" role="alert"><p>' + esc(S.sendError) + '</p><p>お急ぎの方は <a href="' + CFG.telHref + '">' + CFG.tel + '</a> へ。</p></div>';
    }
    html += '<div class="rsv-actions"><button type="button" class="rsv-btn is-sub" data-act="goto" data-step="3"' + (S.sending ? ' disabled' : '') + '>戻って直す</button>' +
      '<button type="button" class="rsv-btn" data-act="send"' + (S.sending ? ' disabled aria-busy="true"' : '') + '>' + (S.sending ? '送っています…' : 'この内容で申し込む') + '</button></div></section>';
    return html;
  }

  function viewDone() {
    var d = S.done;
    return '<section class="rsv-panel rsv-done" role="status"><h3 class="rsv-h3">申し込みを<wbr>受け付けました</h3>' +
      '<p class="rsv-id">受付番号 <b>' + esc(d.id) + '</b></p>' +
      '<p>まだ予約は確定していません。<br>病院から、お電話かメールで確定のご連絡をします。</p>' +
      '<p>第1希望：<b>' + longDate(S.c1.d) + ' ' + S.c1.t + '</b></p>' +
      (S.form.email ? '<p>受付のお知らせを、メールでお送りしました。</p>' : '') +
      '<p class="rsv-note">2日たっても連絡がない時や、急ぎの時は、お電話ください。<a href="' + CFG.telHref + '">' + CFG.tel + '</a></p>' +
      (DEMO ? '<p class="rsv-demo">試しの表示のため、実際には送られていません。</p>' : '') +
      '</section>';
  }

  function render() {
    var body;
    if (S.done) body = viewDone();
    else if (S.step === 1) body = viewMenu();
    else if (S.step === 2) body = viewGrid();
    else if (S.step === 3) body = viewForm();
    else body = viewConfirm();
    root.innerHTML = '<div class="rsv">' + header() + (S.done ? '' : progress()) + body + '</div>';
  }

  // ---------- 入力の確かめ ----------
  function validate() {
    var f = S.form, e = {};
    f.tel = toHalf(f.tel).trim();
    f.email = toHalf(f.email).trim();
    if (!f.visit) e.visit = '選んでください。';
    if (!f.owner.trim()) e.owner = 'お名前を入れてください。';
    if (!f.kana.trim()) e.kana = 'ふりがなを入れてください。';
    else if (!/^[ぁ-んァ-ヶー\s　]+$/.test(f.kana.trim())) e.kana = 'ひらがなか、カタカナで入れてください。';
    var digits = f.tel.replace(/[^0-9]/g, '');
    if (!digits) e.tel = '電話番号を入れてください。';
    else if (!/^0\d{9,10}$/.test(digits)) e.tel = '電話番号を確かめてください（10〜11桁）。';
    if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) e.email = 'メールアドレスを確かめてください。';
    if (f.contact === 'メール' && !f.email) e.email = 'メールでの連絡には、メールアドレスが必要です。';
    if (!f.species) e.species = '選んでください。';
    if (f.species === 'その他' && !f.speciesOther.trim()) e.speciesOther = '動物の種類を入れてください。';
    if (!f.petName.trim()) e.petName = '動物のお名前を入れてください。';
    if (!f.agree) e.agree = '同意にチェックを入れてください。';
    S.errors = e;
    return Object.keys(e).length === 0;
  }

  function syncForm() {
    var form = root.querySelector('form.rsv-form');
    if (!form) return;
    ['owner', 'kana', 'tel', 'email', 'speciesOther', 'petName', 'age', 'weight', 'note', 'website'].forEach(function (n) {
      var el = form.elements[n];
      if (el) S.form[n] = el.value;
    });
    var ag = form.elements.agree;
    if (ag) S.form.agree = !!ag.checked;
  }

  // ---------- 送信 ----------
  function send() {
    if (S.sending) return;
    S.sending = true; S.sendError = ''; render();
    var f = S.form;
    var payload = {
      v: 1, menu: S.menu.key, c1: S.c1, c2: S.c2 || null,
      visit: f.visit, owner: f.owner.trim(), kana: f.kana.trim(), tel: f.tel, email: f.email,
      contact: f.contact, species: f.species, speciesOther: f.speciesOther.trim(), petName: f.petName.trim(),
      age: f.age.trim(), weight: f.weight.trim(), note: f.note.trim(),
      website: f.website, elapsed: Date.now() - S.t0, from: S.handoff ? 'chat' : ''
    };
    if (DEMO) {
      setTimeout(function () {
        S.sending = false; S.done = { id: 'DEMO-' + String(Date.now()).slice(-4) }; clearHandoff(); render(); scrollTop();
      }, 700);
      return;
    }
    fetch(API, { method: 'POST', body: JSON.stringify(payload), redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        S.sending = false;
        if (j && j.ok) { S.done = { id: j.id }; clearHandoff(); render(); scrollTop(); return; }
        var msg = (j && j.message) || '申し込みを受け付けられませんでした。';
        if (j && j.code === 'full') { msg = j.message || 'その時間は、たった今うまってしまいました。別の時間をお選びください。'; }
        S.sendError = msg + (j && j.errorId ? '（番号：' + j.errorId + '）' : '');
        if (j && j.code === 'full') { S.data = null; S.step = 2; S.c1 = null; S.c2 = null; loadData(); return; }
        render();
      })
      .catch(function () {
        S.sending = false;
        S.sendError = '通信がうまくいきませんでした。電波の良い所で、もう一度お試しください。';
        render();
      });
  }

  // ---------- 操作 ----------
  root.addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-act]');
    if (!b || !root.contains(b)) return;
    var act = b.getAttribute('data-act');
    if (act === 'form') return;
    if (b.tagName === 'A') return; // 電話のリンクはそのまま
    if (S.step === 3 && act !== 'chip') syncForm();
    switch (act) {
      case 'menu':
        S.menu = menuByKey(b.getAttribute('data-key'));
        S.c1 = null; S.c2 = null; S.picking = 1; S.page = 0; S.step = 2;
        if (!S.data) loadData(); else render();
        scrollTop();
        break;
      case 'drop-handoff':
        S.handoff = null; clearHandoff(); if (S.form.note && S._prefilled) S.form.note = ''; render();
        break;
      case 'goto':
        S.step = +b.getAttribute('data-step'); S.sendError = ''; render(); scrollTop();
        break;
      case 'reload':
        loadData();
        break;
      case 'page':
        S.page += +b.getAttribute('data-dir'); render();
        break;
      case 'picking':
        S.picking = +b.getAttribute('data-n'); render();
        break;
      case 'clear':
        if (b.getAttribute('data-n') === '1') { S.c1 = S.c2; S.c2 = null; } else { S.c2 = null; }
        S.picking = S.c1 ? 1 : 1; render();
        break;
      case 'cell':
        var slot = { d: b.getAttribute('data-d'), t: b.getAttribute('data-t') };
        if (sameSlot(S.c1, slot)) { S.c1 = S.c2; S.c2 = null; S.picking = 1; }
        else if (sameSlot(S.c2, slot)) { S.c2 = null; }
        else if (S.picking === 2 && S.c1) { S.c2 = slot; S.picking = 1; }
        else { S.c1 = slot; }
        render();
        var again = root.querySelector('[data-act="cell"][data-d="' + slot.d + '"][data-t="' + slot.t + '"]');
        if (again) again.focus();
        break;
      case 'to3':
        if (S.c1) { S.step = 3; render(); scrollTop(); }
        break;
      case 'chip':
        syncForm();
        S.form[b.getAttribute('data-name')] = b.getAttribute('data-val');
        delete S.errors[b.getAttribute('data-name')];
        render();
        break;
      case 'send':
        send();
        break;
    }
  });

  root.addEventListener('submit', function (ev) {
    ev.preventDefault();
    syncForm();
    if (validate()) { S.step = 4; render(); scrollTop(); }
    else {
      render();
      var first = root.querySelector('.has-err input, .has-err textarea, .has-err button');
      if (first) first.focus();
    }
  });

  // ---------- チャットの内容を引き継ぐ ----------
  function applyHandoff(h) {
    S.handoff = h;
    if (h.species && SPECIES.indexOf(h.species) >= 0) S.form.species = h.species;
    if (S.form.species === 'その他' && h.speciesOther) S.form.speciesOther = String(h.speciesOther).slice(0, 30);
    var text = String(h.text).slice(0, 500);
    // ご自分で書いたメモは消さず、後ろに足す
    if (S.form.note && !S._prefilled && S.form.note.indexOf(text) < 0) S.form.note = (S.form.note + '\n' + text).slice(0, 500);
    else S.form.note = text;
    S._prefilled = true;
  }

  // 同じページの症状チャットから（トップページ）
  window.addEventListener('mv:chat-handoff', function (ev) {
    var h = ev && ev.detail && ev.detail.text ? ev.detail : readHandoff();
    if (!h || !h.text) return;
    if (S.step === 3) syncForm();
    if (S.done) { S.done = null; S.step = 1; S.menu = null; S.c1 = null; S.c2 = null; S.picking = 1; S.t0 = Date.now(); }
    applyHandoff(h);
    render();
    scrollTop();
  });

  // ---------- 開始 ----------
  S.handoff = readHandoff();
  if (S.handoff) applyHandoff(S.handoff);
  render();
})();
