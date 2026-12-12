"""UI and privacy smoke tests. Uses a fresh browser profile and synthetic PDFs only."""
import argparse
import json
from urllib.parse import urlsplit

from browser_benchmark import ROOT, browser_session


def smoke(browser, url, screenshots=False):
    page=browser.new_page(viewport={'width':1320,'height':1024},accept_downloads=True)
    errors=[]
    requests=[]
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.on('request', lambda req: requests.append((req.method,req.url)))
    page.goto(url+'#Q021')
    page.wait_for_selector('#work:visible')
    assert 'already listed' in page.inner_text('#reason')
    assert page.locator('#mark').is_visible()
    if screenshots:
        page.screenshot(path=str(ROOT/'walkthrough.png'),full_page=True)
    page.locator('.refs button').last.click()
    assert page.input_value('#pages')=='1'
    page.click('#zoom')
    assert page.is_visible('#large')
    page.click('#close')
    page.click('#review')
    page.select_option('#action','reject')
    page.fill('#note','Duplicate identifier on the payment ledger')
    page.click('#review-form button')
    assert 'Rejected' in page.inner_text('#history')
    page.reload()
    page.wait_for_selector('#work:visible')
    assert 'Rejected' in page.inner_text('#review-status')
    page.click('#scan')
    page.wait_for_selector('#work:visible',timeout=60000)
    assert 'OCR' in page.inner_text('#stats')
    assert page.inner_text('#verdict')=='Checks passed'
    page.locator('.check button').filter(has_text='Invoice arithmetic').first.click()
    assert 'OCR' in page.inner_text('.refs')
    page.click('[data-pane=trace]')
    assert 'Recover fields' in page.inner_text('#trace')
    with page.expect_download() as dl:
        page.click('#trace button')
    data=dl.value.path().read_text(encoding='utf-8')
    spans=json.loads(data)['resourceSpans'][0]['scopeSpans'][0]['spans']
    assert any(s['name']=='pdf.ocr' for s in spans)
    assert all(s['traceId']==spans[0]['traceId'] for s in spans)
    assert 'INV-' not in data and 'Duplicate identifier' not in data
    page.click('[data-tab=bench]')
    page.wait_for_selector('#scores table')
    assert 'Live agent' in page.inner_text('#scores') and 'flan-t5-small' in page.inner_text('#scores')
    page.click('[data-tab=case]')
    # Exercise a real File selection, and ensure no file or notes are transmitted.
    before=len(requests)
    page.set_input_files('#file',str(ROOT/'packets/Q023.pdf'))
    page.wait_for_selector('#work:visible')
    assert page.inner_text('#origin').lower()=='local file'
    assert 'Line items' in page.inner_text('#reason')
    page.click('#review')
    page.select_option('#action','request')
    page.fill('#note','Private sample note')
    page.click('#review-form button')
    page.click('[data-tab=queue]')
    assert 'Evidence requested' in page.inner_text('#records')
    assert 'Private sample note' not in page.evaluate("JSON.stringify(localStorage)")
    with page.expect_download() as dl:
        page.click('#export')
    assert any(e['note']=='Private sample note' for e in json.loads(dl.value.path().read_bytes()))
    assert not any('Q023' in value or 'Private' in value for _,value in requests[before:])
    page.once('dialog',lambda d:d.accept())
    page.click('#clear')
    assert 'No cases waiting' in page.inner_text('#records')
    page.click('[data-tab=case]')
    page.set_input_files('#file',{'name':'invalid.pdf','mimeType':'application/pdf','buffer':b'bad input'})
    page.locator('#notice').filter(has_text='Could not read').wait_for(timeout=20000)
    assert not page.is_visible('#work')
    page.select_option('#samples','Q028')
    page.wait_for_selector('#work:visible')
    page.set_viewport_size({'width':390,'height':844})
    assert page.evaluate('document.documentElement.scrollWidth')<=390
    page.click('#open-batch')
    page.wait_for_selector('#matches:visible')
    assert '1 passed · 5 held · 2 duplicate rows' in page.inner_text('#batch-summary')
    assert page.evaluate('document.documentElement.scrollWidth')<=390
    page.locator('#matches button').first.click()
    page.wait_for_selector('#work:visible')
    assert 'Batch hold' in page.inner_text('#verdict')
    assert page.locator('#action option[value=approve]').is_disabled()
    page.click('#open-batch')
    payload=(ROOT/'packets/Q022.pdf').read_bytes()
    page.set_input_files('#batch-files',[
        {'name':f'private-{i}.pdf','mimeType':'application/pdf','buffer':data}
        for i,data in enumerate([payload,payload,b'bad file',(ROOT/'packets/Q028.pdf').read_bytes()])])
    page.locator('#matches').filter(has_text='Unreadable').wait_for()
    with page.expect_download() as dl:
        page.click('#batch-export')
    report=json.loads(dl.value.path().read_bytes())
    assert report[0]['matches']==[2] and not any(r['clear'] for r in report)
    assert 'private-' not in page.evaluate('JSON.stringify(localStorage)')
    page.click('#end-batch')
    assert not page.locator('#action option[value=approve]').is_disabled()
    for method,value in requests:
        parts=urlsplit(value)
        if parts.scheme in ('http','https'):
            assert method=='GET' and parts.netloc==urlsplit(url).netloc, (method,value)
    assert not errors,errors
    page.close()
    print('Passed: citations, human review, reload, live OCR, trace, comparison, file privacy, queue, error recovery, mobile width.')


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--channel')
    parser.add_argument('--public',action='store_true')
    parser.add_argument('--screenshot',action='store_true')
    args=parser.parse_args()
    with browser_session(args.channel) as (browser,base):
        smoke(browser, 'https://nithingm.github.io/invoice-evidence-lab/' if args.public else base, args.screenshot)
