// node eval_node.js <vdchat.js> <vignettes.json> <raw.json>  -> JSON results (new rules, run from the widget source)
const fs = require('fs');
const [,, src, vig, rawp] = process.argv;
const js = fs.readFileSync(src, 'utf8');
const block = js.slice(js.indexOf('// ---- triage:start'), js.indexOf('// ---- triage:end'));
const api = new Function(block + '\nreturn {triage, pickCands};')();
const cases = JSON.parse(fs.readFileSync(vig, 'utf8')).cases, raw = JSON.parse(fs.readFileSync(rawp, 'utf8'));
const out = cases.map(c => {
  const r = raw[c.id].resp, shown = api.pickCands(r.disease_candidates, c.text);
  const names = shown.map(x => x.name_ja || x.name_en || '');
  return { ...c, got: api.triage(r, c.text, c.sp), top3: names, tiers: shown.map(x => x.prevalence_tier), secs: raw[c.id].secs,
    hit: names.some(n => c.expect.some(k => n.includes(k))), symptoms: r.extracted_symptoms };
});
console.log(JSON.stringify(out));
