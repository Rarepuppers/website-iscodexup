// iscodexup recovery notifier - Cloudflare Worker (cron-triggered).
//
// Runs every minute (see wrangler.toml [triggers]). It polls the official
// Statuspage summary, scopes the result to configured Codex-related components,
// remembers the previous state in KV, and sends one Brevo campaign when a real
// outage recovers. Flap protection stops blips from spamming people.

const STATE_KEY = "notifier:state";

function cfg(env) {
  return {
    statusUrl: env.STATUS_URL,
    listId: Number(env.BREVO_LIST_ID),
    senderName: env.SENDER_NAME,
    senderEmail: env.SENDER_EMAIL,
    product: env.PRODUCT || "the service",
    siteUrl: env.SITE_URL || "",
    componentInclude: (env.COMPONENT_INCLUDE || "")
      .split(",").map((s) => s.trim()).filter(Boolean),
    outageIndicators: (env.OUTAGE_INDICATORS || "major,critical")
      .split(",").map((s) => s.trim()).filter(Boolean),
    minOutageMs: Number(env.MIN_OUTAGE_MINUTES || "3") * 60000,
    upConfirmTicks: Number(env.UP_CONFIRM_TICKS || "2"),
    cooldownMs: Number(env.NOTIFY_COOLDOWN_MINUTES || "30") * 60000,
  };
}

async function loadState(env) {
  const raw = await env.STATE.get(STATE_KEY);
  return raw ? JSON.parse(raw) : {
    inOutage: false,
    outageStart: null,
    upStreak: 0,
    lastIndicator: null,
    lastNotifiedAt: 0,
    lastNotifiedIncidentId: null,
  };
}

function saveState(env, state) {
  return env.STATE.put(STATE_KEY, JSON.stringify(state));
}

// Unknown or incomplete component coverage must never confirm recovery.
function inspect(data,c){
  const unknown={indicator:"unknown",incident:null};
  if(!Array.isArray(data?.components)||!c.componentInclude.length||
     !["none","minor","major","critical","maintenance"].includes(data.status?.indicator)) return unknown;
  const all=data.components.filter(x=>x&&!x.group&&typeof x.name==="string");
  const scoped=c.componentInclude.flatMap(name=>all.filter(x=>x.name.toLowerCase()===name.toLowerCase()));
  if(c.componentInclude.some(name=>!scoped.some(x=>x.name.toLowerCase()===name.toLowerCase()))||
     scoped.some(x=>!["operational","partial_outage","major_outage","degraded_performance","under_maintenance"].includes(x.status))) return unknown;
  const down=scoped.filter(x=>["partial_outage","major_outage"].includes(x.status));
  const incident=Array.isArray(data.incidents)&&data.incidents.find(i=>i?.id&&!["resolved","postmortem"].includes(i.status)&&
     Array.isArray(i.components)&&i.components.some(x=>x?.id&&down.some(y=>y.id===x.id)));
  const named=c.product==="Codex" && Array.isArray(data.incidents) && data.incidents.some(i=>/\bcodex\b/i.test(i?.name)&&!["resolved","postmortem"].includes(i.status));
  return {indicator:down.length?"major":named||scoped.some(x=>x.status!=="operational")?"minor":"none",incident:incident?.id||null};
}

function scopedIndicator(data,c){return inspect(data,c).indicator}

export async function tick(env){
  const c=cfg(env),state=await loadState(env),before=JSON.stringify(state),now=Date.now();
  let result={indicator:"unknown"};
  try {
    const res=await fetch(c.statusUrl,{cache:"no-store",signal:AbortSignal.timeout(10000)});
    if(res.ok) result=inspect(await res.json(),c);
  } catch { /* Failed polls break confirmation. */ }
  const {indicator,incident}=result;
  let action="noop";
  if(indicator==="unknown"){
    console.error("Feed unavailable or component names changed");
    action="feed-error";
  }
  if(indicator!=="none"||!state.inOutage){
    state.upStreak=0;
    state.firstClear=null;
  }
  if(c.outageIndicators.includes(indicator)){
    if(!state.inOutage){
      state.inOutage=true;
      state.outageStart=now;
      state.lastNotifiedIncidentId=null;
      action="outage-detected";
    }
    if(incident) state.lastNotifiedIncidentId=incident;
  } else if(indicator==="none"&&state.inOutage){
    if(!state.firstClear||now-state.firstClear>120000){
      state.firstClear=now;
      state.upStreak=1;
    } else if(now-state.firstClear>=30000) state.upStreak++;
    if(state.upStreak>=c.upConfirmTicks){
      const id=state.lastNotifiedIncidentId;
      const distinct=id&&state.sentIncident&&id!==state.sentIncident;
      const duplicate=id&&(state.sentIds||[]).includes(id);
      const brief=!state.outageStart||state.firstClear-state.outageStart<c.minOutageMs;
      if(brief) action="recovery-skipped-too-brief";
      else if(duplicate||(!distinct&&now-state.lastNotifiedAt<c.cooldownMs)) action="recovery-skipped-repeat";
      else if(state.attempt===state.outageStart) action="review-previous-send";
      else {
        // Persist before dispatch. Never blindly retry an ambiguous sendNow.
        state.attempt=state.outageStart;
        state.delivery="pending";
        state.campaign=null;
        await saveState(env,state);
        try {
          state.campaign=await sendRecoveryCampaign(env,c,{outageStart:state.outageStart,now:state.firstClear});
          state.delivery="submitted";
          state.lastNotifiedAt=now;
          state.sentIncident=id;
          if(id) state.sentIds=[...(state.sentIds||[]),id].slice(-32);
          action="recovery-submitted";
        } catch(err){
          state.delivery="review";
          await saveState(env,state);
          console.error("Recovery dispatch requires review",err.message);
          throw err;
        }
      }
      state.inOutage=false;
      state.outageStart=state.firstClear=state.lastNotifiedIncidentId=null;
      state.upStreak=0;
    }
  }
  state.lastIndicator=indicator;
  if(JSON.stringify(state)!==before) await saveState(env,state);
  console.log(JSON.stringify({indicator,action}));
  return {action,indicator,state};
}

function formatDuration(ms) {
  const totalMinutes = Math.round(ms / 60000);
  if (!Number.isFinite(totalMinutes) || totalMinutes < 1) return null;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const parts = [];
  if (hours) parts.push(`${hours} hour${hours === 1 ? "" : "s"}`);
  if (minutes) parts.push(`${minutes} minute${minutes === 1 ? "" : "s"}`);
  return parts.join(" ");
}

// The window can include partial service, degradation and missed polls.
// Never describe it as continuous downtime or include the confirmation delay.
function incidentSummary(start, end) {
  if (!start || !end) return "";
  const duration = formatDuration(end - start);
  if (!duration) return "";
  const iso = ms => new Date(ms).toISOString();
  const sameDay = iso(start).slice(0, 10) === iso(end).slice(0, 10);
  const stamp = ms => iso(ms).slice(sameDay ? 11 : 0, 16).replace("T", " ");
  return `<div style="padding:16px 10px;margin:20px 0;background:#1b2636;border-radius:12px">
    <strong style="color:#ffffff">Observed incident window</strong><br>
    ${sameDay ? `${duration}<br>${stamp(start)} to ${stamp(end)} UTC` :
      `Detected ${stamp(start)} UTC<br>All clear ${stamp(end)} UTC`}
    <div style="font-size:14px;color:#ccd6e4;margin-top:6px">From the first outage report to the first all-clear. Some services may have remained available.</div>
  </div>`;
}

export function recoveryEmailHtml(c, { outageStart, now } = {}) {
  const accent = c.product === "Claude" ? "#72efc5" : "#69dfff";
  const banner = c.siteUrl ? `<img src="${c.siteUrl}/assets/recovery-header.png" width="480" alt="${c.product} recovery alert" style="display:block;border:0;width:100%;max-width:480px;margin:0 auto">` : "";
  const link = c.siteUrl ? `<a href="${c.siteUrl}" style="display:inline-block;padding:14px 26px;background:${accent};color:#101724;border-radius:9px;font-weight:bold;text-decoration:none">View live status</a>` : "";
  return `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
  <body style="margin:0;background:#0d1420">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#0d1420">
  <tr><td align="center" style="padding:16px 10px">
    <div style="max-width:480px;margin:auto;font:16px/1.5 Arial,sans-serif;color:#e2ebf6;text-align:center">
      ${banner}
      <h1 style="color:#fff;font-size:27px;line-height:1.2;margin:22px 0 12px">${c.product} is back up</h1>
      <p style="margin:0">The official status feed showed all monitored services operational on two consecutive checks.</p>
      ${incidentSummary(outageStart, now)}
      <p style="margin:18px 0">You can try ${c.product} again now.</p>
      ${link}
      <p style="color:#c4cedb;font-size:14px;margin:24px 0 8px">You subscribed to recurring ${c.product} recovery alerts.<br>
        <a style="color:${accent}" href="{{ unsubscribe }}">Unsubscribe from recovery alerts</a>
      </p>
    </div>
  </td></tr></table></body></html>`;
}

async function sendRecoveryCampaign(env, c, { outageStart, now }) {
  const stamp = new Date(now).toISOString().slice(0, 16).replace("T", " ");
  const body = {
    name: `${c.product} recovered ${stamp} UTC`,
    subject: (c.listId === 16 ? "[QA] " : "") + `${c.product} is back up`,
    sender: { name: c.senderName, email: c.senderEmail },
    htmlContent: recoveryEmailHtml(c, { outageStart, now }),
    recipients: { listIds: [c.listId] },
  };

  const create = await fetch("https://api.brevo.com/v3/emailCampaigns", {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!create.ok) {
    throw new Error(`brevo create ${create.status}`);
  }
  const { id } = await create.json();
  if (!Number.isInteger(id)) throw new Error("No Brevo campaign ID");

  const send = await fetch(`https://api.brevo.com/v3/emailCampaigns/${id}/sendNow`, {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY, accept: "application/json" },
  });
  if (!send.ok) {
    throw new Error(`brevo sendNow ${send.status}`);
  }
  return id;
}

// ─── Embeddable status badge ─────────────────────────────────────────────
// A live SVG badge other people can drop into a README or docs page. Every
// embed is a permanent contextual link back, placed because it is useful to
// the embedder — which is the whole point.
//
// The status feed is fetched through the Cloudflare edge cache with a 60s TTL,
// so badge traffic cannot amplify load on the upstream status page no matter
// how many READMEs embed it.

const BADGE_STATES = {
  none:     { text: "operational", color: "#3fa66a" },
  minor:    { text: "degraded",    color: "#d68a1e" },
  major:    { text: "major outage", color: "#c8443a" },
  critical: { text: "outage",      color: "#c8443a" },
  unknown:  { text: "unknown",     color: "#7a7a86" },
};

async function currentIndicator(env) {
  try {
    const res = await fetch(env.STATUS_URL, {
      cf: { cacheTtl: 60, cacheEverything: true },
    });
    if (!res.ok) return "unknown";
    const data = await res.json();
    // Scoped to the Codex components, same as tick(). OpenAI's page-level
    // indicator covers all of ChatGPT, so using it would let the badge read
    // "operational" during a Codex-only incident the site reports as down.
    return scopedIndicator(data, cfg(env));
  } catch (_) {
    return "unknown";
  }
}

// Rough advance width for 11px DejaVu/Verdana-ish text. Shields does the same
// thing; exactness doesn't matter, consistent padding does.
function textWidth(s) {
  return Math.ceil(s.length * 6.2) + 2;
}

function badgeSvg(label, status) {
  const s = BADGE_STATES[status] || BADGE_STATES.unknown;
  const lw = textWidth(label) + 10;
  const rw = textWidth(s.text) + 10;
  const w = lw + rw;
  const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const alt = `${label}: ${s.text}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${esc(alt)}">
  <title>${esc(alt)}</title>
  <linearGradient id="g" x2="0" y2="100%">
    <stop offset="0" stop-color="#fff" stop-opacity=".7"/>
    <stop offset=".1" stop-color="#aaa" stop-opacity=".1"/>
    <stop offset=".9" stop-color="#000" stop-opacity=".3"/>
    <stop offset="1" stop-color="#000" stop-opacity=".5"/>
  </linearGradient>
  <clipPath id="c"><rect width="${w}" height="20" rx="3" fill="#fff"/></clipPath>
  <g clip-path="url(#c)">
    <rect width="${lw}" height="20" fill="#40404a"/>
    <rect x="${lw}" width="${rw}" height="20" fill="${s.color}"/>
    <rect width="${w}" height="20" fill="url(#g)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,DejaVu Sans,Geneva,sans-serif" font-size="11">
    <text x="${lw / 2}" y="15" fill="#010101" fill-opacity=".3">${esc(label)}</text>
    <text x="${lw / 2}" y="14">${esc(label)}</text>
    <text x="${lw + rw / 2}" y="15" fill="#010101" fill-opacity=".3">${esc(s.text)}</text>
    <text x="${lw + rw / 2}" y="14">${esc(s.text)}</text>
  </g>
</svg>`;
}

// Embeds are cross-origin by definition, and a stale badge is worse than a
// slightly expensive one — 60s keeps it honest during an incident.
const BADGE_HEADERS = {
  "cache-control": "public, max-age=60, s-maxage=60",
  "access-control-allow-origin": "*",
};

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(env));
  },

  async fetch(req, env) {
    const url = new URL(req.url);
    const authed = env.ADMIN_KEY && req.headers.get("Authorization") === "Bearer " + env.ADMIN_KEY;

    // Public, embeddable. ?label= lets an embedder retitle it (default "claude").
    if (url.pathname === "/badge.svg") {
      const label = (url.searchParams.get("label") || env.PRODUCT || "status").slice(0, 24);
      const svg = badgeSvg(label.toLowerCase(), await currentIndicator(env));
      return new Response(svg, {
        headers: { "content-type": "image/svg+xml; charset=utf-8", ...BADGE_HEADERS },
      });
    }
    // Shields.io endpoint format, so people already using shields can render it
    // in their own style: https://img.shields.io/endpoint?url=<this>
    if (url.pathname === "/badge.json") {
      const s = BADGE_STATES[await currentIndicator(env)] || BADGE_STATES.unknown;
      return new Response(
        JSON.stringify({
          schemaVersion: 1,
          label: (env.PRODUCT || "status").toLowerCase(),
          message: s.text,
          color: s.color,
        }),
        { headers: { "content-type": "application/json; charset=utf-8", ...BADGE_HEADERS } },
      );
    }

    if (url.pathname === "/state") {
      const state = await loadState(env);
      return Response.json({inOutage:state.inOutage,outageStart:state.outageStart,lastIndicator:state.lastIndicator,lastNotifiedAt:state.lastNotifiedAt,delivery:state.delivery});
    }
    if (url.pathname === "/test-tick") {
      if (!authed) return new Response("unauthorized", { status: 401 });
      return Response.json({indicator:await currentIndicator(env)});
    }
    if (url.pathname === "/test-send") {
      if (req.method !== "POST" || !env.ADMIN_KEY || req.headers.get("Authorization") !== "Bearer " + env.ADMIN_KEY)
        return new Response("unauthorized", {status:401});
      const c = cfg(env);
      if (Number(env.QA_LIST_ID) !== 16 || c.listId === 16) return new Response("QA disabled",{status:403});
      await sendRecoveryCampaign(env,{...c,listId:16},{now:Date.now()});
      return new Response("QA submitted");
    }
    return new Response("iscodexup notifier: ok", { status: 200 });
  },
};
