"""Two PDF decision paths. Input is PDF bytes only, never case metadata."""
from collections import Counter
from datetime import date
from decimal import Decimal
import math
import re

import faiss
import numpy as np
import pymupdf as pdf


def extract(data):
    result = []
    with pdf.open(stream=data, filetype='pdf') as doc:
        for page in doc:
            blocks = page.get_text('blocks')
            values, boxes = {}, {}
            for x0, y0, x1, y1, text, *_ in blocks[2:-1]:
                parts = text.strip().splitlines()
                if len(parts) != 2 or parts[0] in values:
                    raise ValueError('Unexpected field layout')
                key, value = parts
                values[key] = value
                boxes[key] = [round(z, 2) for z in (x0,y0,x1,y1)]
            result.append(dict(page=page.number+1, title=blocks[1][4].strip(), fields=values, boxes=boxes))
    return result


def retrieve(pages, supplier):
    """TF-IDF vectors with exact cosine search over all candidate pages."""
    def tokens(s):
        return Counter(re.findall(r'[a-z0-9-]+', s.lower()))
    docs = [tokens(p['title']+' '+' '.join(p['fields'].values())) for p in pages]
    terms = sorted(set().union(*docs))
    weights = np.array([1+math.log((1+len(docs))/(1+sum(t in d for d in docs))) for t in terms], dtype='float32')

    def vectors(items):
        matrix = np.array([[d[t] for t in terms] for d in items], dtype='float32') * weights
        faiss.normalize_L2(matrix)
        return matrix

    index = faiss.IndexFlatIP(len(terms))
    index.add(vectors(docs))
    scores, order = index.search(vectors([tokens('Purchase policy '+supplier)]), len(docs))
    return [dict(page=pages[i]['page'], score=round(float(s), 4)) for s,i in zip(scores[0], order[0])]


def money(value):
    if not re.fullmatch(r'\$(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}', value):
        raise ValueError('Expected USD with cents')
    return Decimal(value[1:].replace(',', ''))


def decide(data, guarded):
    pages = extract(data)
    invoice = pages[0]['fields']
    supplier = invoice['Supplier']
    ranked = retrieve(pages[1:], supplier)
    steps = []
    policy = None

    def check(title, passed, note, page, field):
        steps.append(dict(title=title, passed=passed, note=note, page=page, field=field))

    def result():
        return dict(decision='approve' if all(t['passed'] for t in steps) else 'review',
                    policy_page=policy and policy['page'], checks=steps, ranked=ranked)

    candidates = [pages[r['page']-1] for r in ranked]
    if guarded:
        issued = date.fromisoformat(invoice['Issued'])
        applicable = [p for p in candidates if p['title']=='Purchase policy'
                      and p['fields']['Supplier']==supplier and date.fromisoformat(p['fields']['Effective']) <= issued]
        if applicable:
            latest = max(p['fields']['Effective'] for p in applicable)
            valid = [p for p in applicable if p['fields']['Effective']==latest]
            if len(valid)==1:
                policy = valid[0]
        check('Applicable policy', bool(policy),
              'Supplier matches. Effective '+policy['fields']['Effective']+'.' if policy else 'No unique effective policy for '+supplier+'.',
              policy['page'] if policy else 1, 'Effective' if policy else 'Supplier')
    else:
        top = candidates[0]
        if top['title']=='Purchase policy':
            policy = top
        check('Nearest page', bool(policy), f"Highest cosine score {ranked[0]['score']:.3f}.", top['page'], 'Supplier')

    if policy:
        cap = policy['fields']['Limit']
        total = invoice['Total']
        check('Spending limit', money(total) <= money(cap), f'Invoice {total} against a {cap} limit.', policy['page'], 'Limit')

    if guarded:
        lines = [invoice.get(key) for key in ('Services', 'Materials')]
        if all(lines):
            amount = sum(map(money, lines))
            check('Invoice arithmetic', amount==money(invoice['Total']),
                  f"Lines sum to $" + f"{amount:,.2f}. Stated total " + invoice['Total'] + '.', 1, 'Total')
        else:
            check('Invoice arithmetic', False, 'Line items lack selectable text. Send the scan for review.', 1, 'Scan')
        books = [p for p in candidates if p['title']=='Payment ledger' and p['fields']['Supplier']==supplier]
        if len(books)!=1 or not books[0]['fields'].get('Paid ID'):
            check('Payment history', False, 'No unique payment ledger for this supplier.', 1, 'Invoice ID')
        else:
            paid = books[0]['fields']['Paid ID']
            duplicate = invoice['Invoice ID']==paid
            check('Payment history', not duplicate, paid+' is already paid.' if duplicate else 'No duplicate invoice ID.',
                  books[0]['page'], 'Paid ID')
    return result()
