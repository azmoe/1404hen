/* host.js - static-host runtime for the FW 14.04 one-button page.
 *
 * GitHub Pages (and any plain static server) cannot answer the routes the
 * page and the bootstrap talk to:
 *
 *   GET  /jb      start the seven-step run      (was serve_1404.py)
 *   GET  /jbstat  progress for the button
 *   GET  /cmd     long-poll the bootstrap uses to pull the next command
 *   POST /result  the bootstrap posts the eval result here
 *   POST /t       chain log lines
 *
 * This file installs a tiny in-page host that answers those five routes
 * from memory by patching XMLHttpRequest. chain_afunix.js and the stages
 * are NOT edited: the bootstrap still long-polls /cmd and posts /result,
 * but those requests never leave the page. Everything is client-side; no
 * Python, no backend.
 *
 * It also rewrites absolute same-origin paths ("/patches/goldhen_1404.bin")
 * to page-relative ones, so the site works under https://<user>.github.io/<repo>/
 * where an absolute path would resolve to the domain root and 404.
 *
 * ES5 only on purpose: this runs first, before the bootstrap, on old WebKit.
 */
(function () {
  "use strict";

  var XHR = window.XMLHttpRequest;
  if (!XHR || !XHR.prototype) return;
  var P = XHR.prototype;
  var realOpen = P.open;
  var realSend = P.send;
  var realSetHeader = P.setRequestHeader;
  var realAbort = P.abort;
  var realOverride = P.overrideMimeType;
  var realGetHeader = P.getResponseHeader;
  var realGetAll = P.getAllResponseHeaders;
  var realAdd = P.addEventListener;
  var realRemove = P.removeEventListener;

  /* ------------------------------------------------------------------ */
  /* small helpers                                                       */
  /* ------------------------------------------------------------------ */
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function hhmmss() {
    var d = new Date();
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  }
  function padRight(s, n) {
    s = String(s);
    while (s.length < n) s += " ";
    return s;
  }
  function pyRepr(v) {
    if (typeof v === "string") return "'" + v.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
    if (v && typeof v === "object" && typeof v.length === "number") {
      var parts = [];
      for (var i = 0; i < v.length; i++) parts.push(pyRepr(v[i]));
      return "(" + parts.join(", ") + ")";
    }
    return String(v);
  }
  function parseForm(raw) {
    var out = {};
    var s = String(raw == null ? "" : raw);
    var pairs = s.split("&");
    for (var i = 0; i < pairs.length; i++) {
      var kv = pairs[i];
      if (!kv) continue;
      var eq = kv.indexOf("=");
      var k = eq < 0 ? kv : kv.slice(0, eq);
      var val = eq < 0 ? "" : kv.slice(eq + 1);
      try { val = decodeURIComponent(val.replace(/\+/g, " ")); } catch (e) { }
      out[k] = val;
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* THE IN-PAGE HOST (port of serve_1404.py's JB runner + routes)       */
  /* ------------------------------------------------------------------ */
  var INFLIGHT_TTL = 300000;   /* 300 s: same as serve_1404.py           */
  var INFLIGHT_MAX = 1;        /* hand a command out once; never re-fire */
  var POLL_TIMEOUT = 25000;    /* /cmd long-poll timeout, like the server */

  /* ---- crash-proof checkpoint log (localStorage) -------------------- *
   * A PS4 system dialog ("There is not enough free system memory.") or a
   * browser kill takes the whole page down, and the in-memory feed with it.
   * Every /t checkpoint line is therefore mirrored to localStorage, and the
   * page shows the saved tail on the next load: a photo of the reopened page
   * still says exactly which AA... checkpoint was the last one reached. */
  var LS_KEY = "fw1404_lastlog_v1";
  var SAVED = [];
  function lsGet(k) { try { return window.localStorage ? localStorage.getItem(k) : null; } catch (e) { return null; } }
  function lsSet(k, v) { try { if (window.localStorage) localStorage.setItem(k, v); } catch (e) { } }
  function lsDel(k) { try { if (window.localStorage) localStorage.removeItem(k); } catch (e) { } }
  function loadSaved() {
    var raw = lsGet(LS_KEY);
    if (!raw) return [];
    try { var a = JSON.parse(raw); return (a && typeof a.length === "number") ? a : []; }
    catch (e) { return []; }
  }
  /* the QA line is a few hundred characters; everything else is one
     checkpoint line. Cap by characters, not by count, so the first
     checkpoints (AA1..AA15) are never dropped on a long run. */
  function saveLog(line) {
    line = String(line);
    SAVED.push(line);
    var tot = 0, i;
    for (i = 0; i < SAVED.length; i++) tot += SAVED[i].length + 1;
    while (SAVED.length > 160 || tot > 20000) {
      tot -= SAVED.shift().length + 1;
    }
    lsSet(LS_KEY, JSON.stringify(SAVED));
  }
  /* a run that never reached a checkpoint must not be wiped by the
     "run started" line -- keep it until the first real AA line arrives */
  function noteRunStart(line) {
    var last = SAVED.length ? SAVED[SAVED.length - 1] : "";
    if (last.indexOf(" run started") < 0) saveLog(line);
  }
  SAVED = loadSaved();
  try { window.__PREVLOG = SAVED.slice(); } catch (e) { }

  var HOST = {
    feed: [],                  /* [{i,k,t,ts}] ordered transcript         */
    queue: [],                 /* commands waiting for the console        */
    waiters: [],               /* long-poll waiters on GET /cmd           */
    inflight: null,            /* {cmd, ts, tries} handed out, unanswered */
    lastPoll: 0,               /* ms timestamp of the last GET /cmd       */
    jb: {
      state: "idle", step: 0, total: 8, phase: "", ok: null, err: null,
      steps: [], started: null, from: 1
    }
  };
  window.__HOST = HOST;

  function feedAdd(kind, text) {
    HOST.feed.push({ i: HOST.feed.length, k: kind, t: String(text), ts: hhmmss() });
    if (kind === "log") {
      var lt = String(text);
      if (/^AA\d+-/.test(lt)) {
        /* first real checkpoint of the new run: drop the old run's lines
           that sit above this run's "run started" marker (if any) */
        for (var si = SAVED.length - 1; si >= 0; si--) {
          if (SAVED[si].indexOf(" run started") >= 0) {
            SAVED = SAVED.slice(si);
            break;
          }
        }
      }
      try { saveLog(hhmmss() + " " + lt); } catch (e) { }
    }
    if (kind === "res") notifyResultWaiters();
  }

  /* ---- result waiters used by the runner --------------------------- */
  var resultWaiters = [];

  function findResultFrom(mark) {
    for (var j = mark; j < HOST.feed.length; j++) {
      if (HOST.feed[j].k === "res") return HOST.feed[j].t;
    }
    return undefined;
  }
  function notifyResultWaiters() {
    var keep = [];
    for (var i = 0; i < resultWaiters.length; i++) {
      var w = resultWaiters[i];
      if (w.done) continue;
      var res = findResultFrom(w.mark);
      if (res !== undefined) {
        w.done = true;
        clearTimeout(w.timer);
        w.resolve(res);
      } else {
        keep.push(w);
      }
    }
    resultWaiters = keep;
  }
  function waitForResult(mark, ms) {
    var res = findResultFrom(mark);
    if (res !== undefined) return Promise.resolve(res);
    return new Promise(function (resolve) {
      var w = { mark: mark, done: false, resolve: resolve, timer: null };
      w.timer = setTimeout(function () {
        if (w.done) return;
        w.done = true;
        resolve(null);
      }, ms);
      resultWaiters.push(w);
    });
  }

  /* ---- command queue + /cmd long-poll delivery ---------------------- */
  function pumpCmd() {
    while (HOST.waiters.length && HOST.queue.length && !HOST.inflight) {
      var w = HOST.waiters.shift();
      if (w.done) continue;
      var cmd = HOST.queue.shift();
      w.done = true;
      clearTimeout(w.timer);
      HOST.inflight = { cmd: cmd, ts: Date.now(), tries: 1 };
      w.respond(200, cmd, "text/plain");
    }
  }
  function queueCmd(cmd) {
    HOST.queue.push(String(cmd));
    pumpCmd();
  }
  function expireInflight() {
    var now = Date.now();
    if (!HOST.inflight || now - HOST.inflight.ts <= INFLIGHT_TTL) return null;
    if (HOST.inflight.tries >= INFLIGHT_MAX) {
      feedAdd("log", "CMD-DROPPED  killed the page " + HOST.inflight.tries + " times, not resent");
      HOST.inflight = null;
      return null;
    }
    HOST.inflight.tries++;
    HOST.inflight.ts = now;
    feedAdd("log", "CMD-REDELIVERED           " + String(HOST.inflight.cmd).slice(0, 120));
    return HOST.inflight.cmd;
  }

  /* ---- the eight stages: preflight + the seven proven steps --------- */
  /* Step 1 (preflight) is read-only: it runs the SAME planner search as
     stages/01_fire_bh.js against this boot's DMEM free map and only gates
     on "verdict":"PLAN-OK". A console that was already used/jailbroken in
     this boot has a fragmented map; stage 01 used to die there with
     "assertion failed -- NOTHING fired" AFTER opening nothing, which is
     safe but cryptic. Now the run stops at step 1 with a cold-boot
     instruction and never even sends stage 01. */
  var SAFE_EXIT_LIT =
    '(function(){return JSON.stringify({safe:window.__SR_SAFE===true,' +
    'verdict:(window.__SR&&window.__SR.VERDICT)||null});})()';

  var JB_STAGES = [
    {
      label: "preflight (read-only)",
      path: "stages/00_preflight.js", lit: null,
      gates: ['PLAN-OK'], timeout: 180000
    },
    {
      label: "kernel chain + .text patches",
      path: "stages/01_fire_bh.js", lit: null,
      gates: ['"JLE":true', '"bad":0,"sy_call":true'], timeout: 600000
    },
    {
      /* The hardware gate (README-1404.md) is "safe":true. Stage 01's
         JLE-patch branch sets window.__SR_SAFE=true with VERDICT
         "SAFE-TO-DIE", but the later post-kexec/post-teardown srRun()
         early-return can rewrite sr.VERDICT to "NO-WINDOW" (or "NOT-SAFE")
         on the SAME object window.__SR points at, without touching
         window.__SR_SAFE. The console is still safe (the kernel .text
         patch verified in step 1 makes the destructor walk unreachable),
         so gate on the flag the hardware session gated on, not on the
         verdict string. */
      label: "safe-exit gate",
      path: null, lit: SAFE_EXIT_LIT,
      gates: ['"safe":true'], timeout: 180000
    },
    {
      label: "HEN loader",
      path: "stages/02_hen_def.js", lit: null,
      gates: ["H4 ready"], timeout: 600000
    },
    {
      label: "payload allowlist",
      path: null, lit: "H4.load()",
      gates: ['"passed":true'], timeout: 180000
    },
    {
      label: "map RWX + copy",
      path: null, lit: "H4.mapit()",
      gates: ['"spotBad":0'], timeout: 180000
    },
    {
      label: "byte read-back",
      path: null, lit: "H4.check()",
      gates: ['"ready":true'], timeout: 180000
    },
    {
      label: "launch",
      path: null, lit: "H4.go('LAUNCH')",
      gates: ['"started":true'], timeout: 180000
    }
  ];

  /* Port of jb_cands(): the console's answer may be JSON-encoded once
     (string results) or several times; gate on the union of every layer. */
  function jbCands(raw) {
    var out = [String(raw)];
    var s = String(raw);
    for (var i = 0; i < 4; i++) {
      var t = s.replace(/^\s+|\s+$/g, "");
      if (t.length < 2 || t.charAt(0) !== '"' || t.charAt(t.length - 1) !== '"') break;
      var v;
      try { v = JSON.parse(t); } catch (e) { break; }
      if (typeof v !== "string") break;
      s = v;
      out.push(s);
    }
    return out;
  }

  function loadStage(path) {
    return fetch(path).then(function (r) {
      if (!r.ok) throw new Error("http " + r.status);
      return r.text();
    });
  }

  var COLD_BOOT_HINT =
    "Fully power off the PS4 (cold boot - not Rest Mode), wait 10 s, boot it, " +
    "open this page and press JB once. One fire per boot.";

  function jbRun(from) {
    var jb = HOST.jb;
    var n = from;
    var retriesLeft = 2;   /* only for step 2 halts that fired NOTHING */

    function fail(msg) {
      jb.state = "failed";
      jb.ok = false;
      jb.err = msg;
    }

    function next() {
      if (n > JB_STAGES.length) {
        jb.state = "done";
        jb.ok = true;
        jb.phase = "HEN launched";
        feedAdd("log", "JB-DONE  all " + JB_STAGES.length +
          " gates passed; HEN thread started");
        return;
      }
      var st = JB_STAGES[n - 1];
      jb.step = n;
      jb.phase = st.label;
      jb.state = "running";

      var loading = st.path ? loadStage(st.path) : Promise.resolve(st.lit);
      loading.then(function (sent) {
        sent = String(sent);
        feedAdd("log", "JB" + n + "-SEND  " + st.label + "  (" + sent.length + " B)");
        var mark = HOST.feed.length;
        var wait = waitForResult(mark, st.timeout);
        queueCmd(sent);
        return wait.then(function (res) {
          if (res === null) {
            feedAdd("log", "JB" + n + "-TIMEOUT  " + st.label);
            jb.steps.push({ n: n, label: st.label, ok: false, res: null });
            fail("step " + n + " (" + st.label + ") returned nothing -- " + COLD_BOOT_HINT);
            return;
          }
          var cands = jbCands(res);
          var full = String(cands[cands.length - 1]);
          var good = true;
          for (var gi = 0; gi < st.gates.length; gi++) {
            var gate = st.gates[gi], hit = false;
            for (var ci = 0; ci < cands.length; ci++) {
              if (cands[ci].indexOf(gate) >= 0) { hit = true; break; }
            }
            if (!hit) { good = false; break; }
          }
          /* A stage-01 halt that says NOTHING fired left the console
             untouched (no pool opened, no write) - retry it, bounded. */
          if (!good && n === 2 && retriesLeft > 0 && full.indexOf("NOTHING fired") >= 0) {
            retriesLeft--;
            feedAdd("log", "JB2-RETRY  halted before firing, nothing changed - retry (" +
              retriesLeft + " left)");
            setTimeout(next, 2500);
            return;
          }
          var gateShown = st.gates.length === 1 ? st.gates[0] : st.gates;
          jb.steps.push({
            n: n, label: st.label, ok: good, gate: gateShown,
            res: String(res).slice(0, 2000)
          });
          feedAdd("log", "JB" + n + "-" + (good ? "OK" : "GATE-FAILED") + "  " +
            st.label + "  gate " + pyRepr(gateShown) + " " +
            (good ? "present" : "ABSENT"));
          if (!good) {
            /* show the deepest unwrapped layer: a string result arrives
               double-JSON-encoded, and the escaped form is unreadable on a TV */
            var shown = full;
            if (shown.length > 1400) shown = shown.slice(0, 1400) + "...";
            var lead = "";
            if (n === 1) {
              if (full.indexOf('NO-PLAN') >= 0) {
                lead = "preflight: this boot's DMEM map cannot host the exploit plan " +
                  "(read-only check, nothing was fired). If the console was already " +
                  "used or jailbroken earlier in this boot, cold boot it: " + COLD_BOOT_HINT +
                  " If it still stops after a cold boot, send this console answer " +
                  "(free_runs / gate_runs / q_window / failed). -- ";
              } else {
                lead = "preflight could not run (read-only, nothing was fired). -- ";
              }
            } else if (n === 2 && full.indexOf("NOTHING fired") >= 0) {
              lead = "step 2 halted BEFORE firing (nothing was written; the console is " +
                "unchanged) - it was most likely already used in this boot. " +
                COLD_BOOT_HINT + " -- ";
            }
            fail(lead + "step " + n + " (" + st.label + "): the console's answer does not " +
              "contain " + pyRepr(gateShown) + " -- answer: " + shown +
              " -- stopping before the next step");
            return;
          }
          n++;
          next();
        });
      }).catch(function (e) {
        fail("cannot read " + st.path + ": " + (e && e.message ? e.message : String(e)));
      });
    }
    next();
  }

  /* ---- route handlers ---------------------------------------------- */
  function handleCmd(x, reply) {
    HOST.lastPoll = Date.now();
    var redo = expireInflight();
    if (redo !== null) { reply(200, redo, "text/plain"); return; }
    if (HOST.inflight) { reply(204, "", "text/plain"); return; }
    if (HOST.queue.length) {
      var cmd = HOST.queue.shift();
      HOST.inflight = { cmd: cmd, ts: Date.now(), tries: 1 };
      reply(200, cmd, "text/plain");
      return;
    }
    var w = { done: false, respond: reply, timer: null, owner: x };
    w.timer = setTimeout(function () {
      if (w.done) return;
      w.done = true;
      for (var i = 0; i < HOST.waiters.length; i++) {
        if (HOST.waiters[i] === w) { HOST.waiters.splice(i, 1); break; }
      }
      reply(204, "", "text/plain");
    }, POLL_TIMEOUT);
    HOST.waiters.push(w);
  }

  function handleResult(payload, reply) {
    HOST.inflight = null;
    feedAdd("res", payload);
    reply(200, "ok", "text/plain");
    pumpCmd();
  }

  function handleLog(payload, reply) {
    var q = parseForm(payload);
    var tag = q.tag || "";
    var detail = q.detail || "";
    feedAdd("log", padRight(tag.slice(0, 28), 24) + " " + detail);
    reply(200, "ok", "text/plain");
  }

  function handleJb(url, reply) {
    var jb = HOST.jb;
    if (jb.state === "running" || jb.state === "done") {
      reply(200, JSON.stringify({ ok: false, state: jb.state, why: "already " + jb.state }),
        "application/json");
      return;
    }
    var from = 1;
    var m = /[?&]from=(\d+)/.exec(String(url));
    if (m) from = Math.max(1, Math.min(JB_STAGES.length, parseInt(m[1], 10)));
    jb.state = "running";
    jb.step = 0;
    jb.phase = "starting";
    jb.ok = null;
    jb.err = null;
    jb.steps = [];
    jb.started = hhmmss();
    jb.from = from;
    /* the previous run's log stays on screen until the new run writes its
       first checkpoint (feedAdd / clearSaved on the first AA line) */
    try { noteRunStart(hhmmss() + " build " + (window.__BUILD || "?") + " run started"); } catch (e) { }
    reply(200, JSON.stringify({ ok: true, state: "running", from: from, total: JB_STAGES.length }),
      "application/json");
    jbRun(from);
  }

  function handleJbstat(reply) {
    var jb = HOST.jb;
    var j = {
      state: jb.state, step: jb.step, total: jb.total, phase: jb.phase,
      ok: jb.ok, err: jb.err, steps: jb.steps.slice(), started: jb.started,
      from: jb.from
    };
    var age = HOST.lastPoll ? Date.now() - HOST.lastPoll : null;
    j.page_alive = !!(age !== null && age < 32000);
    var tail = [];
    for (var i = HOST.feed.length - 1; i >= 0 && tail.length < 14; i--) {
      if (HOST.feed[i].k === "log") tail.unshift(HOST.feed[i].t);
    }
    j.tail = tail;
    reply(200, JSON.stringify(j), "application/json");
  }

  /* Which virtual route is this request? null means "real network". */
  function parseUrl(u) {
    if (typeof URL === "function") {
      try { return new URL(String(u), location.href); } catch (e) { }
    }
    var a = document.createElement("a");
    a.href = String(u);
    return { origin: a.protocol + "//" + a.host, pathname: a.pathname };
  }
  function routeOf(method, url) {
    try {
      var m = String(method).toUpperCase();
      var u = parseUrl(url);
      var here = location.origin || (location.protocol + "//" + location.host);
      if (u.origin !== here) return null;
      var base = location.pathname.replace(/[^\/]*$/, "");
      var p = u.pathname;
      var rel = p.indexOf(base) === 0 ? p.slice(base.length) : p.replace(/^\/+/, "");
      rel = rel.replace(/^\/+/, "");
      if (m === "GET" && rel === "cmd") return "cmd";
      if (m === "POST" && rel === "result") return "result";
      if (m === "POST" && rel === "t") return "t";
      if (m === "GET" && rel === "jb") return "jb";
      if (m === "GET" && rel === "jbstat") return "jbstat";
      return null;
    } catch (e) {
      return null;
    }
  }

  function handleVirtual(x, v, payload, reply) {
    switch (v.route) {
      case "cmd": handleCmd(x, reply); return;
      case "result": handleResult(payload, reply); return;
      case "t": handleLog(payload, reply); return;
      case "jb": handleJb(v.url, reply); return;
      case "jbstat": handleJbstat(reply); return;
      default: reply(404, "", "text/plain");
    }
  }

  /* ------------------------------------------------------------------ */
  /* virtual XMLHttpRequest (own props shadow the native accessors)      */
  /* ------------------------------------------------------------------ */
  function ensureState(x) {
    if (x.__vState) return x.__vState;
    var s = {
      readyState: 0, status: 0, statusText: "", responseText: "",
      response: "", url: "", headers: {}
    };
    x.__vState = s;
    Object.defineProperty(x, "readyState", {
      configurable: true, get: function () { return s.readyState; }
    });
    Object.defineProperty(x, "status", {
      configurable: true, get: function () { return s.status; }
    });
    Object.defineProperty(x, "statusText", {
      configurable: true, get: function () { return s.statusText; }
    });
    Object.defineProperty(x, "responseText", {
      configurable: true, get: function () { return s.responseText; }
    });
    Object.defineProperty(x, "response", {
      configurable: true, get: function () { return s.response; }
    });
    Object.defineProperty(x, "responseURL", {
      configurable: true, get: function () { return s.url; }
    });
    Object.defineProperty(x, "responseXML", {
      configurable: true, get: function () { return null; }
    });
    return s;
  }

  function fire(x, type) {
    var ev = { type: type, target: x, currentTarget: x };
    var h = x["on" + type];
    if (typeof h === "function") {
      try { h.call(x, ev); } catch (e) {
        if (window.console && console.error) console.error("host.js handler error:", e);
      }
    }
    var v = x.__v;
    if (v && v.listeners && v.listeners[type]) {
      var ls = v.listeners[type].slice();
      for (var i = 0; i < ls.length; i++) {
        try { ls[i].call(x, ev); } catch (e2) {
          if (window.console && console.error) console.error("host.js listener error:", e2);
        }
      }
    }
  }

  function respond(x, status, text, ctype) {
    var s = x.__vState;
    if (!s) return;
    s.status = status;
    s.statusText = status === 200 ? "OK" : status === 204 ? "No Content" : "Error";
    s.responseText = text == null ? "" : String(text);
    s.response = s.responseText;
    s.headers = { "content-type": ctype || "text/plain" };
    s.readyState = 2; fire(x, "readystatechange");
    s.readyState = 3; fire(x, "readystatechange");
    s.readyState = 4; fire(x, "readystatechange");
    fire(x, "load");
    fire(x, "loadend");
  }

  P.open = function (method, url, async, user, pass) {
    var r = routeOf(method, url);
    if (r) {
      var s = ensureState(this);
      this.__v = {
        route: r, method: String(method).toUpperCase(), url: String(url),
        async: async !== false, sent: false, aborted: false, listeners: {}
      };
      s.readyState = 1;
      s.status = 0;
      s.statusText = "";
      s.responseText = "";
      s.response = "";
      s.url = String(url);
      return;
    }
    this.__v = null;
    /* an instance reused after a virtual request must get its native
       accessors back */
    if (this.__vState) {
      var shadows = ["readyState", "status", "statusText", "responseText",
        "response", "responseURL", "responseXML"];
      for (var i = 0; i < shadows.length; i++) {
        try { delete this[shadows[i]]; } catch (e) { }
      }
      this.__vState = null;
    }
    /* static subpath hosting: "/patches/x" -> "patches/x" (relative to page) */
    var u = String(url);
    if (u.charAt(0) === "/" && u.charAt(1) !== "/") u = u.replace(/^\/+/, "");
    if (arguments.length >= 5) return realOpen.call(this, method, u, async, user, pass);
    if (arguments.length === 4) return realOpen.call(this, method, u, async, user);
    if (arguments.length === 3) return realOpen.call(this, method, u, async);
    if (arguments.length === 2) return realOpen.call(this, method, u);
    return realOpen.call(this, method, u, true);
  };

  P.setRequestHeader = function () {
    if (this.__v) return;
    return realSetHeader.apply(this, arguments);
  };

  P.overrideMimeType = function () {
    if (this.__v) return;
    return realOverride.apply(this, arguments);
  };

  P.getResponseHeader = function (name) {
    if (this.__v && this.__vState) {
      var h = this.__vState.headers[String(name).toLowerCase()];
      return h === undefined ? null : h;
    }
    return realGetHeader.apply(this, arguments);
  };

  P.getAllResponseHeaders = function () {
    if (this.__v && this.__vState) {
      var out = "";
      for (var k in this.__vState.headers) {
        if (Object.prototype.hasOwnProperty.call(this.__vState.headers, k)) {
          out += k + ": " + this.__vState.headers[k] + "\r\n";
        }
      }
      return out;
    }
    return realGetAll.apply(this, arguments);
  };

  P.addEventListener = function (type, fn) {
    if (this.__v) {
      var l = this.__v.listeners;
      (l[type] || (l[type] = [])).push(fn);
      return;
    }
    return realAdd.apply(this, arguments);
  };

  P.removeEventListener = function (type, fn) {
    if (this.__v && this.__v.listeners[type]) {
      var a = this.__v.listeners[type];
      for (var i = 0; i < a.length; i++) {
        if (a[i] === fn) { a.splice(i, 1); break; }
      }
      return;
    }
    return realRemove.apply(this, arguments);
  };

  P.abort = function () {
    var v = this.__v;
    if (!v) return realAbort.apply(this, arguments);
    v.aborted = true;
    for (var i = 0; i < HOST.waiters.length; i++) {
      if (HOST.waiters[i].owner === this) { HOST.waiters.splice(i, 1); break; }
    }
    if (this.__vState) this.__vState.readyState = 0;
    fire(this, "abort");
    fire(this, "loadend");
  };

  P.send = function (body) {
    var v = this.__v;
    if (!v) return realSend.apply(this, arguments);
    if (v.sent) throw new Error("InvalidStateError: send() already called");
    v.sent = true;
    var x = this;
    var payload = body == null ? "" : String(body);
    var reply = function (status, text, ctype) {
      if (v.aborted) return;
      respond(x, status, text, ctype);
    };
    if (!v.async) {
      handleVirtual(x, v, payload, reply);
      return;
    }
    setTimeout(function () {
      if (v.aborted) return;
      handleVirtual(x, v, payload, reply);
    }, 0);
  };
})();
