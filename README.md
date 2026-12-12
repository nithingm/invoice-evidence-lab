# Invoice Evidence Lab

**[Explore the 40 cases](https://nithingm.github.io/invoice-evidence-lab/)** · [Decision traces](results.json) · [Frozen inputs](packets/cases.json) · [Python implementation](engine.py)

An invoice can fall below a spending limit and still be wrong. In [case Q021](https://nithingm.github.io/invoice-evidence-lab/#Q021), invoice INV-8061 costs $778.48. The applicable limit is $804.77. The payment ledger shows that the supplier has already been paid. Click **Payment history** to see the exact field that changes the decision.

![Invoice Q021, with the paid invoice ID highlighted on the ledger](walkthrough.png)

## Results

The checked workflow got **36 of 40** synthetic decisions right. It escalated all 24 cases requiring review, along with four valid invoices whose line items appeared only as pixels.

| Held-out measure | Nearest policy | Retrieval with checks |
| --- | ---: | ---: |
| Correct decisions | 13/40 | 36/40 |
| Unsupported approvals among cases requiring review | 23/24 | 0/24 |
| Correct escalations | 1/24 | 24/24 |
| Unnecessary reviews among valid invoices | 4/16 | 4/16 |
| Correct policy selected when one exists | 19/36 | 36/36 |
| p95 per packet, one recorded run | 6.505 ms | 5.844 ms |
| External API cost per packet | $0 | $0 |

The baseline is deliberately simple. It asks whether the top-ranked policy alone is enough. Both paths use the same local PDF parser and index. The checked path can inspect every page in these small packets, so its policy selection rate measures the combined effect of search and structured filtering. The comparison does not isolate the effect of FAISS or establish performance on real invoices.

## How a decision works

1. Extract text and field coordinates from a PDF using PyMuPDF. Index the supporting pages with TF-IDF vectors and FAISS exact cosine search. The query combines the supplier identifier and “purchase policy”.
2. The baseline checks the stated total against the nearest policy. The checked path selects the most recent policy for that supplier in effect on the invoice date.
3. Recompute line totals in decimal USD, verify the spending limit and look for the invoice ID in the supplier's payment ledger. Missing or ambiguous evidence triggers review. The parser expects a controlled template.
4. Save the ranking, selected page, fields, coordinates, checks, decisions and elapsed time. The standalone viewer renders the actual PDFs and highlights cited fields. It replays recorded decisions without accepting uploads or making payments.

Try [an incorrect total](https://nithingm.github.io/invoice-evidence-lab/#Q023), [a reduced spending limit](https://nithingm.github.io/invoice-evidence-lab/#Q029) or [a valid scan that still needs a human](https://nithingm.github.io/invoice-evidence-lab/#Q026).

## Reproduce locally

From a checkout with Python 3.12 and [uv](https://github.com/astral-sh/uv), run

```sh
uv run --python 3.12 --with-requirements requirements.txt python benchmark.py
```

Alternatively, install the pinned packages in a virtual environment and run the tests against the published results before regenerating them.

```sh
python -m pip install -r requirements.txt
python -m unittest -v
python benchmark.py --dev
python benchmark.py
```

Open [docs/index.html](docs/index.html) locally. The page includes its own images, styles and data. Timings will change on each run. They cover in-memory PDF parsing, indexing, retrieval and decision logic. Disk reads, rendering, human review and local compute costs are excluded. Small timing differences are noisy.

## Dataset and limitations

[fixtures.py](fixtures.py) defines ten scenarios, six cases each. The first 20 packets are development examples. The other 40 have distinct suppliers, amounts and invoice IDs but the same scenario families and layout. Each PDF and the label manifest are hash-checked before evaluation. The engine receives only PDF bytes. The test set measures behavior on new examples of these known scenarios.

This is a deterministic retrieval and validation experiment. There is no language model, OCR service or production financial data. Four cases show the cost of leaving OCR out. A useful next test would add unfamiliar layouts and calibrated OCR confidence, then measure whether fewer manual reviews introduce unsupported approvals.
