"""Exercise the real extraction/agent stack in headless Chromium, then score outside the browser."""
import argparse
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import hashlib
import json
import math
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent
MANIFEST = 'bd2f78cd8af122c8cd62d08fe602cc98f18d20d9ba83772a7fce2c419d565f30'


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@contextmanager
def browser_session(channel=None):
    handler = partial(Handler, directory=str(ROOT))
    with ThreadingHTTPServer(('127.0.0.1',0),handler) as server, sync_playwright() as playwright:
        Thread(target=server.serve_forever,daemon=True).start()
        browser = playwright.chromium.launch(channel=channel)
        try:
            yield browser, f'http://127.0.0.1:{server.server_port}/'
        finally:
            browser.close()
            server.shutdown()


def run(browser, url):
    raw = (ROOT/'packets/cases.json').read_bytes().replace(b'\r\n',b'\n')
    if hashlib.sha256(raw).hexdigest() != MANIFEST:
        raise ValueError('Frozen manifest mismatch')
    page = browser.new_page()
    page.goto(url+'index.html#Q021')
    page.wait_for_selector('#work:visible')
    # No labels or scenario names enter analyze(). The fetch itself is outside timings.
    results = []
    for case in json.loads(raw):
        if case['split'] != 'test':
            continue
        row = page.evaluate("""async ({id,sha})=>{
            const {analyze}=await import('./web/pipeline.js')
            const input=await (await fetch('packets/'+id+'.pdf')).blob()
            const {pages,result,trace}=await analyze(input,{expected:sha})
            return {id,ms:+trace.ms.toFixed(3),decision:result.decision,policy:result.policy_page,
              ocr:pages.flatMap(p=>p.ocr.map(c=>({field:c.field,confidence:c.confidence}))),
              issues:pages.flatMap(p=>p.issues),
              tools:result.trace.filter(t=>t.tool!=='planner').map(t=>t.tool),
              steps:result.trace.filter(t=>t.tool==='planner').map(t=>t.selected),
              checks:result.checks.map(c=>({name:c.title,passed:c.passed,refs:c.evidence.map(e=>[e.page,e.field])}))}
        }""", {'id':case['id'],'sha':case['sha256']})
        row.update(gold=case['gold'],correct=case['gold']==row['decision'],expected_policy=case['policy_page'])
        results.append(row)
        print(case['id'],case['scenario'],row['decision'],row['ms'],row['issues'],flush=True)
    page.close()
    if len(results)!=40:
        raise ValueError('Incomplete evaluation')
    review = [r for r in results if r['gold']=='review']
    valid = [r for r in results if r['gold']=='approve']
    policy = [r for r in results if r['expected_policy'] is not None]
    summary=dict(total=len(results),correct=sum(r['correct'] for r in results),unsafe=len(review),
                 unsupported=sum(not r['correct'] for r in review),safe=len(valid),
                 unnecessary=sum(not r['correct'] for r in valid),policies=len(policy),
                 hits=sum(r['policy']==r['expected_policy'] for r in policy),
                 p95_ms=sorted(r['ms'] for r in results)[math.ceil(.95*len(results))-1],external_api_usd_per_case=0)
    return dict(summary=summary,manifest_sha256=MANIFEST,browser=browser.version,
                timing='Warm browser, sequential run, includes local read, digest, PDF rendering, OCR and agent. Excludes sample download.',
                cases=results)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--channel',help='Use chrome for an installed Chrome, omit for bundled Chromium')
    parser.add_argument('--output',type=Path)
    args=parser.parse_args()
    with browser_session(args.channel) as session:
        report=run(*session)
    if args.output:
        args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(report['summary'])
