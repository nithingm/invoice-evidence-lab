# Invoice Evidence Lab

[Check a batch](https://nithingm.github.io/invoice-evidence-lab/#batch) to catch a second copy of an unpaid bill. Both copies pass the individual checks. The batch holds both, links their source evidence and exports a JSON report. Matching uses normalized supplier and invoice ID within the open batch. Unreadable files block clearance until the batch is complete.

**[Run the live demo](https://nithingm.github.io/invoice-evidence-lab/)** · [Try OCR](https://nithingm.github.io/invoice-evidence-lab/#Q026) · [Inspect a wrong total](https://nithingm.github.io/invoice-evidence-lab/#Q023) · [Compare language models](model_eval/README.md)

A $778.48 invoice is below its $804.77 spending limit. Should it clear? In [Q021](https://nithingm.github.io/invoice-evidence-lab/#Q021), the agent finds the same invoice ID on page 2 of the payment ledger. Select **Payment history** to compare the two fields, open **Run trace** to inspect the tools, then record a **Human review** decision.

![The agent flags a previously paid invoice and highlights the ledger entry](walkthrough.png)

The live app parses the source PDF in your browser. Try any of 40 examples or open a synthetic PDF from your computer. No server-side inference, sign-in, external model API, or payment connection is needed.

## Results on 40 synthetic test packets

| Method | Correct decisions | Unsupported approvals out of 24 | Extra reviews out of 16 | p95 per packet |
| --- | ---: | ---: | ---: | ---: |
| [Browser agent with OCR](browser-results.json) | 40/40 | 0 | 0 | 3,023.8 ms |
| [FAISS with deterministic checks](results.json) | 36/40 | 0 | 4 | 5.844 ms |
| FAISS nearest policy | 13/40 | 23 | 4 | 6.505 ms |
| [FLAN-T5-small with review fallback](model_eval/results.json) | 17/40 | 23 | 0 | 341.218 ms |
| LaMini-Flan-T5-77M with review fallback | 24/40 | 0 | 16 | 512.455 ms |
| Always request review | 24/40 | 0 | 16 | n/a |

**What changed.** The earlier Python workflow escalated four valid invoices with image-only line items. The browser agent recovered all eight missing amounts with English OCR, checked the source coordinates and recomputed each total. The original [recorded comparison](https://nithingm.github.io/invoice-evidence-lab/docs/) is still available.

**What the numbers mean.** These are controlled regression cases. The 20 development and 40 held-out examples share ten scenario families and a layout. The scan failure was known before adding OCR. The results do not establish accuracy on unfamiliar vendors or real financial records. Supplier identity, ledger completeness and source authenticity are assumed for this simulation.

The language models were evaluated separately on extracted text. FLAN-T5-small produced one invalid answer. LaMini gave **zero valid proposals**. Its 24 correct outcomes are entirely due to the fallback, so the model itself is unscorable. Neither language model authorizes decisions. See the [method, licenses, token counts and limitations](model_eval/README.md).

External inference API spend was $0 per case. Latencies are individual runs on different execution paths. The browser includes PDF rendering and OCR, excludes sample download, and uses a warmed browser. Python timings exclude disk access. Language model timings include text extraction and inference and exclude model loading. Hardware, human labor and electricity costs were not measured. Inspect [browser traces](browser-results.json), [Python traces](results.json) and [raw language model proposals](model_eval/results.json) for individual results.

## How it works

1. **Read the packet.** [PDF.js and Tesseract](web/extract.js) run on-device. The extractor retains page images, field values, bounding boxes, conflicts and recognition confidence. The app serves the parser, English language data and WebAssembly from its own origin.
2. **Plan the next check.** The [tool agent](web/agent.js) observes available evidence, offers eligible actions and evaluates the result after every tool call. A local [inverse-distance classifier](web/router.js) trained on structural features of the [20 development cases](train_router.py) chooses the next eligible tool. It prioritizes searches and checks without deciding the verdict. An invalid or stalled planner falls back to deterministic ordering.
3. **Retrieve and verify.** The agent searches for supplier-specific policies and payment records. It revisits incomplete results after evidence recovery, selects the latest unique policy in effect on the invoice date, checks USD amounts in integer cents, and looks for duplicate IDs. OCR fields require confidence of at least 90, unambiguous values and valid page coordinates. The agent verifies citations before returning a recommendation. Missing, conflicting or unsupported evidence leads to review.
4. **Review the result.** Select any cited field to highlight its position. Human decisions require a reason and are appended to the history separately from the recommendation. Export the review log to retain it. No money moves and no messages are sent.
5. **Trace a run.** [Trace instrumentation](web/trace.js) captures durations, tool order, retries, outcomes and parent-child relationships. Export [OTLP JSON](https://opentelemetry.io/docs/specs/otlp/) from **Run trace**. The trace excludes filenames, text, document hashes and reviewer notes. No telemetry is sent to a hosted collector.

### Input and privacy boundaries

Use synthetic or redacted files only. The supported layout is a single invoice with supplier, invoice ID, issue date, USD currency, services, materials and total, plus purchase policies with supplier, effective date and limit, and one payment ledger per supplier. See [a packet](packets/Q021.pdf) and [the generator](fixtures.py). Dates are YYYY-MM-DD. Use decimal amounts with two fractional digits. Limits are 12 MiB, 20 pages and 2,400 PDF points per dimension. Damaged or unsupported packets may fail before a recommendation is possible.

Uploaded files stay in browser memory. Review records for them last only in the current tab. Sample reviews use browser storage when available. Use fictional notes. Reopening the same document matches its SHA-256. Review exports include those fingerprints and any notes you enter. **Clear history** removes the app's local decisions. The local log is editable by the device owner. It does not provide an authenticated audit trail. Use an isolated origin and an authenticated review service before considering multi-user or regulated deployments.

## Reproduce locally

Use Python 3.12 and Node 24. The browser assets are checked in, so no npm install is needed. Serve the repository over localhost and open http://127.0.0.1:8080/ in a current Chromium browser.

```sh
python -m http.server 8080 --bind 127.0.0.1
```

Run tests and the live benchmark in a separate shell with a virtual environment active.

```sh
python -m pip install -r requirements.txt playwright==1.64.1
python -m playwright install chromium
python -m unittest -v
npm test
python browser_smoke.py
python browser_benchmark.py --output replay.json
```

Use `--channel chrome` with the two browser commands for an installed Chrome. The browser test runs against the source PDFs and scores the results outside the agent. The [frozen manifest](packets/cases.json) and packet hashes are checked before scoring. The [verification workflow](.github/workflows/verify.yml) checks decisions and policy pages, allowing timings to vary.

- `python train_router.py` regenerates the small tool-ordering model using only the development split.
- `python benchmark.py --dev` runs the Python comparison on the development set. `python benchmark.py` regenerates the earlier FAISS comparison, its timing data, and the standalone replay in `docs/`.
- [Language model replay](model_eval/README.md) uses a separate CPU environment. Model weights are excluded from this repository.
- `node scripts/vendor-ocr.mjs` refetches the pinned browser dependencies and verifies archive digests. Third-party notices are included in [web/vendor](web/vendor/).
