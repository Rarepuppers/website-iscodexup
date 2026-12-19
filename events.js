(function analytics(){
  const host=location.hostname;
  if(!["isclaudeup.com","isclaudedown.com","iscodexup.com"].includes(host)||navigator.globalPrivacyControl||navigator.doNotTrack==="1") return;
  const path=location.pathname;
  const names=["signup-open","copy-status","confirmation-page","check","refresh","outage","unavailable","signup-submit","signup-accepted","signup-error","history","official","donate","companion","guide"];
  const queue=[];
  // The stock client adds location.search and document.referrer by default.
  // Allow only count fields, even for visits arriving via confirmation links.
  function count(item){
    try {
      const gc=window.goatcounter;
      if(gc.filter())return;
      const url=new URL(gc.url(item));
      if(url.hostname!==host.split(".")[0]+".goatcounter.com")return;
      for(const key of [...url.searchParams.keys()]){
        if(!["p","t","e","s","b","rnd"].includes(key))url.searchParams.delete(key);
      }
      fetch(url,{method:"POST",mode:"no-cors",referrerPolicy:"no-referrer",credentials:"omit",keepalive:true}).catch(()=>{});
    }catch{ /* Measurement must never prevent a status check or signup. */ }
  }
  function record(name){
    const item={path:"/events/"+name,title:name,event:true,referrer:""};
    if(window.goatcounter?.count) count(item);
    else if(queue.length<20) queue.push(item);
  };
  window.statusEvent=name=>{
    if(names.includes(name)) record(name);
  };
  window.goatcounter={no_onload:true,no_events:true,allow_local:false};
  const tag=document.createElement("script");
  tag.dataset.goatcounter="https://"+host.split(".")[0]+".goatcounter.com/count";
  tag.referrerPolicy="no-referrer";
  tag.src="https://gc.zgo.at/count.js";
  tag.onload=()=>{
    if(!window.goatcounter?.count)return;
    if(/^\/(?:[a-z0-9-]+\.html)?$/.test(path)) count({path:path==="/index.html"?"/":path,title:document.title,referrer:""});
    queue.splice(0).forEach(item=>count(item));
  };
  document.head.append(tag);
  if(path==="/confirmed.html" && performance.getEntriesByType("navigation")[0]?.type==="navigate")
    window.statusEvent("confirmation-page");
  // The deferred rail renderer runs before DOMContentLoaded. Keep the offer,
  // outage links and sponsor cards separate, even when they share a URL.
  function trackPlacements(){
    const placements=new Map();
    for(const node of document.querySelectorAll("[data-placement]")){
      const id=node.dataset.placement;
      if(/^(offer|(?:card|alternative|waiting)-[a-z0-9-]{1,48})$/.test(id))
        placements.set(node,id);
    }
    if(!placements.size) return;
    function click(ev){
      if(!ev.isTrusted || (ev.type==="auxclick" && ev.button!==1)) return;
      const link=ev.target.closest("a[href]");
      const id=placements.get(link?.closest("[data-placement]"));
      if(id) record("placement/"+id+"/click");
    }
    document.addEventListener("click",click);
    document.addEventListener("auxclick",click);
    if(!window.IntersectionObserver) return;

    // One impression per placement per page, after 1 continuous visible second.
    const pending=new Map();
    const seen=new Set();
    function cancel(node){
      clearTimeout(pending.get(node));
      pending.delete(node);
    }
    const observer=new IntersectionObserver(entries=>{
      for(const entry of entries){
        const node=entry.target;
        if(document.hidden || entry.intersectionRatio<0.5 || !entry.intersectionRect.width || !entry.intersectionRect.height){
          cancel(node);
        }else if(!seen.has(node) && !pending.has(node)){
          pending.set(node,setTimeout(()=>{
            pending.delete(node);
            if(document.hidden || !node.isConnected) return;
            seen.add(node);
            observer.unobserve(node);
            record("placement/"+placements.get(node)+"/impression");
          },1000));
        }
      }
    },{threshold:0.5});
    function observeVisible(){
      observer.disconnect();
      pending.forEach((_,node)=>cancel(node));
      if(!document.hidden){
        for(const node of placements.keys()) if(!seen.has(node)) observer.observe(node);
      }
    }
    document.addEventListener("visibilitychange",observeVisible);
    observeVisible();
  }
  if(document.readyState==="complete") trackPlacements();
  else document.addEventListener("DOMContentLoaded",trackPlacements,{once:true});

  document.addEventListener("click",ev=>{
    if(ev.target.closest("#subscribe:not([open]) summary"))window.statusEvent("signup-open");
    const link=ev.target.closest("a[href]");
    if(!link)return;
    if(link.closest("[data-placement]"))return;
    if(path==="/sponsor.html" && link.protocol==="mailto:")record("sponsor-email-click");
    else if(link.hostname===host){
      if(link.pathname==="/sponsor.html")record("sponsor-page-click");
      if(link.pathname==="/history.html")window.statusEvent("history");
      else if(/guides|status\.html|not-working|rate-limits/.test(link.pathname))window.statusEvent("guide");
    }else if(["status.openai.com","status.claude.com"].includes(link.hostname))window.statusEvent("official");
    else if(/^(isclaudeup|isclaudedown|iscodexup)\.com$/.test(link.hostname))window.statusEvent("companion");
    else if(link.hostname==="buy.stripe.com")window.statusEvent("donate");
    else if(link.closest(".waiting-room,.alternatives")||link.hostname.endsWith(".snackpackuniverse.com"))record("resource-click");
  });
})();
