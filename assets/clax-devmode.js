/* Clax feedback loader, gated behind devmode. Site-agnostic: it knows nothing about
   this site. Configure it with data-* attributes on its own <script> tag:
     data-instance   origin of the Clax instance serving /_clax/overlay.js
     data-container  the queue id (the GTM-style container name)
     data-auth       same-origin route on this site that mints reporter tokens
   Devmode is a per-browser switch: visit any page with ?clax=1 to turn it on and
   ?clax=0 to turn it off. It is stored in localStorage, so it never reaches the
   server. With devmode off this script loads nothing and renders nothing. */
(function () {
  var me = document.currentScript;
  if (!me) return;
  var KEY = "clax-devmode";
  var ls = null;
  try { ls = window.localStorage; } catch (e) { return; }
  var q = new URLSearchParams(location.search).get("clax");
  try {
    if (q === "1") ls.setItem(KEY, "1");
    else if (q === "0") ls.removeItem(KEY);
    if (ls.getItem(KEY) !== "1") return;
  } catch (e) { return; }
  var instance = me.dataset.instance, container = me.dataset.container, auth = me.dataset.auth;
  if (!instance || !container || !auth) return;
  var s = document.createElement("script");
  s.async = true;
  s.crossOrigin = "anonymous";
  s.src = instance.replace(/\/+$/, "") + "/_clax/overlay.js";
  s.dataset.container = container;
  s.dataset.auth = auth;
  document.head.appendChild(s);
})();
