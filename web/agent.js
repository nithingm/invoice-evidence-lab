const GOAL = "Determine whether the packet supports approval. Review when any required evidence is missing, ambiguous, or inconsistent.";

const INVOICE_FIELDS = ["Supplier", "Invoice ID", "Issued", "Currency", "Services", "Materials", "Total"];
const FIELDS_BY_TITLE = {
  Invoice: INVOICE_FIELDS,
  "Purchase policy": ["Supplier", "Effective", "Limit", "Currency"],
  "Payment ledger": ["Supplier", "Paid ID"],
};
const OCR_THRESHOLD = 90;
const PLANNER_TIMEOUT_MS = 5000;
const TOOL_ORDER = [
  "recover_fields", "find_policy", "find_payments", "inspect_all_pages",
  "verify_policy", "verify_amount", "verify_payment", "verify_evidence",
];

function snapshot(pages) {
  return (Array.isArray(pages) ? pages : []).map((page) => ({
    page: page?.page,
    title: Object.keys(FIELDS_BY_TITLE).find((title) =>
      title.toLowerCase() === String(page?.title ?? "").trim().toLowerCase()),
    width: page?.width,
    height: page?.height,
    fields: Object.fromEntries(Object.entries(page?.fields ?? {})),
    boxes: Object.fromEntries(Object.entries(page?.boxes ?? {}).map(([field, box]) =>
      [field, Array.isArray(box) ? [...box] : null])),
    ocr: Array.isArray(page?.ocr) ? page.ocr.filter(Boolean).map(({ field, value, confidence, box }) =>
      ({ field, value, confidence, box: Array.isArray(box) ? [...box] : null })) : [],
    hasIssues: Boolean(page?.issues?.length),
  }));
}

function locatedBox(page, box) {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return false;
  const [left, top, right, bottom] = box;
  return left >= 0 && top >= 0 && right > left && bottom > top
    && (!Number.isFinite(page.width) || right <= page.width)
    && (!Number.isFinite(page.height) || bottom <= page.height);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function readField(page, field, useOcr = true) {
  if (!page) return null;
  const shown = text(Object.hasOwn(page.fields, field) ? page.fields[field] : null);
  const candidates = page.ocr.filter((item) => item.field === field);
  if (!candidates.length) {
    const box = page.boxes[field];
    return shown && locatedBox(page, box)
      ? { page: page.page, field, value: shown, source: "text", box }
      : null;
  }
  if (!useOcr) return null;
  const values = new Set(candidates.map((item) => text(item.value)));
  const [value] = values;
  if (values.size !== 1 || !value || (shown && shown !== value)) return null;
  const trusted = candidates.filter((item) => {
    const box = item.box ?? page.boxes[field];
    return locatedBox(page, box) && Number.isFinite(item.confidence)
      && item.confidence >= OCR_THRESHOLD && item.confidence <= 100;
  }).sort((left, right) => right.confidence - left.confidence);
  const [best] = trusted;
  return best ? {
    page: page.page, field, value, source: "ocr", confidence: best.confidence,
    box: best.box ?? page.boxes[field],
  } : null;
}

export function supplier(value) {
  const key = text(value).normalize("NFC").replace(/\s+/g, " ");
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .&'’(),/_-]{0,99}$/u.test(key)) return null;
  return key.toLowerCase();
}

export function invoiceId(value) {
  const key = text(value);
  return /^[a-z0-9][a-z0-9._/-]{0,79}$/i.test(key) && /\d/.test(key) ? key.toUpperCase() : null;
}

function isoDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text(value));
  if (!match) return null;
  const [, yyyy, mm, dd] = match;
  const year = Number(yyyy);
  const month = Number(mm);
  const day = Number(dd);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && day > 0 && day <= days[month - 1] ? value : null;
}

function cents(value, explicitUsd) {
  const match = /^(\$|USD\s+)?(\d{1,18}|\d{1,3}(?:,\d{3}){1,5})\.(\d{2})$/i.exec(text(value));
  if (!match || (!explicitUsd && !match[1])) return null;
  return BigInt(match[2].replace(/,/g, "")) * 100n + BigInt(match[3]);
}

function dollars(amount) {
  return "$" + (amount / 100n).toLocaleString("en-US") + "." + String(amount % 100n).padStart(2, "0");
}

function isUsd(evidence) {
  return evidence?.value.toUpperCase() === "USD";
}

function payIds(evidence) {
  if (!evidence) return null;
  if (/^(?:none|no payments recorded)$/i.test(evidence.value)) return [];
  const ids = evidence.value.split(/[,;\n]/).map(invoiceId);
  return ids.every(Boolean) ? ids : null;
}

function check(title, passed, note, ...evidence) {
  const citations = evidence.filter(Boolean);
  const anchor = citations[0];
  return {
    title, passed, note, page: anchor?.page ?? null, field: anchor?.field ?? null,
    evidence: citations,
  };
}

function inspectPacket(pages) {
  const invoicePages = pages.filter((page) => page.title === "Invoice");
  const policyPages = pages.filter((page) => page.title === "Purchase policy");
  const ledgerPages = pages.filter((page) => page.title === "Payment ledger");
  const count = new Set(pages.map((page) => page.page)).size;
  const pageNumbersValid = count === pages.length && pages.every(({ page }) =>
    Number.isInteger(page) && page >= 1 && page <= count);
  const unsupported = pages.find((page) => {
    const known = FIELDS_BY_TITLE[page.title];
    return !known || page.hasIssues
      || [...Object.keys(page.fields), ...page.ocr.map(({ field }) => field)]
        .some((field) => !known.includes(field));
  });
  const invoice = invoicePages.length === 1 ? invoicePages[0] : null;
  const missingInvoiceFields = INVOICE_FIELDS.filter((field) => !readField(invoice, field, false));
  const imageFieldCount = pages.reduce((total, page) =>
    total + new Set(page.ocr.map(({ field }) => field)).size, 0);
  const requiresRecovery = imageFieldCount > 0 || Boolean(invoice && missingInvoiceFields.length);
  return {
    pages, invoice, policyPages, ledgerPages, pageNumbersValid, unsupported, requiresRecovery, recovered: new Map(),
    observations: {
      pageCount: pages.length, invoiceCount: invoicePages.length,
      policyPageCount: policyPages.length, ledgerPageCount: ledgerPages.length,
      imageFieldCount, hasOCR: imageFieldCount > 0, missingInvoiceFields,
    },
  };
}

function verifiedField(state, page, field) {
  return page?.ocr.some((item) => item.field === field)
    ? state.recovered.get(page)?.get(field) ?? null
    : readField(page, field, false);
}

function documentAuthority(state, role, useOcr) {
  const read = useOcr
    ? (page, field) => verifiedField(state, page, field)
    : (page, field) => readField(page, field, false);
  const supplierEvidence = read(state.invoice, "Supplier");
  const supplierKey = supplier(supplierEvidence?.value);
  const candidates = [];
  const gaps = [];
  const policy = role === "policy";
  for (const page of policy ? state.policyPages : state.ledgerPages) {
    const account = read(page, "Supplier");
    const accountKey = supplier(account?.value);
    if (!accountKey) gaps.push(page);
    if (!supplierKey || accountKey !== supplierKey) continue;
    const datum = read(page, policy ? "Effective" : "Paid ID");
    const parsed = policy ? isoDate(datum?.value) : payIds(datum);
    const candidate = { page, account, datum, parsed };
    candidates.push(candidate);
    if (parsed === null) gaps.push(page);
  }
  const issued = isoDate(read(state.invoice, "Issued")?.value);
  const effective = policy && issued
    ? candidates.map(({ parsed }) => parsed).filter((date) => date && date <= issued).sort().reverse()
    : [];
  const ambiguous = policy ? !effective.length || effective[0] === effective[1] : candidates.length !== 1;
  const needsMore = !supplierKey || ambiguous || gaps.length > 0;
  return { candidates, gaps, needsMore };
}

function selectedPolicy(state) {
  const { candidates, gaps } = state.policySearch;
  const supplierEvidence = verifiedField(state, state.invoice, "Supplier");
  const issued = verifiedField(state, state.invoice, "Issued");
  const date = isoDate(issued?.value);
  const eligible = candidates.filter(({ parsed }) => parsed && date && parsed <= date)
    .sort((left, right) => right.parsed.localeCompare(left.parsed));
  const [latest, other] = eligible;
  if (!date || !latest || latest.parsed === other?.parsed || gaps.length) {
    let reason = "No supplier policy in effect on the invoice date could be verified.";
    if (!date) reason = "The invoice issue date is missing or invalid.";
    else if (gaps.length) reason = "A policy page has an unverified supplier or effective date.";
    else if (latest && latest.parsed === other?.parsed) reason = "Multiple policies share the latest effective date.";
    return {
      checks: [check("Applicable policy", false, reason, latest?.datum, other?.datum, supplierEvidence, issued)],
      policyPage: null,
    };
  }

  const limit = verifiedField(state, latest.page, "Limit");
  const currency = verifiedField(state, state.invoice, "Currency");
  const policyCurrency = verifiedField(state, latest.page, "Currency");
  const policyCurrencyGiven = Object.hasOwn(latest.page.fields, "Currency")
    || latest.page.ocr.some(({ field }) => field === "Currency");
  const total = verifiedField(state, state.invoice, "Total");
  const maximum = cents(limit?.value, isUsd(policyCurrency));
  const requested = cents(total?.value, isUsd(currency));
  const amountsSupported = isUsd(currency) && (!policyCurrencyGiven || isUsd(policyCurrency))
    && maximum !== null && requested !== null && requested > 0n;
  const withinLimit = amountsSupported && requested <= maximum;
  return {
    checks: [
      check("Applicable policy", true, "Supplier matches. Effective " + latest.parsed + ".",
        latest.datum, latest.account, supplierEvidence, issued),
      check("Spending limit", withinLimit, amountsSupported
        ? "Invoice " + dollars(requested) + " against a " + dollars(maximum) + " limit."
        : "The policy limit and positive invoice total must be verifiable in USD.",
      limit, total, currency, policyCurrency),
    ],
    policyPage: latest.page.page,
  };
}

function compareAmounts(state) {
  const entries = ["Total", "Services", "Materials", "Currency"]
    .map((field) => verifiedField(state, state.invoice, field));
  const [total, services, materials, currency] = entries;
  const usd = isUsd(currency);
  const amounts = [total, services, materials].map((evidence) => cents(evidence?.value, usd));
  if (!usd || amounts.some((amount) => amount === null) || amounts[0] <= 0n) {
    const missing = ["Total", "Services", "Materials"].filter((_, index) => amounts[index] === null);
    const note = usd && missing.length
      ? "Unable to verify USD amounts for " + missing.join(" and ") + "."
      : "A supported USD currency and a positive total are required.";
    return check("Invoice arithmetic", false, note, ...entries);
  }
  const [stated, servicesAmount, materialsAmount] = amounts;
  const sum = servicesAmount + materialsAmount;
  return check("Invoice arithmetic", sum === stated,
    "Line items sum to " + dollars(sum) + ". Stated total " + dollars(stated) + ".", ...entries);
}

function paymentHistory(state) {
  const { candidates, gaps } = state.ledgerSearch;
  const invoice = verifiedField(state, state.invoice, "Invoice ID");
  const account = verifiedField(state, state.invoice, "Supplier");
  const id = invoiceId(invoice?.value);
  const duplicate = id && candidates.find(({ parsed }) => parsed?.includes(id));
  if (duplicate) {
    return check("Payment history", false, id + " is already listed as paid.",
      duplicate.datum, duplicate.account, invoice, account);
  }
  const [book] = candidates;
  if (!id || !book?.parsed || candidates.length !== 1 || gaps.length) {
    const note = !id ? "The invoice ID could not be verified."
      : "No unique, readable payment ledger could be verified for this supplier.";
    return check("Payment history", false, note, book?.datum, book?.account, invoice, account);
  }
  return check("Payment history", true, "The invoice ID does not appear in the supplier’s payment ledger.",
    book.datum, book.account, invoice, account);
}

function identity(state) {
  const account = verifiedField(state, state.invoice, "Supplier");
  const number = verifiedField(state, state.invoice, "Invoice ID");
  const issued = verifiedField(state, state.invoice, "Issued");
  const currency = verifiedField(state, state.invoice, "Currency");
  let reason = "";
  if (!state.pageNumbersValid) reason = "Packet page numbering is incomplete or ambiguous.";
  else if (!state.invoice) reason = "The packet must contain exactly one recognized invoice.";
  else if (state.unsupported) reason = "Page " + state.unsupported.page + " contains unsupported or ambiguous evidence.";
  else if (!supplier(account?.value) || !invoiceId(number?.value) || !isoDate(issued?.value) || !isUsd(currency)) {
    reason = "The invoice supplier, ID, ISO issue date, and USD currency must all be verified.";
  }
  return check("Invoice identity", !reason, reason || "Supplier, invoice ID, issue date, and currency verified.",
    number, account, issued, currency);
}

function validateEvidence(state) {
  const checks = [identity(state), ...state.policy.checks, state.arithmetic, state.payment];
  const pages = new Map(state.pages.map((page) => [page.page, page]));
  const eachCited = checks.every(({ passed, page, field, evidence }) => {
    if (passed && !evidence.length) return false;
    if (evidence.length && (page !== evidence[0].page || field !== evidence[0].field)) return false;
    return evidence.every((citation) => {
      const original = readField(pages.get(citation.page), citation.field);
      return original && original.value === citation.value && original.source === citation.source
        && original.confidence === citation.confidence
        && original.box.every((coordinate, index) => citation.box[index] === coordinate);
    });
  });
  if (!eachCited) {
    checks.push(check("Evidence integrity", false, "One or more citations could not be verified on the referenced page."));
  }
  return { decision: checks.every(({ passed }) => passed) ? "approve" : "review", checks, eachCited };
}

function actions(state, completed) {
  const { policySearch, ledgerSearch } = state;
  const authoritiesChecked = policySearch && ledgerSearch;
  const recovered = !state.requiresRecovery || completed.has("recover_fields");
  const rescanned = completed.has("inspect_all_pages");
  const ready = {
    recover_fields: state.requiresRecovery,
    find_policy: true,
    find_payments: true,
    inspect_all_pages: recovered && authoritiesChecked && (policySearch.needsMore || ledgerSearch.needsMore),
    verify_policy: recovered && policySearch && (!policySearch.needsMore || rescanned),
    verify_amount: recovered,
    verify_payment: recovered && ledgerSearch && (!ledgerSearch.needsMore || rescanned),
    verify_evidence: state.policy && state.arithmetic && state.payment,
  };
  return TOOL_ORDER.filter((tool) => ready[tool] && !completed.has(tool));
}

function describeSearch(role, result) {
  const label = role === "policy" ? "policy" : "ledger";
  return result.candidates.length + " matching " + label + " candidate(s)."
    + (result.needsMore ? " A full packet scan is needed." : "");
}

function perform(tool, state) {
  switch (tool) {
    case "recover_fields": {
      for (const page of state.pages) {
        const fields = [...new Set(page.ocr.map(({ field }) => field))];
        const accepted = fields.map((field) => [field, readField(page, field)])
          .filter(([, evidence]) => evidence?.source === "ocr");
        if (accepted.length) state.recovered.set(page, new Map(accepted));
      }
      const recoveredCount = [...state.recovered.values()].reduce((total, fields) => total + fields.size, 0);
      const remaining = INVOICE_FIELDS.filter((field) => !verifiedField(state, state.invoice, field));
      state.observations.recoveredFieldCount = recoveredCount;
      state.observations.unverifiedInvoiceFields = remaining;
      return {
        summary: recoveredCount + " localized OCR field(s) verified."
          + (remaining.length ? " Unverified invoice fields: " + remaining.join(", ") + "." : ""),
        status: remaining.length ? "incomplete" : "ok",
      };
    }
    case "find_policy":
    case "find_payments": {
      const role = tool === "find_policy" ? "policy" : "ledger";
      const result = documentAuthority(state, role, false);
      state[role + "Search"] = result;
      state.observations[role + "CandidateCount"] = result.candidates.length;
      return { summary: describeSearch(role, result), status: result.needsMore ? "incomplete" : "ok" };
    }
    case "inspect_all_pages": {
      state.policySearch = documentAuthority(state, "policy", true);
      state.ledgerSearch = documentAuthority(state, "ledger", true);
      state.observations.policyCandidateCount = state.policySearch.candidates.length;
      state.observations.ledgerCandidateCount = state.ledgerSearch.candidates.length;
      const unresolved = state.policySearch.needsMore || state.ledgerSearch.needsMore;
      return {
        summary: "Rechecked all " + state.pages.length + " page(s) for policy and ledger evidence."
          + (unresolved ? " Some required evidence is still unverified." : ""),
        status: unresolved ? "incomplete" : "ok",
      };
    }
    case "verify_policy": {
      state.policy = selectedPolicy(state);
      const passed = state.policy.checks.every(({ passed }) => passed);
      return { summary: state.policy.checks.map(({ note }) => note).join(" "), status: passed ? "ok" : "review" };
    }
    case "verify_amount":
      state.arithmetic = compareAmounts(state);
      return { summary: state.arithmetic.note, status: state.arithmetic.passed ? "ok" : "review" };
    case "verify_payment":
      state.payment = paymentHistory(state);
      return { summary: state.payment.note, status: state.payment.passed ? "ok" : "review" };
    case "verify_evidence":
      state.result = validateEvidence(state);
      return {
        summary: state.result.decision === "approve"
          ? "All required checks passed with verifiable citations."
          : "At least one required check needs human review.",
        status: state.result.decision === "approve" ? "ok" : "review",
        decision: state.result.decision,
      };
    default:
      throw new Error("Unknown agent tool.");
  }
}

async function plannedAction(planner, input, signal, timeoutMs) {
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("Planner timed out.")), timeoutMs);
  const cancellation = new Promise((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
  });
  try {
    signal?.throwIfAborted();
    return await Promise.race([
      Promise.resolve().then(() => planner({ ...input, signal: controller.signal })),
      cancellation,
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export async function runAgent(pages, { onStep, signal, planner, plannerTimeoutMs = PLANNER_TIMEOUT_MS } = {}) {
  signal?.throwIfAborted();
  const trace = [];
  const started = performance.now();
  const completed = new Set();
  const publish = async (event) => {
    trace.push(event);
    await onStep?.(structuredClone(event));
    signal?.throwIfAborted();
  };
  const state = inspectPacket(snapshot(pages));
  await publish({
    tool: "observe_packet", ms: performance.now() - started, plan: "local", status: "ok",
    summary: "Read " + state.pages.length + " page(s). Found " + state.observations.invoiceCount
      + " invoice(s), " + state.policyPages.length + " policy page(s), and " + state.ledgerPages.length + " ledger page(s).",
    observations: structuredClone(state.observations),
  });

  let plannerActive = typeof planner === "function";
  while (!state.result) {
    signal?.throwIfAborted();
    const available = actions(state, completed);
    if (!available.length) throw new Error("Agent could not reach evidence verification.");
    let [tool] = available;
    let plan = "local";
    if (plannerActive && available.length > 1) {
      const planningStarted = performance.now();
      try {
        const selected = await plannedAction(planner, {
          goal: GOAL,
          available: [...available],
          observations: structuredClone(state.observations),
          history: trace.map(({ tool: called, ms, status }) => ({ tool: called, ms, status })),
        }, signal, Number.isFinite(plannerTimeoutMs) && plannerTimeoutMs > 0 ? plannerTimeoutMs : PLANNER_TIMEOUT_MS);
        if (!available.includes(selected)) throw new Error("Planner selected an unavailable tool.");
        tool = selected;
        plan = "model";
      } catch {
        signal?.throwIfAborted();
        plannerActive = false;
      }
      await publish({
        tool: plannerActive ? "planner" : "planner_fallback", selected: tool, ms: performance.now() - planningStarted,
        status: plannerActive ? "ok" : "incomplete", plan, summary: plannerActive
          ? "Planner selected " + tool.replaceAll("_", " ") + "."
          : "The planner could not provide a permitted action. Local planning continued.",
      });
    }

    const toolStarted = performance.now();
    const outcome = perform(tool, state);
    completed.add(tool);
    await publish({ tool, ms: performance.now() - toolStarted, plan, ...outcome });
  }

  return {
    decision: state.result.decision, policy_page: state.policy.policyPage, checks: state.result.checks,
    trace, ms: performance.now() - started, observations: state.observations,
  };
}
