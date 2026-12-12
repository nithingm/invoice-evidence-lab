"""Generate synthetic source packets. Never imported by the decision engine."""
from pathlib import Path
from random import Random
import hashlib
import json
import pymupdf as pdf

ROOT = Path(__file__).parent
# Gold decisions are based on what a person can read, including scans.
LABELS = {
    'Straight match': 'approve', 'Over limit': 'review', 'Reduced limit': 'review',
    'Already paid': 'review', 'Incorrect total': 'review', 'Missing policy': 'review',
    'Scanned lines': 'approve', 'Raised limit': 'approve', 'Missing ledger': 'review',
    'At the limit': 'approve',
}


def sheet(doc, title, rows, scan=False):
    page = doc.new_page(width=420, height=420)
    page.draw_rect((0, 0, 420, 68), fill=(.08, .18, .22), width=0)
    page.insert_text((24, 24), 'NORTH QUAY   /   SYNTHETIC RECORD', fontsize=8, color=(.65,.87,.85))
    page.insert_text((24, 50), title, fontsize=17, fontname='hebo', color=(1,1,1))
    for i, (key, value) in enumerate(rows):
        y = 104 + i * 33
        page.draw_line((24, y+10), (396, y+10), color=(.86,.89,.9))
        page.insert_text((24, y), key, fontsize=11, color=(.26,.33,.37))
        page.insert_text((221, y), value, fontsize=12, fontname='hebo', color=(.08,.18,.22))
    page.insert_text((24, 399), f'ILLUSTRATIVE DATA ONLY                                    PAGE {len(doc):02}', fontsize=9)
    if scan:
        rect = pdf.Rect(18, 213, 398, 283)
        png = page.get_pixmap(clip=rect, matrix=pdf.Matrix(2, 2)).tobytes()
        page.add_redact_annot(rect)
        page.apply_redactions()
        page.insert_image(rect, stream=png)


def render(n, scenario):
    rng = Random(7057+n)
    vendor = f'V{rng.randrange(110, 990)}-{n:02}'
    number = f'INV-{8040+n}'
    amount = rng.randint(10000, 229900)
    part = rng.randint(4000, amount - 1000)
    total = amount + (6900 if scenario == 'Incorrect total' else 0)
    cap = total + rng.randint(100, 45000)
    if scenario in ('Over limit', 'Reduced limit'):
        cap = total - rng.randint(10, 2900)
    if scenario == 'At the limit':
        cap = total

    def usd(cents):
        return '$' + f'{cents//100:,}.{cents%100:02}'

    def policy(ref, effective, limit):
        return 'Purchase policy', [('Supplier', ref), ('Effective', effective), ('Limit', usd(limit))]

    with pdf.open() as doc:
        sheet(doc, 'Invoice', [('Supplier', vendor), ('Invoice ID', number), ('Issued', '2026-09-15'),
                              ('Currency', 'USD'), ('Services', usd(part)), ('Materials', usd(amount-part)),
                              ('Total', usd(total))], scenario == 'Scanned lines')
        pages = [policy('V000-00', '2026-09-01', total+20000)]
        if scenario in ('Reduced limit', 'Raised limit'):
            pages.append(policy(vendor, '2026-01-01', total + (9000 if scenario == 'Reduced limit' else -5000)))
        current = None
        if scenario != 'Missing policy':
            current = policy(vendor, '2026-08-01', cap)
            pages.append(current)
        if n % 3 == 0:
            pages.append(policy(vendor, '2027-01-01', total+2000))
        if scenario != 'Missing ledger':
            pages.append(('Payment ledger', [('Supplier', vendor), ('Paid ID', number if scenario == 'Already paid' else f'INV-{n+4600}')]))
        rng.shuffle(pages)
        for page in pages:
            sheet(doc, *page)
        return doc.tobytes(garbage=4, deflate=True, no_new_id=True), pages.index(current)+2 if current else None


def freeze(folder):
    folder.mkdir(parents=True, exist_ok=False)
    rows = []
    for i in range(6):
        scenarios = list(LABELS)
        Random(2026+i).shuffle(scenarios)
        for offset, scenario in enumerate(scenarios):
            n = i * 10 + offset + 1
            data, policy_page = render(n, scenario)
            name = f'Q{n:03}'
            (folder / (name+'.pdf')).write_bytes(data)
            rows.append(dict(id=name, split='dev' if n <= 20 else 'test', scenario=scenario,
                             gold=LABELS[scenario], policy_page=policy_page, sha256=hashlib.sha256(data).hexdigest()))
    (folder/'cases.json').write_text(json.dumps(rows, indent=2)+'\n', encoding='utf-8')


if __name__ == '__main__':
    freeze(ROOT/'packets')
