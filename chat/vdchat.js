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

  // ---- triage:start（急ぎ度と「考えられること」の選び方。tests でもこの部分をそのまま動かします）
  // 「出ない」は、丁寧な言い方（出ません・出ていない・出ず）も同じに扱う
  var NOT_OUT = '出(?:ない|ません|ていない|ていません|てない|てません|ず|なく)';
  var NOT_EAT = '食べ(?:ない|ません|ていない|ていません|てない|てません|ず|なく)';
  // すぐにお電話いただきたい言葉（飼い主さんの言い方）
  var RED_FLAGS = new RegExp('呼吸が(苦し|荒|おかし|速|早)|息が(苦し|荒)|口を開けて(呼吸|息)|開口呼吸|舌が(紫|青)|けいれん|痙攣|ひきつけ|' +
    '意識が(ない|無い|ありません|なくな)|ぐったりして動かない|倒れ|立てな|立たなく|立っていられな|起き上がれな|立ち上がれな|出血が止まらな|大量に出血|血を吐|交通事故|車に(ひかれ|はね)|' +
    '高い所から落ち|熱中症|吐こうとしても(吐けな|何も' + NOT_OUT + ')|吐きたそうで吐けな|お腹がパンパン|(おしっこ|尿)が' + NOT_OUT + '|' +
    '食べてしま|飲み込ん|誤食|中毒|殺虫剤|殺鼠剤|保冷剤|チョコ|キシリトール|玉ねぎ|ネギ|ぶどう|ブドウ|レーズン|ユリ|百合|人の薬|' +
    '難産|お産が進ま|前掻き|転げ回|転がる');
  var TOXIN = /食べてしま|飲み込ん|誤食|中毒|殺虫剤|殺鼠剤|保冷剤|チョコ|キシリトール|玉ねぎ|ネギ|ぶどう|ブドウ|レーズン|ユリ|百合|人の薬|なめてしま|舐めてしま/;
  var SMALL_HERBIVORE = { rabbit: 1, guinea_pig: 1, chinchilla: 1 };
  var EAT_LOSS = new RegExp(NOT_EAT + '|食欲が(ない|無い|ありません|落ち)');
  var FECES_STOP = new RegExp('(糞|ふん|うんち|便)が' + NOT_OUT);
  // 種ごとに「すぐ」の目安が違うもの
  var RED_BY_SPECIES = {
    // 草食の小動物：食べず、糞も出ていない＝消化管が止まっている恐れ
    rabbit: function (t) { return EAT_LOSS.test(t) && FECES_STOP.test(t); },
    guinea_pig: function (t) { return EAT_LOSS.test(t) && FECES_STOP.test(t); },
    chinchilla: function (t) { return EAT_LOSS.test(t) && FECES_STOP.test(t); },
    // 鳥：止まり木から落ちる・床でじっとしている＝弱っている合図
    bird: function (t) { return /止まり木から落ち|(床|下|底)で(じっと|うずくま)|膨らませて(じっと|動かな)/.test(t) || BREATH_EFFORT.test(t); },
    cat: function (t) { return /ハアハア|はあはあ/.test(t) || /お腹で(息|呼吸)/.test(t); }
  };
  // 呼吸の苦しさ（鳥・小動物・爬虫類では、見えた時点で急ぎ）
  var BREATH_EFFORT = /(尾|しっぽ|尻尾)[^。]*?上下|(呼吸|息)[^。]*?(荒|速|早|苦し|音|ゼーゼー|ヒューヒュー)|ゼーゼー|ヒューヒュー|ハアハア|口を開けて|お腹で(息|呼吸)/;
  ['rabbit', 'guinea_pig', 'chinchilla', 'hamster', 'ferret', 'reptile'].forEach(function (k) {
    var prev = RED_BY_SPECIES[k];
    RED_BY_SPECIES[k] = function (t) { return (prev ? prev(t) : false) || BREATH_EFFORT.test(t); };
  });
  // 今日か明日の受診が目安になる言葉（教科書的な受診の目安）
  var AMBER_FLAGS = [
    /(吐|嘔吐|下痢|軟便)[^。]*?(元気がな|元気が無|ぐったり|食べな|食欲がな)|(元気がな|ぐったり)[^。]*?(吐|下痢)/, // 吐く・下痢＋元気や食欲の低下
    /咳[^。]*?(夜|寝)|(夜|寝)[^。]*?咳/, // 夜や寝ている時の咳
    /首が傾|斜頸|ぐるぐる回/, // 急な首の傾き
    /(元気がな|元気が無|ぐったり)[^。]*?(食べ|食欲)|(食べ|食欲)[^。]*?(元気がな|ぐったり)/, // 元気と食欲がどちらも落ちている
    /痛が|痛そう|キャン|悲鳴|歯ぎしり|背中を丸め/, // 痛みのしぐさ
    /腫れ[^。]*?(熱|膿|赤)|(熱|膿|赤)[^。]*?腫れ|膿が出/, // 熱や膿を伴う腫れ
    /目を(しょぼしょぼ|細め|開けられな|開けな)|目が(開かな|開けられな)|しょぼしょぼ/ // 目の痛みのしぐさ
  ];
  // 猫の排尿の異常（血尿・何度もトイレ）：オスは尿道が詰まることがあるため、早めに
  var CAT_URINE = /血尿|おしっこに血|尿に血|(トイレ|おしっこ)[^。]*?何度も|頻尿/;
  function longNoEat(t) { // 2日以上食べていない
    return EAT_LOSS.test(t) && /([2-9２-９二三四五六七]|何|数)\s*日|丸一日|1日以上/.test(t);
  }
  var TUMOR = /腫瘍|癌|がん|肉腫|リンパ腫|白血病|骨髄腫|細胞腫|メラノーマ/;
  var MASS_WORD = /しこり|腫れ|腫瘤|できもの|こぶ|イボ|いぼ|ふくらみ|塊|かたまり/;
  var TIER_RANK = { very_common: 0, common: 0, uncommon: 1, rare: 2 };

  // 飼い主さんに見せる「考えられること」：腫瘍は、しこり等の言葉がある時だけ上に出す。
  // 一般的な病気を先に、まれな病気は後に（VetDict の順は崩しすぎない）。
  function pickCands(list, allText) {
    var arr = (list || []).slice(0, 8).map(function (c, i) { return { c: c, i: i }; });
    var massOk = MASS_WORD.test(allText);
    arr.forEach(function (x) {
      var tier = TIER_RANK.hasOwnProperty(x.c.prevalence_tier) ? TIER_RANK[x.c.prevalence_tier] : 0.5; // 頻度の記録がない病気は中間
      var tumorPenalty = (!massOk && TUMOR.test(x.c.name_ja || x.c.name_en || '')) ? 6 : 0;
      x.k = x.i + tier * 1.5 + tumorPenalty;
    });
    arr.sort(function (a, b) { return a.k - b.k || a.i - b.i; });
    return arr.slice(0, 3).map(function (x) { var c = Object.assign({}, x.c); c._apiRank = x.i; return c; });
  }

  function triage(resp, allText, species) {
    var shown = pickCands(resp.disease_candidates, allText);
    var sev = function (c) { return String((c && c.severity) || '').toLowerCase(); };
    if (RED_FLAGS.test(allText)) return 'red';
    if (RED_BY_SPECIES[species] && RED_BY_SPECIES[species](allText)) return 'red';
    // VetDict の上位3つに「緊急」の病気がある時
    if (shown.some(function (c) { return c._apiRank < 3 && /emergency|critical/.test(sev(c)); })) return 'red';
    if (species === 'horse' && (resp.extracted_symptoms || []).indexOf('dig_colic_signs') >= 0) return 'red';
    // 見せる3つに「重い」病気があれば今日か明日（見落としを避ける側に倒す）
    if (shown.some(function (c) { return /high|severe/.test(sev(c)); })) return 'amber';
    if (SMALL_HERBIVORE[species] && (EAT_LOSS.test(allText) || /糞が(小さ|少な)/.test(allText))) return 'amber';
    if (species === 'cat' && (EAT_LOSS.test(allText) || CAT_URINE.test(allText))) return 'amber';
    if (longNoEat(allText)) return 'amber';
    if (AMBER_FLAGS.some(function (re) { return re.test(allText); })) return 'amber';
    return 'blue';
  }
  // ---- triage:end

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
    return triage(resp, st.texts.join(' ') + ' ' + text, st.species);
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
    var allText = st.texts.join(' ') + ' ' + text;
    var cands = pickCands(resp.disease_candidates, allText);
    var html = '';
    if (!(resp.extracted_symptoms || []).length && !st.prev.length) {
      // 読み取れなくても、急ぎの合図があれば先に伝える
      if (level !== 'blue') html += levelBox(level);
      if (TOXIN.test(allText)) {
        html += '<p>中毒のおそれがあります。何を・どれくらい・いつ食べたかを、お電話でお伝えください。吐かせる処置は、自己判断でしないでください。</p>';
      } else {
        html += '<p>うまく読み取れませんでした。「吐く」「下痢」「足を引きずる」のように、短く教えてください。</p>';
        html += chipsHtml((QUICK[st.species] || []).map(function (q) { return { label: q, val: q }; }), 'quick');
      }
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
      if (triage({}, st.texts.join(' ') + ' ' + text, st.species) === 'red') html = levelBox('red') + html;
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
