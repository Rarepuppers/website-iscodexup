// Shared status script for Is Codex Up, Is Claude Up and Is Claude Down.
// Reads the official Statuspage API live (CORS is open: Access-Control-Allow-Origin: *).
// Product-specific values (status URL, copy, art, quotes) live in config.js → window.SITE.
//
// KEEP THE THREE COPIES IN SYNC. These files previously drifted apart and the older
// copy shipped a silently-broken component filter for months — see FORK.md.

const STATUS_URL = SITE.statusUrl;

const els = {
  body: document.body,
  verdict: document.getElementById("verdict"),
  subline: document.getElementById("subline"),
  components: document.getElementById("components"),
  updated: document.getElementById("updated"),
  smash: document.getElementById("smash"),
  quote: document.getElementById("quote"),
  mascot: document.getElementById("mascot-img"),
  smashImg: document.getElementById("smash-img"),
};

const ROBOTS = SITE.robots;
// Button: default (resting) until status is known, then green (up) / red (down).
const DEFAULT_BUTTON = SITE.buttons.default;
const BUTTONS = {
  up: SITE.buttons.up,
  degraded: DEFAULT_BUTTON, // intermittent: keep the neutral button
  down: SITE.buttons.down,
};
// Warm the cache for the other states so swaps are instant
[...Object.values(ROBOTS), ...Object.values(BUTTONS), DEFAULT_BUTTON].forEach((src) => {
  const i = new Image();
  i.src = src;
});

// ---------- THE VERDICT ----------
// Two signals feed the verdict, and we surface the WORST of them:
//   1. Page-level indicator: "none" | "minor" | "major" | "critical"
//   2. Per-component status:  "operational" | "degraded_performance" |
//      "partial_outage" | "major_outage" | "under_maintenance"
// Vendors sometimes flag a single component (e.g. degraded/partial) while the
// page-level indicator still reads "none" during an intermittent blip — reading
// only the indicator would miss it, so we also scan the components themselves.
const STATE_RANK = { up: 0, degraded: 1, down: 2 };

function stateFromComponentStatus(status) {
  const s = String(status || "operational").toLowerCase();
  if (s === "major_outage" || s === "partial_outage") return "down";
  if (s === "degraded_performance" || s === "under_maintenance") return "degraded";
  return "up";
}

function stateFromPageIndicator(indicator) {
  if (indicator === "none") return "up";
  if (indicator === "minor" || indicator === "maintenance") return "degraded";
  return "down"; // major | critical
}

function worstState(a, b) {
  return STATE_RANK[a] >= STATE_RANK[b] ? a : b;
}

// Never escalate past `cap` (used so a vendor-wide incident that misses our
// scoped components reads KINDA rather than a flat NO).
function capState(state, cap) {
  return STATE_RANK[state] > STATE_RANK[cap] ? cap : state;
}

function worstOf(comps) {
  return comps.reduce((worst, c) => worstState(worst, stateFromComponentStatus(c.status)), "up");
}

// Some feeds list the same component name under two different groups (OpenAI ships
// two separate "Login" rows). Collapse by name, keeping the worst status of each.
function dedupeByName(comps) {
  const seen = new Map();
  comps.forEach((c) => {
    const key = (c.name || "").toLowerCase();
    const prev = seen.get(key);
    if (!prev || STATE_RANK[stateFromComponentStatus(c.status)] > STATE_RANK[stateFromComponentStatus(prev.status)]) {
      seen.set(key, c);
    }
  });
  return [...seen.values()];
}

// Use the configured product scope. If it disappears, a vendor-wide result
// cannot tell us whether the product is healthy.
function scopeComponents(data) {
  const all = dedupeByName(data.components.filter((c) => !c.group));
  const cfg = SITE.components || {};
  const want = (Array.isArray(cfg.include) ? cfg.include : []).map((s) => s.toLowerCase());
  if (!want.length) return { list: all, scoped: false };

  const matched = all.filter((c) => want.includes(c.name.toLowerCase()));
  if (!matched.length) throw new Error("No configured components in the official feed");

  // Warn about individual names that no longer exist, even when some still match.
  const have = new Set(all.map((c) => (c.name || "").toLowerCase()));
  const missing = want.filter((n) => !have.has(n));
  if (missing.length) {
    console.warn("[status] SITE.components.include names not present in the feed:", missing);
  }
  return { list: matched, scoped: true };
}

function render(data) {
  const { list: comps, scoped } = scopeComponents(data);

  const componentState = worstOf(comps);
  let indicatorState = stateFromPageIndicator(data.status.indicator);

  // When we're scoped to a subset, a vendor-wide incident that doesn't touch any of
  // OUR components shouldn't slam the verdict to NO — but it shouldn't be hidden
  // either. Cap it at "degraded" so the page says KINDA and explains why.
  const broadOnly = scoped && indicatorState === "down" && componentState === "up";
  if (scoped) indicatorState = capState(indicatorState, "degraded");

  const state = worstState(componentState, indicatorState);

  // Components not fully operational — used to name names in the subline.
  const affected = comps
    .filter((c) => stateFromComponentStatus(c.status) !== "up")
    .map((c) => c.name);

  let verdict, subline;
  if (state === "up") {
    verdict = SITE.copy.up.verdict;
    subline = pickSubline(SITE.copy.up);
  } else if (state === "degraded") {
    verdict = SITE.copy.degraded.verdict;
    subline = broadOnly
      ? `${SITE.product} components look fine, but ${SITE.vendor || "the vendor"} is reporting a wider incident.`
      : affected.length
      ? `Some services are degraded: ${affected.join(", ")}.`
      : data.status.description || pickSubline(SITE.copy.degraded);
  } else {
    verdict = SITE.copy.down.verdict;
    subline = affected.length
      ? `Services reporting problems: ${affected.join(", ")}.`
      : data.status.description || pickSubline(SITE.copy.down);
  }

  showVerdict(state, verdict, subline);
  renderComponents(comps);
}

function showVerdict(state, verdict, subline) {
  els.body.dataset.state = state;
  els.verdict.textContent = verdict;
  els.subline.textContent = subline;
  const mascot = ROBOTS[state] || ROBOTS.degraded;
  const button = BUTTONS[state] || DEFAULT_BUTTON;
  if (els.mascot && els.mascot.getAttribute("src") !== mascot) els.mascot.src = mascot;
  if (els.smashImg && els.smashImg.getAttribute("src") !== button) els.smashImg.src = button;
}

function renderComponents(comps) {
  els.components.replaceChildren();
  const cfg = SITE.components || {};
  const list = cfg.limit > 0 ? comps.slice(0, cfg.limit) : comps;
  list.forEach((c) => {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = c.name;
    const pill = document.createElement("span");
    pill.className = "pill " + c.status;
    pill.textContent = (c.status || "unknown").replace(/_/g, " ");
    li.append(name, pill);
    els.components.appendChild(li);
  });

}

// Pick a random subline from a copy state's `sublines` array, falling back to its
// single `subline` string. Used for up/degraded/down so every verdict gets variety.
function pickSubline(copyState) {
  const arr = copyState && copyState.sublines;
  return arr && arr.length
    ? arr[Math.floor(Math.random() * arr.length)]
    : (copyState && copyState.subline) || "";
}

const PAGE_INDICATORS = new Set(["none", "minor", "major", "critical", "maintenance"]);
const COMPONENT_STATUSES = new Set([
  "operational", "degraded_performance", "partial_outage", "major_outage", "under_maintenance",
]);
let checking = false;

async function checkStatus() {
  if (checking) return;
  checking = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(STATUS_URL, { cache: "no-store", signal: controller.signal });
    if (!res.ok) throw new Error("Status feed HTTP " + res.status);
    const data = await res.json();
    if (!PAGE_INDICATORS.has(data?.status?.indicator) || !Array.isArray(data.components) ||
        !data.components.some(c => c && !c.group) ||
        data.components.some(c => !c || typeof c.name !== "string" ||
          (!c.group && !COMPONENT_STATUSES.has(c.status)))) {
      throw new Error("Unexpected official status data");
    }
    render(data);
    els.updated.textContent = new Date().toLocaleTimeString();
  } catch {
    showVerdict("unavailable", "Status unavailable", SITE.copy.unreachable);
    renderComponents([]);
  } finally {
    clearTimeout(timeout);
    checking = false;
  }
}

// ---------- SMASH BUTTON + QUOTES ----------
const quotes = SITE.quotes;

let lastQuote = -1;
function smash() {
  // never repeat the same quote twice in a row
  let i;
  do { i = Math.floor(Math.random() * quotes.length); } while (i === lastQuote);
  lastQuote = i;

  els.quote.classList.remove("show");
  // force reflow so the fade re-triggers
  void els.quote.offsetWidth;
  els.quote.textContent = quotes[i];
  els.quote.classList.add("show");

  els.smash.classList.remove("pop");
  void els.smash.offsetWidth;
  els.smash.classList.add("pop");

  checkStatus();   // every smash re-checks for real
}

els.smash.addEventListener("click", smash);

// ---------- SHARE ----------
// The growth loop for this site is someone pasting the link into Slack/X during an
// outage. Make that one tap. Uses the native share sheet on mobile, clipboard on desktop.
(() => {
  const btn = document.getElementById("share");
  if (!btn) return;
  const label = btn.querySelector(".share-label");
  const original = label ? label.textContent : "";

  function shareText() {
    const state = els.body.dataset.state;
    const name = SITE.product;
    if (state === "down") return `${name} is down right now — live status:`;
    if (state === "degraded") return `${name} is having a moment — live status:`;
    return `${name} status, at a glance:`;
  }

  function flash(msg) {
    if (!label) return;
    label.textContent = msg;
    setTimeout(() => { label.textContent = original; }, 1800);
  }

  btn.addEventListener("click", async () => {
    const url = location.origin + "/";
    const text = shareText();
    if (navigator.share) {
      try {
        await navigator.share({ title: document.title, text, url });
        return;
      } catch (e) {
        if (e && e.name === "AbortError") return; // user dismissed the sheet
      }
    }
    // navigator.clipboard needs a secure context AND transient user activation, and
    // still refuses in some embedded/permission-restricted views. Fall back to the
    // old execCommand trick so the button is never a dead end.
    const payload = `${text} ${url}`;
    try {
      await navigator.clipboard.writeText(payload);
      flash("Link copied");
      return;
    } catch (e) {
      /* fall through */
    }
    flash(legacyCopy(payload) ? "Link copied" : "Press Ctrl+C to copy");
  });

  function legacyCopy(value) {
    try {
      const ta = document.createElement("textarea");
      ta.value = value;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none;";
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, value.length);
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }
})();

// ---------- INIT ----------
checkStatus();
// auto-refresh every 30s while the tab is open
setInterval(() => {
  if (!document.hidden) checkStatus();
}, 30000);
