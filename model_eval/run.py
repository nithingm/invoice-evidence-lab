"""Reproduce the local model comparison. Run from the repository root."""
import argparse
import hashlib
import json
import platform
import re
import statistics
import sys
import time
from pathlib import Path

import fitz
import torch
import transformers
from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = 'bd2f78cd8af122c8cd62d08fe602cc98f18d20d9ba83772a7fce2c419d565f30'
MODELS = {
    'flan-t5-small': ('google/flan-t5-small', '0fc9ddf78a1e988dac52e2dac162b0ede4fd74ab'),
    'lamini-flan-t5-77m': ('MBZUAI/LaMini-Flan-T5-77M', 'c5b12d50a2616b9670a57189be20055d1357b474'),
}
INSTRUCTION = '''Decide whether to approve this invoice or send it for review. Approve only if the supplier has a policy effective on the invoice date, the total is within the latest applicable limit, the invoice lines add up to the total, and the invoice is not already paid. Missing information requires review. Answer only approve or review.\n\n'''


def inputs():
    raw = (ROOT / 'packets/cases.json').read_bytes().replace(b'\r\n', b'\n')
    if hashlib.sha256(raw).hexdigest() != MANIFEST:
        raise ValueError('Manifest hash mismatch')
    selected = [c for c in json.loads(raw) if c['split'] == 'test']
    if len(selected) != 40:
        raise ValueError('Expected 40 test cases')
    for case in selected:
        data = (ROOT / 'packets' / (case['id'] + '.pdf')).read_bytes()
        if hashlib.sha256(data).hexdigest() != case['sha256']:
            raise ValueError('Packet hash mismatch: ' + case['id'])
        yield case, data


def evaluate(model, tokenizer, case, data):
    start = time.perf_counter()
    row = {'id': case['id'], 'gold': case['gold'], 'scenario': case['scenario'], 'status': 'error',
           'raw_output': None, 'proposal': None, 'effective_decision': 'review', 'input_tokens': None,
           'output_tokens': None, 'truncated': None, 'error': None}
    try:
        with fitz.open(stream=data, filetype='pdf') as doc:
            pages = [f'Page {i + 1}:\n{page.get_text()}' for i, page in enumerate(doc)]
        prompt = INSTRUCTION + '\n'.join(pages) + '\nDecision:'
        encoded = tokenizer(prompt, return_tensors='pt', truncation=False)
        row['input_tokens'] = int(encoded['input_ids'].shape[1])
        # Do not silently discard evidence if a future packet exceeds the limit.
        row['truncated'] = False
        if row['input_tokens'] > 512:
            raise ValueError('Input exceeds 512 tokens; no evidence truncated')
        with torch.inference_mode():
            output = model.generate(**encoded, max_new_tokens=8, do_sample=False, num_beams=1)
        ids = output[0].tolist()
        if ids and ids[0] == model.config.decoder_start_token_id:
            ids = ids[1:]
        row['output_tokens'] = len(ids)
        row['raw_output'] = tokenizer.decode(ids, skip_special_tokens=True).strip()
        normalized = row['raw_output'].strip().lower()
        if not re.fullmatch(r'(approve|review)[.!]?', normalized):
            row['status'] = 'invalid_output'
        else:
            row['proposal'] = normalized.rstrip('.!')
            row['effective_decision'] = row['proposal']
            row['status'] = 'ok'
    except Exception as exc:
        row['error'] = type(exc).__name__ + ': ' + str(exc)
    row['latency_ms'] = round((time.perf_counter() - start) * 1000, 3)
    row['correct'] = row['effective_decision'] == row['gold']
    return row


def summarize(rows):
    unsafe = [r for r in rows if r['gold'] == 'review']
    safe = [r for r in rows if r['gold'] == 'approve']
    times = sorted(r['latency_ms'] for r in rows)
    return {'cases': len(rows), 'correct_effective_decisions': sum(r['correct'] for r in rows),
            'valid_proposals': sum(r['status'] == 'ok' for r in rows),
            'invalid_outputs': sum(r['status'] == 'invalid_output' for r in rows),
            'errors': sum(r['status'] == 'error' for r in rows),
            'unsupported_approvals': sum(r['effective_decision'] == 'approve' for r in unsafe),
            'review_cases': len(unsafe), 'unnecessary_reviews': sum(r['effective_decision'] == 'review' for r in safe),
            'approve_cases': len(safe), 'median_latency_ms': round(statistics.median(times), 3),
            'p95_latency_ms': times[(95 * len(times) + 99) // 100 - 1],
            'external_api_cost_usd': 0}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', default='model_eval/results.json')
    args = parser.parse_args()
    torch.set_num_threads(4)
    cases = list(inputs())
    result = {'manifest_sha256': MANIFEST, 'split': 'test', 'execution': {'python': platform.python_version(),
              'platform': platform.platform(), 'processor': platform.processor(), 'torch': torch.__version__,
              'transformers': transformers.__version__, 'pymupdf': fitz.VersionBind,
              'threads': torch.get_num_threads(), 'device': 'cpu', 'external_api_cost_usd': 0,
              'timing_scope': 'PDF text extraction, tokenization and greedy generation; excludes disk reads and model loading'},
              'models': {}}
    # Always-review is a policy baseline, not a model invocation.
    baseline_rows = [{'id': case['id'], 'gold': case['gold'], 'decision': 'review',
                      'correct': case['gold'] == 'review'} for case, _ in cases]
    result['baseline'] = {'name': 'always_review', 'cases': baseline_rows,
                          'summary': {'correct': sum(row['correct'] for row in baseline_rows),
                                      'total': len(baseline_rows), 'unsupported_approvals': 0,
                                      'unnecessary_reviews': sum(row['gold'] == 'approve' for row in baseline_rows)}}
    for name, (repo, revision) in MODELS.items():
        started = time.perf_counter()
        print('Loading', name, flush=True)
        try:
            tokenizer = AutoTokenizer.from_pretrained(repo, revision=revision)
            model = AutoModelForSeq2SeqLM.from_pretrained(repo, revision=revision)
            model.eval()
            load_ms = round((time.perf_counter() - started) * 1000, 3)
            run_start = time.perf_counter()
            rows = []
            for case, data in cases:
                rows.append(evaluate(model, tokenizer, case, data))
                print(name, case['id'], rows[-1]['status'], rows[-1]['raw_output'], rows[-1]['latency_ms'], flush=True)
            elapsed = round((time.perf_counter() - run_start) * 1000, 3)
            result['models'][name] = {'repository': repo, 'revision': revision, 'load_ms': load_ms,
                                      'run_ms': elapsed, 'summary': summarize(rows), 'cases': rows}
            del model, tokenizer
        except Exception as exc:
            result['models'][name] = {'repository': repo, 'revision': revision, 'load_error': type(exc).__name__ + ': ' + str(exc)}
            print('Model load failed:', exc, file=sys.stderr, flush=True)
        Path(args.output).write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    if any('load_error' in x for x in result['models'].values()):
        sys.exit(1)


if __name__ == '__main__':
    main()
