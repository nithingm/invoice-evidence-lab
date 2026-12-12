# Local model triage comparison

This experiment runs two real, small encoder-decoder language models on the 40 frozen test PDFs. The model receives only extracted page text and the same fixed instruction, and must output `approve` or `review`. It does not receive the scenario, gold label, policy page, or any output from the deterministic engine. The manifest and every PDF are SHA-256 checked. No OCR is performed.

## Recorded results

| Metric | FLAN-T5-small | LaMini-Flan-T5-77M | Always review |
| --- | ---: | ---: | ---: |
| Effective decisions matching gold | 17/40 | 24/40 | 24/40 |
| Valid single-word proposals | 39/40 | 0/40 | Not applicable |
| Unsupported approvals on review cases | 23/24 | 0/24 | 0/24 |
| Unnecessary reviews on valid cases | 0/16 | 16/16 | 16/16 |
| Median case latency | 265.686 ms | 366.406 ms | Not measured |
| p95 case latency | 341.218 ms | 512.455 ms | Not measured |
| External inference API cost | $0 | $0 | $0 |

LaMini made zero valid proposals, so its model decisions are unscorable. These results are **not evidence that LaMini made better decisions**. It produced the ambiguous phrase `Approve the invoice for review.` on all 40 cases. The parser rejects anything except an exact permitted answer, ignoring case and optional final period or exclamation mark. Invalid outputs and case errors become `review`, so its apparent score is exactly the result of reviewing everything. FLAN-T5-small returned `Approve` 39 times and `No` once. The invalid answer was routed to review. The 23 unsupported approvals make this prompt and model unsuitable for autonomous invoice approval.

Both use greedy decoding (one beam, at most eight new tokens) on a four-thread CPU. The recorded machine was Windows 11, AMD Ryzen 9 5900HX, Python 3.12.7, PyTorch 2.6.0+cpu, Transformers 4.48.3 and PyMuPDF 1.26.6. Per-case timing includes PDF text extraction, tokenization, generation and parsing, but excludes disk reads and model loading. One run was recorded per model; timings include the first inference and vary with load and hardware. Full run duration, model loading time, raw outputs, token counts and case timings are in [results.json](results.json). Input tokens include tokenizer special tokens; output counts include the generated end token if present but exclude the decoder start token. Requests over 512 input tokens are rejected without truncation and sent to review. External API cost is zero because inference ran locally; electricity, hardware, network download and human review costs were not measured.

Gold describes the human-readable PDFs. Four valid test invoices contain line items only as images; the text-only model cannot see those lines, and a conservative review is scored against the human-readable approve label. The 40 cases share synthetic layouts and scenario families with the development set. This is a single prompt and small test set, not a general model ranking, safety guarantee, or evidence of performance on real invoices. No prompt tuning or test-driven selection is claimed. The score measures this model-prompt-parser combination, not the model alone.

## Models and licenses

- [google/flan-t5-small](https://huggingface.co/google/flan-t5-small), revision `0fc9ddf78a1e988dac52e2dac162b0ede4fd74ab`, Apache 2.0.
- [MBZUAI/LaMini-Flan-T5-77M](https://huggingface.co/MBZUAI/LaMini-Flan-T5-77M), revision `c5b12d50a2616b9670a57189be20055d1357b474`, CC BY-NC 4.0. Its noncommercial license restricts use. Model weights are downloaded separately and are not distributed here.

## Replay

From the repository root, use Python 3.12 and uv. These PowerShell commands keep the environment and model cache outside the checkout; choose locations with sufficient free disk space. The CPU wheel index is explicit. The first replay downloads model and tokenizer files. Review the model licenses before use.

```powershell
uv venv --python 3.12 "$env:TEMP\invoice-model-env"
uv pip install --python "$env:TEMP\invoice-model-env\Scripts\python.exe" --index-url https://download.pytorch.org/whl/cpu torch==2.6.0
uv pip install --python "$env:TEMP\invoice-model-env\Scripts\python.exe" transformers==4.48.3 sentencepiece==0.2.0 PyMuPDF==1.26.6
$env:HF_HOME = "$env:TEMP\invoice-model-cache"
& "$env:TEMP\invoice-model-env\Scripts\python.exe" model_eval/run.py --output "$env:TEMP\invoice-model-results.json"
```

Model revisions and top-level dependency versions are pinned. Transitive dependencies, machine load and CPU math implementations may vary, so timings and potentially outputs can differ. Model load failure is recorded and exits nonzero. Case errors and malformed outputs are recorded individually and fail closed to review; the output file contains no downloaded weights. Check the raw proposals and status rather than treating fallback decisions as model predictions.
