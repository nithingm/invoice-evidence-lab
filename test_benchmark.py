import hashlib
import json
import unittest
from collections import Counter
from decimal import Decimal

from benchmark import ROOT, aggregate, cases, evaluate
from engine import money
from fixtures import render


class EvaluationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.packets = list(cases())
        cls.rows = [evaluate(c, data) for c, data in cls.packets]

    def test_splits(self):
        self.assertEqual(Counter(r['split'] for r in self.rows), {'dev':20, 'test':40})
        self.assertEqual(len({r['pages'][0]['fields']['Supplier'] for r in self.rows}), 60)
        self.assertEqual(len({r['sha256'] for r in self.rows}), 60)
        self.assertEqual(set(Counter(r['scenario'] for r in self.rows if r['split']=='test').values()), {4})

    def test_frozen_output(self):
        saved = json.loads((ROOT/'results.json').read_bytes())
        test = [r for r in self.rows if r['split']=='test']
        for path in ('baseline', 'checked'):
            for row, published in zip(test, saved['cases'], strict=True):
                self.assertEqual(row['id'], published['id'])
                for key in ('decision', 'checks', 'policy_page'):
                    self.assertEqual(row[path][key], published[path][key])
            stats = aggregate(test, path)
            for name, count in stats.items():
                if name!='p95_ms':
                    self.assertEqual(count, saved['summary'][path][name])

    def test_checks_and_citations(self):
        for r in self.rows:
            with self.subTest(case=r['id']):
                actual = r['checked']
                self.assertEqual(actual['policy_page'], r['policy_page'])
                self.assertEqual(actual['decision'], 'review' if r['scenario']=='Scanned lines' else r['gold'])
                for check in actual['checks']:
                    fields = r['pages'][check['page']-1]['fields']
                    if check['field']=='Scan':
                        self.assertNotIn('Services', fields)
                        self.assertFalse(check['passed'])
                    else:
                        self.assertIn(check['field'], fields)

    def test_failure_reasons(self):
        expected = {'Missing policy':'Applicable policy', 'Missing ledger':'Payment history',
                    'Incorrect total':'Invoice arithmetic', 'Already paid':'Payment history',
                    'Over limit':'Spending limit', 'Reduced limit':'Spending limit'}
        for row in self.rows:
            if row['scenario'] in expected:
                failures = [t['title'] for t in row['checked']['checks'] if not t['passed']]
                self.assertEqual(failures,[expected[row['scenario']]])

    def test_cents(self):
        self.assertEqual(money('$1,000.25')+money('$0.09'), Decimal('1000.34'))
        for invalid in ('1', '$1.0', '$1,00.01', '$1.000'):
            with self.assertRaises(ValueError):
                money(invalid)

    def test_regenerate_packet(self):
        case, data = self.packets[0]
        rendered, _ = render(1,case['scenario'])
        self.assertEqual(hashlib.sha256(rendered).hexdigest(), case['sha256'])


if __name__=='__main__':
    unittest.main()
