/*
 * 南相馬アニマルクリニック「症状の相談」チャットボット（VetDict 連携）
 *
 * 置き方（Jimdo のヘッダー編集。全ページの右下に出ます）:
 *   <link rel="stylesheet" href=".../chat/vdchat.css">
 *   <script src=".../chat/vdchat.js" data-api="https://vetdict.info" data-reserve="/web予約/" defer> を読み込む
 *
 * ページに <div id="vdc-inline"></div> があれば、そこにチャットを開いたまま置きます（トップページ）。
 * 同じページに予約フォーム（#rsv-app）があれば、「この内容でWeb予約へ」はそのフォームに内容を入れます。
 *
 * 飼い主さんが書いた様子から、VetDict（院長が開発・監修）で症状を読み取り、
 * 「急ぎ度」と「考えられること（参考）」を返します。診断ではありません。
 * data-api="demo" の時は、見本の答えで動きます（通信しません）。
 */
(function () {
  'use strict';
  if (window.__vdchatLoaded) return;
  window.__vdchatLoaded = true;

  var me = document.currentScript || document.querySelector('script[src*="vdchat.js"]');
  var API = ((me && me.getAttribute('data-api')) || 'https://vetdict.info').replace(/\/+$/, '');
  var DEMO = API === 'demo';
  var RESERVE = (me && me.getAttribute('data-reserve')) || '/web予約/';
  var TEL = (me && me.getAttribute('data-tel')) || '0244-32-1583';
  var TEL_HREF = 'tel:' + TEL.replace(/[^0-9+]/g, '');
  var HANDOFF_KEY = 'mv-chat-handoff';

  var SPECIES = [
    { key: 'dog', ja: '犬', book: '犬' },
    { key: 'cat', ja: '猫', book: '猫' },
    { key: 'rabbit', ja: 'うさぎ', book: 'うさぎ' },
    { key: 'ferret', ja: 'フェレット', book: 'フェレット' },
    { key: 'hamster', ja: 'ハムスター', book: 'ハムスター' },
    { key: 'guinea_pig', ja: 'モルモット', book: 'モルモット' },
    { key: 'chinchilla', ja: 'チンチラ', book: 'その他' },
    { key: 'bird', ja: '小鳥', book: '小鳥' },
    { key: 'reptile', ja: '爬虫類', book: 'その他' },
    { key: 'horse', ja: '馬', book: '' }
  ];
  var QUICK = {
    dog: ['吐く', '下痢', '元気がない', '食欲がない', '足を引きずる', '咳をする', '体を痒がる', '水をよく飲む'],
    cat: ['吐く', '食べない', 'おしっこが出ない', '水をよく飲む', 'くしゃみ・鼻水', '下痢', '痩せてきた'],
    rabbit: ['食べない', '糞が小さい', 'お腹が張っている', '首が傾いている', 'よだれ', '下痢'],
    ferret: ['元気がない', '下痢', '毛が抜ける', '後ろ足がふらつく', '吐こうとする'],
    hamster: ['下痢', '元気がない', 'しこりがある', '毛が抜ける', '食べない'],
    guinea_pig: ['食べない', 'よだれ', '歯茎から出血', '足の裏が赤い', '毛が抜ける'],
    chinchilla: ['食べない', 'よだれ', '毛が円形に抜ける', '糞が小さい'],
    bird: ['羽を膨らませている', '食べない', '吐き戻す', '止まり木から落ちる', '呼吸が荒い'],
    reptile: ['食べない', '脱皮がうまくできない', '口の中にチーズ状のもの', '甲羅がやわらかい', '目が開かない'],
    horse: ['前掻きして転がる', '食欲がない', '足を引きずる', '咳をする', '鼻水']
  };

  // すぐにお電話いただきたい言葉（飼い主さんの言い方）
  var RED_FLAGS = /呼吸が(苦し|荒|おかし|速)|息が(苦し|荒)|口を開けて(呼吸|息)|舌が(紫|青)|けいれん|痙攣|ひきつけ|意識が(ない|無い)|ぐったりして動かない|倒れ|立てない|立ち上がれない|出血が止まらない|大量に出血|血を吐|交通事故|車に(ひかれ|はね)|高い所から落ち|熱中症|吐こうとしても吐けない|吐きたそうで吐けない|お腹がパンパン|おしっこが出ない|尿が出ない|食べてしまった|飲み込んだ|誤食|中毒|殺虫剤|殺鼠剤|保冷剤|チョコ|キシリトール|玉ねぎ|ネギ|ぶどう|レーズン|ユリ|人の薬|難産|お産が進まない|前掻き|転げ回|転がる/;
  var SMALL_HERBIVORE = { rabbit: 1, guinea_pig: 1, chinchilla: 1 };

  var inline = false; // ページの中に開いたまま置くとき true
  var finePointer = !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
  var st = {
    open: false, species: null, prev: [], texts: [], symptomsJa: [], busy: false, warmed: false,
    lastLevel: '', onset: null, age: null
  };

  // ---------- 道具 ----------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function el(html) { var d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; }
  function speciesByKey(k) { for (var i = 0; i < SPECIES.length; i++) if (SPECIES[i].key === k) return SPECIES[i]; return null; }
  function trim(s, n) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

  // ---------- 画面 ----------
  var launch = el('<button type="button" class="vdc-launch" aria-expanded="false" aria-controls="vdc-panel">' +
    '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M12 6.5v6M9 9.5h6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>' +
    '<span>症状の相談</span></button>');
  var panel = el('<section id="vdc-panel" class="vdc-panel" role="dialog" aria-label="症状の相談" hidden>' +
    '<header class="vdc-head"><div><b>症状の相談</b><small>VetDict・獣医師監修の参考情報</small></div>' +
    '<button type="button" class="vdc-close" aria-label="閉じる">×</button></header>' +
    '<div class="vdc-log" aria-live="polite"></div>' +
    '<form class="vdc-input" autocomplete="off"><textarea rows="1" maxlength="400" placeholder="例：昨日から3回吐いた" aria-label="様子を入力" disabled></textarea>' +
    '<button type="submit" class="vdc-send" aria-label="送る" disabled><svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12l16-8-6 16-2.5-6.5z" fill="currentColor"/></svg></button></form>' +
    '</section>');
  var log = panel.querySelector('.vdc-log');
  var input = panel.querySelector('textarea');
  var sendBtn = panel.querySelector('.vdc-send');

  function addBot(html, cls) {
    var b = el('<div class="vdc-msg vdc-bot' + (cls ? ' ' + cls : '') + '">' + html + '</div>');
    log.appendChild(b);
    // 長い答えは先頭が見える位置へ（下の注意書きだけが見えないように）
    if (b.offsetHeight > log.clientHeight - 24) log.scrollTop = b.offsetTop - 8;
    else log.scrollTop = log.scrollHeight;
    return b;
  }
  function addUser(text) {
    log.appendChild(el('<div class="vdc-msg vdc-user">' + esc(text) + '</div>'));
    log.scrollTop = log.scrollHeight;
  }
  function chipsHtml(list, act) {
    return '<div class="vdc-chips">' + list.map(function (x) {
      return '<button type="button" class="vdc-chip" data-act="' + act + '" data-val="' + esc(x.val) + '">' + esc(x.label) + '</button>';
    }).join('') + '</div>';
  }
  function setInput(on) {
    input.disabled = !on; sendBtn.disabled = !on;
    if (!on) return;
    // ページの中に置いた時は、スマホでキーボードが答えを隠さないよう、自分から入力欄に移らない
    if (!inline) input.focus();
    else if (finePointer) { try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); } }
  }

  function greet() {
    addBot('<p>こんにちは。動物の様子を教えてください。<br>受診の目安と、考えられることをお伝えします。</p>' +
      '<p class="vdc-alert">呼吸が苦しい・けいれん・ぐったりして動かない・誤食の時は、すぐにお電話ください。' +
      '<a class="vdc-tel" href="' + TEL_HREF + '">' + esc(TEL) + '</a></p>' +
      '<p class="vdc-small">診断ではなく、参考の情報です。書いた文章は、症状を調べるために VetDict（当院院長が開発）に送られます。お名前や電話番号は書かないでください。</p>');
    addBot('<p>どの動物ですか？</p>' + chipsHtml(SPECIES.map(function (s) { return { label: s.ja, val: s.key }; }), 'species'));
  }

  function chooseSpecies(key) {
    var sp = speciesByKey(key);
    if (!sp) return;
    st.species = key; st.prev = []; st.texts = []; st.symptomsJa = []; st.onset = null; st.age = null;
    addUser(sp.ja);
    addBot('<p>' + esc(sp.ja) + 'ですね。気になる様子を、文章で書くか、下から選んでください。</p>' +
      chipsHtml((QUICK[key] || []).map(function (q) { return { label: q, val: q }; }), 'quick'));
    setInput(true);
  }

  // ---------- 急ぎ度 ----------
  function levelOf(resp, text) {
    var cands = (resp.disease_candidates || []).slice(0, 3);
    var sev = cands.map(function (c) { return String(c.severity || '').toLowerCase(); });
    var allText = st.texts.join(' ') + ' ' + text;
    if (RED_FLAGS.test(allText)) return 'red';
    if (sev.indexOf('emergency') >= 0 || sev.indexOf('critical') >= 0) return 'red';
    if (st.species === 'horse' && (resp.extracted_symptoms || []).indexOf('dig_colic_signs') >= 0) return 'red';
    if (sev.indexOf('high') >= 0 || sev.indexOf('severe') >= 0) return 'amber';
    if (SMALL_HERBIVORE[st.species] && /食べない|食欲が(ない|無い)|糞が(出ない|小さい|少ない)/.test(allText)) return 'amber';
    return 'blue';
  }
  function levelBox(level) {
    if (level === 'red') {
      return '<div class="vdc-level is-red"><b>すぐにお電話ください</b><p>急いで診察が必要なことがあります。いつから・何をしたかを伝えてください。</p>' +
        '<a class="vdc-bigtel" href="' + TEL_HREF + '">電話する ' + esc(TEL) + '</a></div>';
    }
    if (level === 'amber') {
      var extra = SMALL_HERBIVORE[st.species] ? '草食の小動物は、半日食べないだけでも急に悪くなることがあります。' : '';
      return '<div class="vdc-level is-amber"><b>今日か明日の受診をおすすめします</b><p>' + extra + '悪くなる時は、すぐにお電話ください。</p></div>';
    }
    return '<div class="vdc-level is-blue"><b>早めの受診をおすすめします</b><p>急に悪くなった時は、すぐにお電話ください。</p></div>';
  }

  // ---------- 答えの表示 ----------
  function showResult(resp, text) {
    var level = levelOf(resp, text);
    st.lastLevel = level;
    var details = resp.symptom_details || [];
    st.symptomsJa = details.map(function (d) { return d.name_ja || d.name_en || d.id; }).filter(Boolean);
    var cands = (resp.disease_candidates || []).slice(0, 3);
    var html = '';
    if (!(resp.extracted_symptoms || []).length && !st.prev.length) {
      html += '<p>うまく読み取れませんでした。「吐く」「下痢」「足を引きずる」のように、短く教えてください。</p>';
      html += chipsHtml((QUICK[st.species] || []).map(function (q) { return { label: q, val: q }; }), 'quick');
      if (RED_FLAGS.test(text)) html = levelBox('red') + html;
      addBot(html);
      return;
    }
    html += levelBox(level);
    if (st.symptomsJa.length) {
      html += '<p class="vdc-sub">読み取った様子</p><div class="vdc-tags">' + st.symptomsJa.map(function (s) { return '<span>' + esc(s) + '</span>'; }).join('') + '</div>';
    }
    if (cands.length) {
      html += '<p class="vdc-sub">考えられること（参考）</p><ol class="vdc-cands">';
      cands.forEach(function (c) {
        html += '<li><b>' + esc(c.name_ja || c.name_en || '') + '</b>' +
          (c.description_ja ? '<small>' + esc(trim(c.description_ja, 80)) + '</small>' : '') + '</li>';
      });
      html += '</ol>';
    }
    var fu = followUps(resp);
    if (fu.length) html += '<p class="vdc-sub">わかれば教えてください（精度が上がります）</p>' + chipsHtml(fu, 'follow');
    if (resp.low_info_warning) html += '<p class="vdc-small">様子をもう少し教えていただくと、より正しく調べられます。</p>';
    html += '<div class="vdc-actions">';
    var sp = speciesByKey(st.species);
    if (sp && sp.book) html += '<button type="button" class="vdc-book" data-act="book">この内容でWeb予約へ</button>';
    else html += '<a class="vdc-book" href="' + TEL_HREF + '">往診のご相談はお電話で</a>';
    html += '<a class="vdc-telbtn" href="' + TEL_HREF + '">電話する</a></div>';
    html += '<p class="vdc-small">VetDict（獣医師監修：上手 健太郎）の情報をもとにした参考情報です。診断ではありません。</p>';
    addBot(html);
  }

  function followUps(resp) {
    var out = [];
    (resp.follow_up_questions || []).forEach(function (q) {
      if (q.type === 'onset' && !st.onset) {
        (q.options || []).forEach(function (o) { out.push({ label: o.label_ja, val: 'onset:' + o.value }); });
      } else if (q.type === 'age' && st.age == null) {
        (q.options || []).forEach(function (o) { out.push({ label: o.label_ja, val: 'age:' + o.value }); });
      } else if (q.type === 'symptom_check') {
        (q.options || []).forEach(function (o) {
          var m = String(o.label_ja || '').match(/はい\s*[—-]\s*(.+)$/);
          if (m && !out.some(function (x) { return x.val === 'sym:' + m[1]; })) out.push({ label: m[1] + 'もある', val: 'sym:' + m[1] });
        });
      }
    });
    return out.slice(0, 7);
  }

  // ---------- 通信 ----------
  function warm() {
    if (st.warmed || DEMO) return;
    st.warmed = true;
    try { fetch(API + '/api/diagnostic-chat/categories?species=dog', { method: 'GET', mode: 'cors' }).catch(function () {}); } catch (e) { /* 何もしない */ }
  }

  function ask(text, extra) {
    if (st.busy) return;
    st.busy = true; setInput(false);
    var waiting = addBot('<p class="vdc-typing"><span></span><span></span><span></span> 調べています…</p>');
    var slow = setTimeout(function () {
      waiting.innerHTML = '<p class="vdc-typing"><span></span><span></span><span></span> 準備しています。初めは1分ほどかかることがあります…</p>';
    }, 6000);
    var body = { message: text, species: st.species, lang: 'ja', previous_symptoms: st.prev };
    if (st.onset) body.onset = st.onset;
    if (st.age != null) body.age_years = st.age;
    if (extra) Object.keys(extra).forEach(function (k) { body[k] = extra[k]; });

    var done = function (resp) {
      clearTimeout(slow); waiting.remove(); st.busy = false;
      if (resp && resp.accumulated_symptoms) st.prev = resp.accumulated_symptoms.slice(0, 40);
      showResult(resp || {}, text);
      setInput(true);
    };
    var fail = function () {
      clearTimeout(slow); waiting.remove(); st.busy = false;
      var html = '<p>うまくつながりませんでした。少し待ってから、もう一度お試しください。</p>';
      if (RED_FLAGS.test(text)) html = levelBox('red') + html;
      else html += '<p>お急ぎの時は、お電話ください。<a class="vdc-tel" href="' + TEL_HREF + '">' + esc(TEL) + '</a></p>';
      html += '<div class="vdc-actions"><button type="button" class="vdc-telbtn" data-act="retry" data-val="' + esc(text) + '">もう一度送る</button></div>';
      addBot(html);
      setInput(true);
    };

    if (DEMO) { setTimeout(function () { done(demoResponse(text)); }, 900); return; }
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 75000) : null;
    fetch(API + '/api/diagnostic-chat/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined
    })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) { if (timer) clearTimeout(timer); done(j); })
      .catch(function () { if (timer) clearTimeout(timer); fail(); });
  }

  function sendText(text) {
    text = String(text || '').trim();
    if (!text || !st.species) return;
    addUser(text);
    st.texts.push(text);
    ask(text);
  }

  // ---------- Web予約へ引き継ぐ ----------
  function handoff() {
    var sp = speciesByKey(st.species) || {};
    var summary = 'チャットでの相談：' + st.texts.join(' / ');
    if (st.symptomsJa.length) summary += '（読み取った様子：' + st.symptomsJa.join('・') + '）';
    var data = { species: sp.book || 'その他', speciesOther: sp.book === 'その他' ? sp.ja : '', text: summary.slice(0, 500), level: st.lastLevel, at: Date.now() };
    try { window.sessionStorage.setItem(HANDOFF_KEY, JSON.stringify(data)); } catch (e) { /* 保存できなくても予約ページへ */ }
    // 同じページに予約フォームがあれば、そのフォームに入れる（トップページ）
    if (document.getElementById('rsv-app')) {
      try {
        window.dispatchEvent(new CustomEvent('mv:chat-handoff', { detail: data }));
        addBot('<p>予約フォームに、相談の内容を入れました。続けて、診てほしい内容と日時を選んでください。</p>');
        return;
      } catch (e) { /* うまくいかない時は予約ページへ */ }
    }
    window.location.href = RESERVE;
  }

  // ---------- 見本の答え（data-api="demo"） ----------
  function demoResponse(text) {
    var t = st.texts.join(' ') + ' ' + text;
    var mk = function (ids, ja, cands) {
      return { extracted_symptoms: ids, accumulated_symptoms: ids, symptom_details: ja.map(function (n, i) { return { id: ids[i], name_ja: n }; }),
        disease_candidates: cands.map(function (c) { return { name_ja: c[0], severity: c[1], description_ja: c[2] }; }),
        follow_up_questions: [{ type: 'onset', options: [{ label_ja: '突然（24時間以内）', value: 'acute' }, { label_ja: '数日前から', value: 'subacute' }, { label_ja: '2週間以上前から', value: 'chronic' }] }],
        low_info_warning: ids.length < 3 ? 'x' : null };
    };
    if (/おしっこ|尿/.test(t)) return mk(['straining_to_urinate'], ['排尿困難'], [['尿道閉塞', 'emergency', '尿道がふさがり、おしっこが出なくなる病気です。オス猫に多く、命に関わります。'], ['特発性膀胱炎', 'moderate', '原因のはっきりしない膀胱の炎症です。ストレスと関係します。'], ['尿路結石症', 'high', '膀胱や尿道に結石ができる病気です。']]);
    if (/糞|食べない/.test(t) && st.species === 'rabbit') return mk(['appetite_loss', 'small_fecal_pellets'], ['食欲不振', '小さな糞粒'], [['消化管うっ滞', 'high', '腸の動きが弱まる病気です。うさぎで最も多い救急の一つです。'], ['毛球症', 'high', '飲み込んだ毛がお腹にたまる状態です。'], ['不正咬合', 'moderate', '歯が伸びすぎて、食べにくくなる病気です。']]);
    if (/吐/.test(t)) return mk(['vomiting', 'lethargy'], ['嘔吐', '無気力'], [['急性胃腸炎', 'low', '食べ物などによる、胃や腸の一時的な炎症です。'], ['炎症性腸疾患', 'moderate', '腸の慢性的な炎症です。'], ['膵炎', 'high', '膵臓の炎症です。強い腹痛を伴うことがあります。']]);
    return mk(['lethargy'], ['元気がない'], [['急性胃腸炎', 'low', '一時的な胃や腸の炎症です。'], ['発熱を伴う感染症', 'moderate', '感染による発熱です。'], ['痛みを伴う病気', 'moderate', '体のどこかの痛みです。']]);
  }

  // ---------- 開け閉め・操作 ----------
  function openPanel() {
    st.open = true; panel.hidden = false; launch.setAttribute('aria-expanded', 'true'); launch.classList.add('is-open');
    document.documentElement.classList.add('vdc-open');
    if (!log.childNodes.length) greet();
    warm();
    setTimeout(function () {
      var target = input.disabled ? panel.querySelector('.vdc-chip') : input;
      if (target) target.focus();
    }, 50);
  }
  function closePanel() {
    st.open = false; panel.hidden = true; launch.setAttribute('aria-expanded', 'false'); launch.classList.remove('is-open');
    document.documentElement.classList.remove('vdc-open');
    launch.focus();
  }

  // ページの中のチャットへ移る（右下のボタンから）
  function goInline() {
    try { panel.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { panel.scrollIntoView(); }
    setTimeout(function () {
      var target = input.disabled ? panel.querySelector('.vdc-chip') : input;
      if (target && (finePointer || input.disabled)) { try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); } }
    }, 450);
  }

  launch.addEventListener('click', function () { if (inline) goInline(); else if (st.open) closePanel(); else openPanel(); });
  panel.querySelector('.vdc-close').addEventListener('click', closePanel);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && st.open && !inline) closePanel(); });

  panel.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]');
    if (!b || st.busy) return;
    var act = b.getAttribute('data-act'), val = b.getAttribute('data-val');
    if (act === 'species') chooseSpecies(val);
    else if (act === 'quick') sendText(val);
    else if (act === 'retry') { addUser(val); ask(val); }
    else if (act === 'book') handoff();
    else if (act === 'follow') {
      if (val.indexOf('onset:') === 0) { st.onset = val.slice(6); addUser(b.textContent); ask(st.texts[st.texts.length - 1] || b.textContent); }
      else if (val.indexOf('age:') === 0) { st.age = parseFloat(val.slice(4)); addUser(b.textContent); ask(st.texts[st.texts.length - 1] || b.textContent); }
      else if (val.indexOf('sym:') === 0) sendText(val.slice(4));
    }
  });

  panel.querySelector('form').addEventListener('submit', function (e) {
    e.preventDefault();
    var t = input.value;
    input.value = ''; input.style.height = '';
    sendText(t);
  });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); panel.querySelector('form').requestSubmit ? panel.querySelector('form').requestSubmit() : sendBtn.click(); }
  });
  input.addEventListener('input', function () { input.style.height = ''; input.style.height = Math.min(input.scrollHeight, 110) + 'px'; });

  function mountInline(host) {
    inline = true; st.open = true;
    panel.hidden = false;
    panel.classList.add('vdc-panel--inline');
    panel.setAttribute('role', 'region');
    host.appendChild(panel);
    greet();
    log.scrollTop = 0; // あいさつの先頭から読めるように
    // 右下のボタンは、ページの中のチャットが見えている間は隠す
    document.body.appendChild(launch);
    launch.setAttribute('aria-expanded', 'false');
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (es) {
        es.forEach(function (e) {
          launch.classList.toggle('is-hidden', e.isIntersecting);
          if (e.isIntersecting) warm(); // 見えたら VetDict を起こしておく（初めは時間がかかるため）
        });
      }, { threshold: 0.15 }).observe(panel);
    } else warm();
  }

  function mount() {
    var host = document.getElementById('vdc-inline');
    if (host) { mountInline(host); return; }
    if (document.getElementById('rsv-app')) return; // 予約ページでは出さない
    document.body.appendChild(launch);
    document.body.appendChild(panel);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
