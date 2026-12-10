(() => {
  const destination = document.getElementById("sponsor-destination");
  if (!destination) return;

  let leaving = false;
  function continueToSponsor() {
    if (leaving) return;
    leaving = true;
    location.replace(destination.href);
  }

  // Give Cloudflare's pageview beacon time to report the sponsor path.
  // The fallback and visible link work even if analytics is blocked.
  document.getElementById("analytics-beacon").addEventListener("error", continueToSponsor);
  if (typeof PerformanceObserver === "function") {
    new PerformanceObserver((list) => {
      if (list.getEntries().some((entry) => entry.name.includes("/cdn-cgi/rum"))) {
        continueToSponsor();
      }
    }).observe({ type: "resource", buffered: true });
  }
  window.addEventListener("load", () => setTimeout(continueToSponsor, 600), { once: true });
  setTimeout(continueToSponsor, 1500);
})();
