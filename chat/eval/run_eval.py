"""Run fixed vignettes against the live VetDict chat API and grade with the widget's own urgency rules."""
import json, re, sys, time, urllib.request
JS = open('/home/claude/minamisoma-vet/chat/vdchat.js', encoding='utf-8').read()
RED = re.compile(re.search(r"var RED_FLAGS = /(.*)/;\n", JS).group(1))
SMALL = {'rabbit', 'guinea_pig', 'chinchilla'}
API = 'https://vetdict.info/api/diagnostic-chat/chat'

def level_of(resp, text, sp):
    cands = (resp.get('disease_candidates') or [])[:3]
    sev = [str(c.get('severity') or '').lower() for c in cands]
    if RED.search(text): return 'red'
    if 'emergency' in sev or 'critical' in sev: return 'red'
    if sp == 'horse' and 'dig_colic_signs' in (resp.get('extracted_symptoms') or []): return 'red'
    if 'high' in sev or 'severe' in sev: return 'amber'
    if sp in SMALL and re.search(r'食べない|食欲が(ない|無い)|糞が(出ない|小さい|少ない)', text): return 'amber'
    return 'blue'

def call(text, sp):
    body = json.dumps({'message': text, 'species': sp, 'lang': 'ja', 'previous_symptoms': []}).encode()
    req = urllib.request.Request(API, data=body, headers={'Content-Type': 'application/json'})
    t = time.time()
    with urllib.request.urlopen(req, timeout=90) as r:
        j = json.load(r)
    return j, time.time() - t

out = []
cases = json.load(open(sys.argv[1]))['cases']
for c in cases:
    try:
        j, secs = call(c['text'], c['sp'])
    except Exception as e:
        out.append({**c, 'error': str(e)}); continue
    top = (j.get('disease_candidates') or [])[:3]
    names = [x.get('name_ja') or x.get('name_en') or '' for x in top]
    lv = level_of(j, c['text'], c['sp'])
    out.append({**c, 'got': lv, 'secs': round(secs, 2), 'top3': names,
                'tiers': [x.get('prevalence_tier') for x in top], 'sev': [x.get('severity') for x in top],
                'symptoms': j.get('extracted_symptoms'), 'hit': any(k in n for n in names for k in c['expect']),
                'species_used': j.get('species') or j.get('detected_species')})
json.dump(out, open(sys.argv[2], 'w'), ensure_ascii=False, indent=1)
print('done', len(out))
