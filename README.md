# 1404hen - one-button HEN for PS4 firmware 14.04

Serves one page to the PS4 browser. Press **JB** and the page walks the
console through eight gated commands - a read-only preflight followed by the
seven proven steps - stopping at the first gate the console's own answer fails.

## GitHub Pages + web cache (no Python)

The site is fully static. The Python server is no longer needed: `host.js`
implements the eight-step runner, the `/cmd` long-poll, `/result`, `/t`,
`/jb` and `/jbstat` **inside the page** (by wrapping `XMLHttpRequest`), so
`chain_afunix.js` and the stages are not edited and still talk to the same
routes - the requests just never leave the browser.

    main site   https://azmoe.github.io/1404hen/       (Pages: main / /)
    fix branch  https://azmoe.github.io/1404hen-fix/   (branch fix/step1-preflight,
                                                        repo azmoe/1404hen-fix, Pages: main / /)

1. The repo is served with GitHub Pages **Deploy from a branch: `main` / `/`**
   (`.nojekyll` keeps it raw, no Jekyll). Before every push run
   `node tools/bump-cache.mjs` so `cache.appcache` and `sw.js` carry the
   hashes of the files being pushed; pushing triggers the Pages rebuild.
2. On the PS4 browser open the Pages URL. Wait for the button to say **JB**
   (that means the console's REPL is polling `/cmd`), then press it.
3. Watch `step n/8 - <phase>`, then `DONE`. A failed gate shows `STOP` and the
   reason (plus the console's own answer under `console answer:`).

### Fix branch: step-1 preflight (`fix/step1-preflight`)

Symptom it fixes: step 1 used to die with

    JB 1/7 - kernel chain + .text patches  gate FAILED
    assertion failed -- NOTHING fired, no pool opened

on a console that was **already used / jailbroken in the same boot**. Stage 01
plans its kernel-heap window from this boot's DMEM free map; after a previous
fire in the same boot that map is fragmented (the old pools are kept open on
purpose), the plan assertions fail, and stage 01 halts **before writing
anything**. That is safe, but cryptic on a TV, and the only cure is a full
power-off.

What the branch changes:

- **`stages/00_preflight.js`** (new, step 1/8, gate `PLAN-OK`): a read-only
  stage that runs the *same* planner search as `stages/01_fire_bh.js` - veneer
  scan, `/dev/dmem0` open, bisection of the free runs, gate-region bisection,
  the four sweep plans and the (q, bit-offset, ORD0) + gate-block search with
  the same live `jFree()` checks - and returns `PLAN-OK` / `NO-PLAN` /
  `PREFLIGHT-FAIL` with `free_runs`, `gate_runs`, `q_window`, the failing
  assertion names and the plan. It only ever issues the free-run query ioctl
  (`0xC0208016`): no pool, no import, no mmap, no write.
- **PS4 Pro (CUH-7200, 14.04) planner widening.** A cold-booted Pro's live
  preflight answer showed `free_runs: ["0x43+29","0x1ae0+2656"]` with the gate
  region's largest run `0x60000+704`. The old planner read ONE gate run and
  derived `Q_HI=0x4B`, so it only looked for Z in blocks `0x1040..0x12FF` -
  which the Pro has none of - and answered `NO-PLAN`. Its only usable Z qword
  is `0x1AE0` (q=0x6B), whose gate block is `0x60A81..0x60AB5`, outside the one
  run the query returned. Both `stages/00_preflight.js` and
  `stages/01_fire_bh.js` now **bisect the whole gate region (pa hi
  0x26..0x50) into every free run** and accept q in the full structural window
  `0x41..0x7F` whenever its Jgate window `[idxA*64+1, idxA*64+53]` touches any
  gate run (membership is still confirmed live by `jFree()`). On the Pro's low
  map that yields `q=0x6b Z=0x1ae0 ORD0=0x23e7 NEED=345` as soon as a gate run
  covers `0x60A81..0x60AB5`.
- If the map cannot host the plan, the run stops at **step 1** with
  `preflight: this boot's DMEM map cannot host the exploit plan (read-only
  check, nothing was fired). If the console was already used or jailbroken
  earlier in this boot, cold boot it: Fully power off the PS4 ... If it still
  stops after a cold boot, send this console answer (free_runs / gate_runs /
  q_window / failed).` Stage 01 is never sent. The page shows the first ~1.4 KB
  of the console answer under `console answer:`.
- If stage 01 still halts with `NOTHING fired`, the runner retries it up to
  **2 times** (nothing was written, so a retry is safe) and then reports
  `step 2 halted BEFORE firing (nothing was written; the console is unchanged)
  ...` with the same cold-boot instruction.
- Steps 3-8 are the seven proven steps, unchanged; `#sub` now reads
  `8 gated steps`. `serve_1404.py` keeps the same 8 stages, retry and messages.
- `selftest.html` now runs **27** checks: 8-step happy path, preflight NO-PLAN
  stop at step 1 (stage 01 never sent), stage-01 NOTHING-fired halt (2 retries,
  4 commands sent), forced safe-exit gate failure at step 3 (3 commands sent).
- **Build id at the top + full-screen error view.** The page shows
  `build fw1404-<hash>` at the top of the card as well as at the bottom, and
  on `STOP` the card switches to a full-screen error view (`body.err`): the
  build id stays at the top-left, the error text, the `console answer:` JSON
  and the log tail fill the whole screen (no scrolling needed on a TV), with
  **UPDATE / CLEAR CACHE** at the bottom. Same on `lite.html`.
- **Crash-proof checkpoint log + live checkpoint.** Every `/t` checkpoint line
  is mirrored to `localStorage` (`fw1404_lastlog_v1`, last 80 lines) and the
  page shows the saved tail on the next load as `previous run log (N
  checkpoints): ...`. While a run is in progress the status line also shows
  the last checkpoint tag (`step 2/8 - kernel chain + .text patches  |  AA5-...`).
  A PS4 system dialog such as `There is not enough free system memory.` can
  take the whole browser down; reopening the page then still shows exactly
  which `AA...` checkpoint was reached last.
- **Gate verdict accepts the Pro block order.** V's 654 emits descriptors in
  ascending block order. On the base plan ORD0 < Z, so lanes 0..7 are
  ORD0..ORD0+7; on the PS4 Pro plan ORD0 (0x23e7) > Z (0x1ae0), so lanes 0/1
  are the forged block Z+1 and the prime block Z+9. A lane now matches when
  it is any V-owned block (ORD0 block, forged block, or prime block), and
  `forged_seen` records whether the gate bit itself was consumed.
- **Minimal styling on the main page.** `index.html`, `h.html` and `lite.html`
  are now the same bytes: the 8-step runner with minimal styling (solid black,
  no gradients, no shadows, no pulse animation) so the browser-compositor GPU
  (DMEM) footprint stays as small as possible on a PS4 Pro whose boot DMEM map
  does not fit. The root URL (https://azmoe.github.io/1404hen-fix/) and
  `lite.html` behave identically; the preflight answer (`free_runs` /
  `gate_runs`) shows whether the map moved.
- `tools/preflight-sim.mjs` runs the preflight against a simulated DMEM device
  (fresh boot, the measured 4-run map, the held-region map -> `PLAN-OK`; heavy
  fragmentation, failed gate query, no free runs -> `NO-PLAN`; PS4 Pro low map
  with a gate run covering q=0x6B -> `PLAN-OK` q=0x6b Z=0x1ae0; the same low
  map with only the 0x60000+704 gate run -> `NO-PLAN`) and checks that it
  opens/closes `/dev/dmem0` once and only issues ioctl `0xC0208016` (9/9).

Publishing the branch as its own Pages site (`azmoe/1404hen-fix`, default
branch `main`, Pages: `main` / `/`):

    git checkout fix/step1-preflight
    node tools/bump-cache.mjs
    git push origin fix/step1-preflight
    git push https://github.com/azmoe/1404hen-fix.git fix/step1-preflight:main

The page is then at `https://azmoe.github.io/1404hen-fix/` and shows its own
build id (currently `build fw1404-1e07113eddac`). Because the site root is
`/<repo>/`, every path in the page stays relative, so the same tree works under
either repo name.

**Web cache** (two layers, both generated from the same sha256 table):

| layer | file | who uses it |
|-------|------|-------------|
| AppCache manifest (`<html manifest="cache.appcache">`) | `cache.appcache` | old PS4 WebKit, which has no service workers; every listed file carries its sha256 so the manifest bytes change whenever a file does |
| Service Worker + Cache Storage | `sw.js` | modern browsers over https; precaches every runtime file, cache-first with `ignoreSearch` for `?v=` imports, network-first for navigations, old `fw1404-*` caches deleted on activate |

After editing any cached file run `node tools/bump-cache.mjs` before pushing
so the console/browser picks up the new copy. GitHub Pages itself caches for
up to ~10 minutes, so allow that after a push.

### Checking which build the console is running

The bottom of the page shows `build fw1404-<hash>`, stamped by
`tools/bump-cache.mjs` into `index.html` / `h.html`. After a deploy the label
changes; if the PS4 still shows the old label (or the old error text), it is
running a cached copy. The same build id is also stamped into the script URLs
(`host.js?v=fw1404-<hash>`, `chain_afunix.js?v=fw1404-<hash>`) and the
manifest lists those exact URLs, so a fresh page can never pair a new
`index.html` with an old `host.js`, and both files are still AppCache-cached.

On PS4 WebKit the page listens to `window.applicationCache` events
(`checking` / `downloading` / `progress` / `updateready` / `noupdate`). When
a new manifest has been downloaded it calls `swapCache()` and reloads itself -
only while no run is in progress. That is the same flow WebKitty uses on its
caching page. `noupdate` shows `cache up to date` next to the build label.

### UPDATE / CLEAR CACHE button (manual override)

The button under the build label does what WebKitty's cache button does, and
also drops the local cache:

1. `applicationCache.update()` - asks for the manifest again.
2. Deletes every `fw1404-*` Cache Storage bucket and unregisters the service
   worker (modern browsers; no-op on PS4).
3. Navigates to `index.html?fresh=<timestamp>`. That URL is not listed in
   `cache.appcache`, so AppCache cannot answer it - the page comes straight
   from the network, and the new page then re-checks the manifest and caches
   the new build.

Independently of the button, 0.8 s after load the page fetches
`cache.appcache?t=<timestamp>` (a URL neither HTTP cache nor AppCache holds)
and compares its `# build` line with `BUILD`. If the server has a newer build
and no run is in progress, the page navigates to `?fresh=` once by itself
(`new build fw1404-... - updating...`); a 15 s `sessionStorage` guard stops it
from looping if the server is still serving the old manifest. If a run is in
progress it only shows `new build ... ready - UPDATE after this run`.

### Payload: GoldHEN v2.4b19 (the only payload)

Steps 3-7 load one flat .bin payload into RWX memory and run it as a thread
(H4): `patches/goldhen_1404.bin` = `goldhen.bin` from GoldHEN v2.4b19 by
SiSTRo, verbatim - 324,984 B, sha256
`7d5985ae6ffd22d66f2a25dd56d0ce3212f87fdd4e67bd7d309401bba2991870`, entry
`0x16ab`, 5 chunks, sum `0x026387a2`.

**Verified on hardware: GoldHEN v2.4b19 completed the 7-step run on a 14.04
console on 2026-12-17.** There is no payload selector any more; the page
always loads this file. `H4.load()` in `stages/02_hen_def.js` checks it
against a 14-gate allowlist measured from the file - size, head `0xE9`, entry,
chunk count, sum, the 1400/1402/1404 firmware-dispatch arms
(`66 81 fe 7c 05 75 09 31 c0` at `0x21b2` and `0x24a5`), and the tags
`[GoldHEN]` @0x4f263, `Installing GoldHEN in Kernel...` @0x4f26d,
`GoldHEN is already loaded!` @0x4f373. Nothing is mapped unless every gate
passes; a wrong file stops at step 4 and the failed gate names appear under
`console answer:`. The upstream HEN 2.2.0 blob (`patches/hen_1404_v2.bin`) is
still in the repo but is no longer loaded or cached.

While the run is in progress the button reads **Jailbreak Running** and the
line under the progress bar shows `step n/8 - <phase>`.

GoldHEN is by SiSTRo (https://github.com/GoldHEN/), redistributed verbatim
with its notice in `patches/GOLDHEN-NOTICE.txt` and
`patches/GOLDHEN-LICENSES.txt`.

### Fork of upstream: saudid0s/1404hen -> azmoe/1404hen

`azmoe/1404hen` is a GitHub **fork** of the original project
`saudid0s/1404hen`. Its `main` is upstream `52752eb Initial public release`
plus our commits (list them with `git log --oneline upstream/main..main`):
static GitHub Pages port with in-page host + web cache, step-2 safe-exit gate
fix, build stamp + UPDATE / CLEAR CACHE button, GoldHEN v2.4b19 payload
(verified on 14.04 hardware), dark card UI with the "Jailbreak Running" state.
All of them are authored as `azmoe`.

    page      https://azmoe.github.io/1404hen/   (Pages: main / /)
    upstream  https://github.com/saudid0s/1404hen.git

Keeping in sync with upstream (our commits stay on top):

    git remote add upstream https://github.com/saudid0s/1404hen.git   # once
    git fetch upstream
    git rebase upstream/main
    node tools/bump-cache.mjs         # new build id + cache.appcache + sw.js
    git push --force-with-lease origin main

Publishing the same tree on any other GitHub account (no code change - every
path in the page is relative). With `gh` logged in as `<account>`:

    gh api --method POST repos/saudid0s/1404hen/forks \
      -f name=1404hen -F default_branch_only=true
    git remote add fork https://github.com/<account>/1404hen.git
    git push fork main
    gh api --method POST repos/<account>/1404hen/pages \
      -f build_type=legacy -f 'source[branch]=main' -f 'source[path]=/'

The page is then at `https://<account>.github.io/1404hen/`.

### Local preview without Python

    node tools/serve.mjs            # then open http://127.0.0.1:1992/index.html
                                    # self-test: http://127.0.0.1:1992/selftest.html

`tools/serve.mjs` is a plain static server - it deliberately has no `/jb`,
`/jbstat`, `/cmd`, `/result` or `/t` routes, because `host.js` answers those
in-page. `selftest.html` drives the in-page host with a fake console (8-step
happy path, "already done" refusal, preflight NO-PLAN stop, stage-01
NOTHING-fired halt with retries, forced gate failure at step 3) and is what
verified the port (27/27).

### Legacy: Python host

    python serve_1404.py

then open `http://<this-pc>:1992/index.html` on the PS4. `serve_1404.py` is
kept for reference; the page no longer needs it because `host.js` answers the
same routes first.

## Requirements

- A PS4 on firmware **14.04**
- Python 3 (standard library only) on the PC
- PC and console on the same network

## How it works

`chain_afunix.js` is the 14.04 bootstrap, not edited for this project: it
builds the exploit primitive, then long-polls the host for commands and evals
them with that primitive in scope. The host pushes one stage, waits for the
console's answer, and checks it against a gate before sending the next.

On GitHub Pages the host is `host.js` (in the page); locally it can also be
`serve_1404.py`. Both run the same eight stages with the same gates.

| # | step | gate the answer must contain |
|---|------|------------------------------|
| 1 | preflight (read-only planner check) | `PLAN-OK` |
| 2 | kernel chain + `.text` patches | `"JLE":true` and `"bad":0,"sy_call":true` |
| 3 | safe-exit gate | `"safe":true` |
| 4 | HEN loader | `H4 ready` |
| 5 | payload allowlist | `"passed":true` |
| 6 | map RWX + copy | `"spotBad":0` |
| 7 | byte read-back | `"ready":true` |
| 8 | launch | `"started":true` |

**A failed gate stops the run.** The reasoning behind each step, the exact
commands and the operating notes are in [README-1404.md](README-1404.md).

## Status, as recorded in README-1404.md

- The seven execution commands are exactly the ones that succeeded on hardware,
  in the session of 2026-12-05; step 1/8 is the new read-only preflight.
- The **button** itself (this page plus the `/jb` runner) has been exercised
  against a fake console (27/27 checks) and on a real PS4: GoldHEN v2.4b19
  completed the full run on 14.04 on 2026-12-17.
- **One press per boot.** A second run in the same boot cannot work; the
  preflight (step 1/8) now detects that before firing and tells you to cold
  boot. Cold boot between attempts.
- **Do not Refresh and do not go Back** while a run is in progress.
- HEN restarts SceShellUI itself, so the screen blinks and the page closes.
  That is step 7 succeeding, not a crash.

## Repository layout

| path | what it is |
|------|------------|
| `index.html`, `h.html`, `lite.html` | the one-button page (same bytes under three names, minimal styling); loads `host.js`, registers `sw.js` on https |
| `host.js` | in-page static host: XHR shim + the 8-step `/jb` runner, `/jbstat`, `/cmd` long-poll, `/result`, `/t` - replaces the Python server on GitHub Pages |
| `sw.js` | service worker web cache (Cache Storage precache, version bumped by `tools/bump-cache.mjs`) |
| `cache.appcache` | AppCache manifest for old PS4 WebKit (sha256 per entry, bumped by `tools/bump-cache.mjs`) |
| `serve_1404.py` | legacy Python host: static server + the same 8-step runner, kept for reference |
| `tools/bump-cache.mjs` | Node script: re-hash cached files, rewrite `cache.appcache` + `sw.js` version |
| `tools/serve.mjs` | Node static preview server (no virtual routes - `host.js` does that) |
| `tools/preflight-sim.mjs` | Node test: runs `stages/00_preflight.js` against a simulated DMEM device (6 maps -> PLAN-OK / NO-PLAN) without a PS4 |
| `selftest.html` | fake-console test of the in-page host (27 checks: happy path, preflight NO-PLAN, NOTHING-fired retries, gate failure) |
| `.nojekyll` | tells GitHub Pages to serve the directory as-is |
| `chain_afunix.js`, `core.js`, `mem.js`, `int64.js`, `ps4_offsets.js`, `rpc_worker.js`, `payload.bin` | the bootstrap |
| `stages/00_preflight.js` | step 1 - read-only planner check (`PLAN-OK` / `NO-PLAN`) |
| `stages/01_fire_bh.js` | step 2 - kernel chain + `.text` patches |
| `stages/02_hen_def.js` | step 4 - the `H4` loader |
| `patches/hen_1404_v2.bin` | the HEN 2.2.0 blob that `H4.load()` fetches |
| `fw14_patch_kexec_1404.js`, `patches/1404patch.bin` | the kernel patch set ported from 14.02 |
| `hen.bin`, `kpayload.bin` | build outputs of the 14.04 HEN port |

## Verifying the files

[README-1404.md](README-1404.md#contents) lists the size and sha256 of every
file the console runs. The repository stores files byte-for-byte
(`.gitattributes` turns off line-ending conversion), so a checkout on any OS
hashes the same:

    sha256sum chain_afunix.js stages/00_preflight.js stages/01_fire_bh.js stages/02_hen_def.js patches/goldhen_1404.bin

## Documents

| file | subject |
|------|---------|
| [README-1404.md](README-1404.md) | how the button works, the seven gates, hashes, operating notes |

## Before you run the Python server

`serve_1404.py` binds `0.0.0.0:1992`, serves this directory, and evals on the
console whatever is POSTed to `/send`. Run it only on a network you trust.
With `host.js` in front, the `/jb`, `/jbstat`, `/cmd`, `/result` and `/t`
routes are answered in-page and never reach the Python server.

## Credits

- **azmoe** - fork maintainer: [github.com/azmoe/1404hen](https://github.com/azmoe/1404hen)
  and [github.com/azmoe/1404hen-fix](https://github.com/azmoe/1404hen-fix) - static
  GitHub Pages port (in-page host, AppCache/SW cache, build stamp + UPDATE /
  CLEAR CACHE), step-2 safe-exit gate fix, step 1/8 read-only preflight
  (`PLAN-OK` / `NO-PLAN`) + stage-01 NOTHING-fired retries, GoldHEN v2.4b19
  integration (hardware-verified), card UI + full-screen STOP view, and the
  PS4 Pro (CUH-7200 / CUH-7116B, 14.04) DMEM map measurements.
- **saudid0s** - [github.com/saudid0s/1404hen](https://github.com/saudid0s/1404hen) -
  the original 14.04 chain this fork is built on.
- **Mansour** - [x.com/iiMansourrr](https://x.com/iiMansourrr), `mansourr_`
- **SiSTRo** - [ko-fi.com/sistro/shop](https://ko-fi.com/sistro/shop)
- **GoldHEN** - [github.com/GoldHEN](https://github.com/GoldHEN/)
- **Scene-Collective/ps4-hen** - [github.com/Scene-Collective/ps4-hen](https://github.com/Scene-Collective/ps4-hen/tree/main)

And to everyone who stood by me and helped along the way.

## Disclaimer

This repository is published for educational and research purposes.
Research and homebrew on your own console, at your own risk. Kernel patches
can panic the console. Nothing here is affiliated with or endorsed by Sony.
