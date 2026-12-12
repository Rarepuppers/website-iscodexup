(function analytics(){
  const host=location.hostname;
  if(!["isclaudeup.com","isclaudedown.com","iscodexup.com"].includes(host)||navigator.globalPrivacyControl||navigator.doNotTrack==="1") return;
  const path=location.pathname;
  const names=["signup-open","copy-status","confirmation-page","check","refresh","outage","unavailable","signup-submit","signup-accepted","signup-error","history","official","donate","sponsor","companion","guide"];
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
  window.statusEvent=name=>{
    if(!names.includes(name)) return;
    const item={path:"/events/"+name,title:name,event:true,referrer:""};
    if(window.goatcounter?.count) count(item);
    else if(queue.length<20) queue.push(item);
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
  document.addEventListener("click",ev=>{
    if(ev.target.closest("#subscribe:not([open]) summary"))window.statusEvent("signup-open");
    const link=ev.target.closest("a[href]");
    if(!link)return;
    if(link.hostname===host){
      if(link.pathname==="/history.html")window.statusEvent("history");
      else if(/guides|status\.html|not-working|rate-limits/.test(link.pathname))window.statusEvent("guide");
    }else if(["status.openai.com","status.claude.com"].includes(link.hostname))window.statusEvent("official");
    else if(/^(isclaudeup|isclaudedown|iscodexup)\.com$/.test(link.hostname))window.statusEvent("companion");
    else if(link.hostname==="buy.stripe.com")window.statusEvent("donate");
    else if(link.closest(".waiting-room,.alternatives,.rail-card")||link.hostname.endsWith(".snackpackuniverse.com"))window.statusEvent("sponsor");
  });
})();
