import json, re, sys
ORDER = {'blue': 0, 'amber': 1, 'red': 2}
def old_results(vig, rawp, oldsrc='vdchat_old.js'):
    js = open(oldsrc, encoding='utf-8').read()
    RED = re.compile(re.search(r"var RED_FLAGS = /(.*)/;\n", js).group(1))
    cases = json.load(open(vig))['cases']; raw = json.load(open(rawp)); out = []
    for c in cases:
        r = raw[c['id']]['resp']; top = (r.get('disease_candidates') or [])[:3]
        sev = [str(x.get('severity') or '').lower() for x in top]; t = c['text']
        if RED.search(t) or 'emergency' in sev or 'critical' in sev or (c['sp'] == 'horse' and 'dig_colic_signs' in (r.get('extracted_symptoms') or [])): lv = 'red'
        elif 'high' in sev or 'severe' in sev: lv = 'amber'
        elif c['sp'] in ('rabbit', 'guinea_pig', 'chinchilla') and re.search(r'食べない|食欲が(ない|無い)|糞が(出ない|小さい|少ない)', t): lv = 'amber'
        else: lv = 'blue'
        names = [x.get('name_ja') or '' for x in top]
        out.append({**c, 'got': lv, 'top3': names, 'tiers': [x.get('prevalence_tier') for x in top], 'secs': raw[c['id']]['secs'],
                    'hit': any(k in n for n in names for k in c['expect'])})
    return out
def summary(res):
    n = len(res); d = [ORDER[c['got']] - ORDER[c['level']] for c in res]
    red = [c for c in res if c['level'] == 'red']
    tum = sum(1 for c in res for nm in c['top3'][1:] if re.search('腫瘍|癌|肉腫|リンパ腫|細胞腫|骨髄腫|メラノーマ', nm) and not re.search('しこり|腫れ|できもの', c['text']))
    return {'n': n, 'exact': sum(x == 0 for x in d), 'under': sum(x < 0 for x in d), 'over': sum(x > 0 for x in d),
            'red_caught': sum(1 for c in red if c['got'] == 'red'), 'red_n': len(red), 'top3hit': sum(c['hit'] for c in res),
            'tumor_unasked': tum}
if __name__ == '__main__':
    import subprocess
    for name, vig, raw in [('dev', 'vignettes.json', 'raw_dev.json'), ('holdout', 'vignettes_holdout.json', 'raw_holdout.json')]:
        if name == 'holdout' and '--holdout' not in sys.argv: continue
        before = old_results(vig, raw)
        after = json.loads(subprocess.check_output(['node', 'eval_node.js', '../vdchat.js', vig, raw]))
        json.dump({'before': before, 'after': after}, open(f'scored_{name}.json', 'w'), ensure_ascii=False, indent=1)
        print(name, 'before', summary(before)); print(name, 'after ', summary(after))
        for b, a in zip(before, after):
            if b['got'] != a['got'] or b['top3'] != a['top3'] or ORDER[a['got']] != ORDER[a['level']]:
                print(' ', a['id'], a['level'], b['got'], '->', a['got'], '|', ' / '.join(a['top3']))
