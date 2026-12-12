"""Run from this directory with python benchmark.py. Timings vary by machine."""
from pathlib import Path
from time import perf_counter_ns
import argparse
import hashlib
import json
import math

from engine import decide, extract

ROOT = Path(__file__).parent
PACKETS = ROOT/'packets'
MANIFEST = 'bd2f78cd8af122c8cd62d08fe602cc98f18d20d9ba83772a7fce2c419d565f30'


def cases():
    raw = (PACKETS/'cases.json').read_bytes().replace(b'\r\n', b'\n')
    if hashlib.sha256(raw).hexdigest() != MANIFEST:
        raise ValueError('Frozen labels or packet references changed')
    for case in json.loads(raw):
        data = (PACKETS/(case['id']+'.pdf')).read_bytes()
        if hashlib.sha256(data).hexdigest()!=case['sha256']:
            raise ValueError('Changed packet '+case['id'])
        yield case, data


def evaluate(case, data):
    row = dict(case)
    for key, guarded in [('baseline', False), ('checked', True)]:
        start = perf_counter_ns()
        result = decide(data, guarded)
        result['ms'] = round((perf_counter_ns()-start)/1e6, 3)
        row[key] = result
    row['pages'] = extract(data)
    return row


def aggregate(rows, key):
    safe = [r for r in rows if r['gold']=='approve']
    unsafe = [r for r in rows if r['gold']=='review']
    policies = [r for r in rows if r['policy_page']]
    return dict(total=len(rows), correct=sum(r[key]['decision']==r['gold'] for r in rows),
                unsafe=len(unsafe), unsupported=sum(r[key]['decision']=='approve' for r in unsafe),
                escalated=sum(r[key]['decision']=='review' for r in unsafe),
                safe=len(safe), unnecessary=sum(r[key]['decision']=='review' for r in safe),
                policies=len(policies), hits=sum(r[key]['policy_page']==r['policy_page'] for r in policies),
                p95_ms=sorted(r[key]['ms'] for r in rows)[math.ceil(.95*len(rows))-1],
                external_api_usd_per_case=0)


def run(split):
    rows = [evaluate(c,data) for c,data in cases() if c['split']==split]
    summary = {key:aggregate(rows,key) for key in ('baseline','checked')}
    print(split, json.dumps(summary, indent=2))
    return dict(summary=summary, cases=rows)


if __name__=='__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--dev', action='store_true')
    if parser.parse_args().dev:
        run('dev')
    else:
        result = run('test')
        (ROOT/'results.json').write_text(json.dumps(result, indent=2)+'\n', encoding='utf-8')
        from demo import build
        build(result)
