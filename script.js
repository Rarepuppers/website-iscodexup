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
  mascot: document.getElementById("mascot-img"),
};

const ROBOTS = SITE.robots;
Object.values(ROBOTS).forEach((src) => {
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
    throw new Error("Incomplete component coverage");
  }
  return { list: matched, scoped: true };
}

function render(data) {
  const { list: comps, scoped } = scopeComponents(data);

  const componentState = worstOf(comps);
  let indicatorState = stateFromPageIndicator(data.status.indicator);

  // When we're scoped to a subset, a vendor-wide incident that doesn't touch any of
  // OUR components shouldn't slam the verdict to NO — but it shouldn't be hidden
  // either. Cap it at degraded and explain the wider incident.
  if (scoped) indicatorState = capState(indicatorState, "degraded");

  const named = SITE.product === "Codex" && data.incidents?.find(i => /\bcodex\b/i.test(i.name) && !["resolved","postmortem"].includes(i.status));
  const state = named && componentState === "up" ? "degraded" : worstState(componentState, indicatorState);

  present(state, comps, named, data);
}

function present(state,comps,named,data){
  const affected=comps.filter(c=>c.status!=="operational");
  const down=affected.filter(c=>c.status.endsWith("_outage"));
  const partial=down.length>0&&!down.some(c=>c.status==="major_outage");
  const tag=document.getElementById("tag");
  els.body.dataset.partial=String(partial);
  tag.textContent=state==="up"?"Services operational":state==="down"?(partial?"Partial outage":"Major outage"):
    named?"Reported incident":!affected.length?"Wider provider incident":affected.every(c=>c.status==="under_maintenance")?"Maintenance":"Degraded service";
  let verdict,subline;
  if(state==="up"){
    verdict=els.body.classList.contains("outage")?"No, Claude is up.":`Yes, ${SITE.product} is up.`;
    subline=els.body.dataset.state==="up"?els.subline.textContent:pickSubline(SITE.copy.up);
  } else if(affected.length){
    const impacted=down.length?down:affected;
    verdict=impacted.length===1?shortName(impacted[0].name)+" is affected.":`${impacted.length} services affected.`;
    subline=impacted.length===1&&affected.length===1?"Other monitored services are operational.":affected.map(c=>shortName(c.name)).join(", ")+".";
  } else {
    verdict=named?"Codex incident reported.":"Monitored services are up.";
    subline=named?"Check the incident updates below.":`${SITE.vendor} reports a wider issue.`;
  }
  showVerdict(state,verdict,subline);
  renderComponents(comps);
  reportState(state,data,comps);
}

function showVerdict(state, verdict, subline) {
  els.body.dataset.state = state;
  els.verdict.textContent = verdict;
  els.subline.textContent = subline;
  const mascot = ROBOTS[state] || ROBOTS.degraded;
  if (els.mascot && els.mascot.getAttribute("src") !== mascot) els.mascot.src = mascot;
}

function shortName(name){
  return ({"claude.ai":"Claude.ai","Claude Console (platform.claude.com)":"Console","Claude API (api.anthropic.com)":"Claude API","Codex in ChatGPT Desktop":"Codex Desktop"})[name]||name;
}

function renderComponents(comps){
  const paths=["M4 4h16v13H9l-5 4z","M8 6l-6 6 6 6m8-12 6 6-6 6M14 4l-4 16","M3 4h18v16H3zM7 9l3 3-3 3m6 0h4","M3 3h18v18H3zM3 9h18M9 9v12"];
  const icons={"Claude.ai":0,"Claude Code":1,"Claude API":2,Console:3,"Codex Desktop":3,Responses:0,Login:2};
  const labels={operational:"Operational",partial_outage:"Partial outage",major_outage:"Major outage",degraded_performance:"Degraded",under_maintenance:"Maintenance"};
  const list=comps.length?[...comps]:SITE.components.include.map(name=>({name,status:"unknown"}));
  list.sort((a,b)=>icons[shortName(a.name)]-icons[shortName(b.name)]);
  els.components.replaceChildren();
  for(const c of list){
    const row=document.createElement("li");
    row.className="status-row";
    const name=document.createElement("span");
    name.className="service-name";
    name.title=c.name;
    const icon=document.createElementNS("http://www.w3.org/2000/svg","svg");
    icon.setAttribute("viewBox","0 0 24 24");
    icon.setAttribute("aria-hidden","true");
    icon.setAttribute("class","symbol");
    const path=document.createElementNS(icon.namespaceURI,"path");
    path.setAttribute("d",paths[icons[shortName(c.name)]??0]);
    icon.append(path);
    name.append(icon,shortName(c.name));
    const status=document.createElement("span");
    status.className="health "+c.status;
    status.textContent=labels[c.status]||"Unknown";
    row.append(name,status);
    els.components.append(row);
  }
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
  els.smash.disabled = true;
  els.smash.querySelector("span").textContent = "Checking…";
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
    els.updated.dateTime = new Date().toISOString();
    els.updated.textContent = new Date().toLocaleTimeString();
    document.getElementById("stamp").hidden = false;
  } catch {
    document.getElementById("stamp").hidden = true;
    els.body.dataset.partial = "false";
    document.getElementById("tag").textContent = "Feed unavailable";
    showVerdict("unavailable", "Status unknown.", els.updated.dateTime ? "Last successful check was " + new Date(els.updated.dateTime).toLocaleString() + "." : "Could not verify the official feed.");
    renderComponents([]);
    reportState("unavailable");
  } finally {
    clearTimeout(timeout);
    checking = false;
    els.smash.disabled = false;
    els.smash.querySelector("span").textContent = "Check again";
  }
}

els.smash.addEventListener("click", () => {
  window.statusEvent?.("refresh");
  checkStatus();
});

function openSignup() {
  const form = document.getElementById("subscribe");
  if (!form.open) window.statusEvent?.("signup-open");
  form.open = true;
}
if (location.hash === "#signup") openSignup();
document.querySelectorAll('a[href="#signup"]').forEach(a => a.addEventListener("click",openSignup));
window.addEventListener("hashchange",()=>{ if(location.hash==="#signup") openSignup(); });

// ---------- SHARE ----------
// The growth loop for this site is someone pasting the link into Slack/X during an
// outage. Copy a timestamped summary with the live URL.
(() => {
  const btn = document.getElementById("share");
  if (!btn) return;
  const label = btn.querySelector(".share-label");
  const original = label ? label.textContent : "";

  function shareText() {
    const affected = [...els.components.querySelectorAll(".status-row")]
      .filter(row=>!row.querySelector(".operational"))
      .map(row=>[...row.children].map(c=>c.textContent).join(" · "));
    const stamp = els.updated.dateTime;
    return [SITE.product + " status", els.verdict.textContent,
      ...(els.body.dataset.state==="unavailable"?[]:affected),
      document.querySelector("#incident-detail p")?.textContent,
      stamp && "Last verified " + stamp].filter(Boolean).join("\n")+"\n";
  }

  function flash(msg) {
    if (!label) return;
    label.textContent = msg;
    setTimeout(() => { label.textContent = original; }, 1800);
  }

  btn.addEventListener("click", async () => {
    const url = location.origin + "/";
    const text = shareText();
    window.statusEvent?.("copy-status");
    const payload = text + url;
    try {
      await navigator.clipboard.writeText(payload);
      flash("Status copied");
      return;
    } catch (e) {
      /* fall through */
    }
    if (legacyCopy(payload)) flash("Status copied");
    else window.prompt("Copy this status summary",payload);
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

function reportState(state,data,comps){
  const heading=document.querySelector("#signup h2");
  heading.textContent=state==="down"?`Email me when ${SITE.product} recovers`:"Recovery alerts";
  const detail=document.getElementById("incident-detail");
  const wasOpen=detail.querySelector("details")?.open;
  detail.replaceChildren();
  if(state!==reportState.last){
    if(!reportState.last) window.statusEvent?.("check");
    if(state==="down") window.statusEvent?.("outage");
    if(state==="unavailable") window.statusEvent?.("unavailable");
    reportState.last=state;
  }
  if(!data)return;
  const relevant=i=> (SITE.product==="Codex" && /\bcodex\b/i.test(i.name)) || i.components?.some(x=>x.id&&comps.some(c=>x.id===c.id));
  const active=(data.incidents||[]).find(i=>!["resolved","postmortem"].includes(i.status)&&relevant(i));
  if(active){
    const started=Date.parse(active.started_at||active.created_at);
    const note=document.createElement("p");
    note.textContent=active.name+(Number.isFinite(started)?" · "+Math.max(0,Math.floor((Date.now()-started)/60000))+" min since first report":"");
    detail.append(note);
    const timeline=document.createElement("details");
    const summary=document.createElement("summary");
    summary.textContent="Incident updates";
    timeline.append(summary);
    timeline.open=!!wasOpen;
    for(const u of (active.incident_updates||[]).slice(0,5)){
      const line=document.createElement("p");
      line.textContent=new Date(u.created_at).toLocaleString()+" · "+u.body;
      timeline.append(line);
    }
    if(timeline.children.length>1) detail.append(timeline);
  } else if(state==="up"&&!reportState.recent){
    reportState.recent=true;
    fetch(SITE.statusUrl.replace("summary.json","incidents.json"),{cache:"no-store"}).then(r=>r.json()).then(d=>{
      const last=d.incidents.filter(i=>i.resolved_at&&relevant(i)).sort((a,b)=>Date.parse(b.resolved_at)-Date.parse(a.resolved_at))[0];
      if(!last)return;
      const duration=Math.round((Date.parse(last.resolved_at)-Date.parse(last.started_at||last.created_at))/60000);
      document.getElementById("recent").textContent="Latest reported resolution · "+last.name+" · "+new Date(last.resolved_at).toLocaleString()+(duration>0?" · "+duration+" min":"");
    }).catch(()=>{reportState.recent=false;});
  }
}
