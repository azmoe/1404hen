# FW 14.04 - one-button HEN

Press **JB** on the console. That is the whole operating procedure.

    python serve_1404.py

then on the PS4 browser open `http://<this-pc>:1992/index.html`, wait for the
button to say **JB**, and press it.

`--port N` runs it beside `serve_zrm.py` instead of fighting it for 1992.

The same page is published as a static site with no Python at all:
https://azmoe.github.io/1404hen-fix/ (branch `fix/step1-preflight`, repo
`azmoe/1404hen-fix`; the original `main` site is
https://azmoe.github.io/1404hen/).

## What the button actually does

The seven execution commands are the session of **2026-12-05** turned into a
button, in the same order, with the same gates, and the gate text is checked
against **the console's own answer** rather than assumed from the absence of
an error. Step 1 is a read-only preflight added in the `fix/step1-preflight`
branch (see below).

| # | step | sent | gate the answer must contain |
|---|------|------|------------------------------|
| 1 | preflight (read-only) | `stages/00_preflight.js` | `PLAN-OK` |
| 2 | kernel chain + .text patches | `stages/01_fire_bh.js` | `"JLE":true` and `"bad":0,"sy_call":true` |
| 3 | safe-exit gate | a one-line read of `window.__SR_SAFE` | `"safe":true` |
| 4 | HEN loader | `stages/02_hen_def.js` | `H4 ready` |
| 5 | payload allowlist | `H4.load()` | `"passed":true` |
| 6 | map RWX + copy | `H4.mapit()` | `"spotBad":0` |
| 7 | byte read-back | `H4.check()` | `"ready":true` |
| 8 | launch | `H4.go('LAUNCH')` | `"started":true` |

**A failed gate stops the run.** Verified by injection, not by reading the
code: forcing step 3 (safe-exit) to answer wrong leaves the transcript at

    step 3 (safe-exit gate): the console's answer does not contain '"safe":true'
    -- stopping before the next step

and steps 4-8 are never sent, so the loader is never even defined. The happy
path was verified the same way: all 8 gates present, `JB-DONE`, and a second
press refused with `already done`.

## Step 1/8 - the preflight, and the "NOTHING fired" failure

Stage 01 plans its kernel-heap window from the DMEM free map of **this boot**.
When the console was already used or jailbroken in the same boot (one fire per
boot: the previous fire's pools are kept open on purpose), that map is
fragmented and stage 01 halts in its planning assertions with

    assertion failed -- NOTHING fired, no pool opened

before opening any pool or writing any bit. The console is unchanged, but on a
TV the message is cryptic and the only cure is a full power-off.

`stages/00_preflight.js` runs the **same** planning search first, read-only:

- scans the libkernel veneers for open(5) / close(6) / ioctl(54);
- opens `/dev/dmem0` and enumerates the free runs by bisection
  (`0xC0208016` returns the LARGEST free run in a range);
- bisects the gate region (pa hi `0x26..0x50`) into **every** free run (not
  just the largest one the ioctl returns) and derives `Q_LO..Q_HI` over the
  full structural window `0x41..0x7F`: a q is feasible when its Jgate window
  `[idxA*64+1, idxA*64+53]` touches any gate run;
- walks the four sweep plans and the `(q, bit-offset, ORD0)` + gate-block
  search exactly as stage 01 does, including its live `jFree()` checks;
- closes `/dev/dmem0` and answers `PLAN-OK`, `NO-PLAN` (with the failing
  assertion names and the free-run list) or `PREFLIGHT-FAIL` (veneer/open
  problem).

It never imports, releases, mmaps or writes: only the free-run query ioctl is
issued, so it is safe on any boot. If the verdict is not `PLAN-OK` the run
stops at step 1 with `Nothing was fired. Fully power off the PS4 (cold boot -
not Rest Mode), wait 10 s, boot it, open this page and press JB once.` and
stage 01 is never sent. If stage 01 still halts with `NOTHING fired`, the
runner retries it up to 2 times (nothing was written) and then reports the same
cold-boot instruction.

### PS4 Pro (CUH-7200, 14.04) cold-boot answer

The first live preflight on a cold-booted PS4 Pro answered `NO-PLAN`:

    free_runs: ["0x43+29", "0x1ae0+2656"]
    gate_region: first_free 0x60000, nblk 704, last_free 0x602bf, Q_LO 0x41, Q_HI 0x4b
    plan_tries: 256/345, 128/215, 64/150, 32/118 all fits:false

The Pro's low free map has nothing in `0x1040..0x12FF` (the window the old
`Q_HI=0x4B` allowed); its only usable Z qword is `0x1AE0` (q=0x6B). That q
needs a gate block at `0x60A81..0x60AB5`, which lies outside the single gate
run `0x60000+704` the query returned - other free runs in the gate region were
never enumerated. So the planner in both `stages/00_preflight.js` and
`stages/01_fire_bh.js` now bisects the whole gate region into every free run
and accepts q in `0x41..0x7F` when its Jgate window touches any gate run
(live `jFree()` still confirms). On the Pro's low map the plan becomes
`q=0x6b Z=0x1ae0 ORD0=0x23e7 NEED=345` as soon as such a gate run exists; the
simulator (`tools/preflight-sim.mjs`, 9/9) covers both outcomes.

Second Pro run, widened planner (build `fw1404-463c98871be3`), cold boot:
`free_runs ["0x43+29","0x1ae0+2656"]`, `gate_runs ["0x60000+704"]` (only one run
in the whole pa hi `0x26..0x50` region), `q_window "0x41..0x4b"`, `failed
[f1_window .. f7_any_gate]`, `plan null`. So the Pro's gate region has nothing
free at `0x602C0..0x60FFF`, and its low blocks `0x1040..0x12FF` are occupied:
with this heap geometry no q fits (`q 0x41..0x4B` needs Z in `0x1040..0x12FF`;
`q 0x6B..0x7F`, which the `0x1AE0+2656` run would allow, needs a free gate
block at `0x60A81..0x60FF5`). The preflight stops before firing; the console is
untouched. One thing left to try on the Pro: set Video Output Resolution to
**1080p** (a 4K framebuffer/compositor uses far more DMEM - the Pro has ~107 MiB
in use at cold boot vs ~58 MiB on the base console), cold boot and re-run; the
answer's `free_runs` / `gate_runs` show whether that frees the needed blocks.
If it does not, the Pro needs a re-derived heap geometry, not a planner tweak.
Two cheap map-shaping experiments were tried on the Pro, both after a cold
boot with the same URL rules: video output **1080p** (HDR / Deep Color Output
off) and minimal styling on the main page (`index.html` = `h.html` =
`lite.html`, no gradients, shadows or animations, so the browser compositor's
GPU footprint is as small as possible).
Result for 1080p (build `fw1404-1564a0b78fe4`): the preflight answer is
byte-for-byte the same map (`free_runs ["0x43+29","0x1ae0+2656"]`,
`gate_runs ["0x60000+704"]`, `q_window "0x41..0x4b"`, same `failed`), so the
Pro's used DMEM is not display-resolution dependent. The minimal-styling page is the last
cheap test; if it also leaves the map unchanged, this chain cannot be planned
on a CUH-7200 / 14.04 boot and a Pro-specific heap geometry would have to be
re-derived on Pro hardware.

Three Pro models (CUH-7200, CUH-7116B, CUH-7115B) all answered `NO-PLAN` with
the identical map on builds `fw1404-463c98871be3`, `fw1404-57dc351a0a36` and
`fw1404-e0f21203685e` - the Pro boot DMEM layout is consistent across
CUH-71xx and CUH-72xx, so per-unit variation looks unlikely.

**Pro support is map-dependent, not model-dependent.** The tested Pro's gate
run (`0x60000+704`) already covers `Jg 0x60001..0x602B5` for q `0x41..0x4B`,
and ORD0 fits in `0x1ae0+2656`; the only blocker on that unit is that its low
run starts at `0x1ae0` instead of covering `0x1040..0x12FF`. A Pro whose boot
map has a free run over `0x1040..0x12FF` fits the existing plan unchanged
(simulator case G4: `q=0x41 Z=0x1043 ORD0=0x1ae0 NEED=345`), which is
consistent with reports of some Pro owners succeeding while others do not. The
preflight is the per-unit test: `PLAN-OK` -> the 8 steps run; `NO-PLAN` -> that
boot's map does not fit. A Pro owner who gets `PLAN-OK` (or a Reddit Pro
success) can help by sending the preflight answer (`free_runs` / `gate_runs`).

First 655-gate test build on the Pro (build `fw1404-d14a834ac74a`, cold boot):
step 1/8 preflight passed (`PLAN-OK`), step 2/8 started and the PS4 then showed
its system dialog **"There is not enough free system memory."**; the page (and
its log) was gone, so the last checkpoint was not visible. The next build
(`fw1404-1e07113eddac`) mirrors every checkpoint to `localStorage` and shows the
saved tail after reopening the page (`previous run log (N checkpoints)`), shows
the last checkpoint tag live in the status line, and accepts the Pro block
order in the gate verdict (lanes 0/1 = forged block Z+1 / prime block Z+9 when
ORD0 > Z).

### Second Pro test (build `fw1404-1e07113eddac`): the 655 gate call is the trigger

The persisted checkpoint log survived the system dialog and shows exactly where
the run stopped: step 1/8 preflight `PLAN-OK` (q=0x6b Z=0x1ae0 idxA=0x182a
ORD0=0x23e7 gates 1/1), then AA1..AA14 in ~2 s: BOOT, OPTIONAL, MAP, MAP-OK
(2 runs, 2685 blocks, largest 2656, lowest 0x43+29), GATE-REGION, PLAN-OK,
NEIGHBOURHOOD (44 pools, fd 10..53), PAIR 1 forward, POOLS (A=54 V=55 W=56),
PRIMED (V `0x0,0x1,0x0,0x0`), MMAP-SMALL (A `0x200000` at `0x207c0000`),
A-654 (`len 0x20000`), A-READY (marker `0xa0de0001` at `Ava+0x400`),
**AA14-GATE655** (`desc 0x10060aa1 idx 0x182a bit 33 -> A+0x143c8 = V+0x3c8`).
Nothing arrived after AA14, so the PS4 system dialog appeared during the gate
step itself: the `655` descriptor call on pool A (or the readback/counter read
right after it).

The gate is now an **in-bounds import** of one free block from a measured run
into A: the kernel writes that block's bitmap bit inside A's own bitmap B
(`A+0x8278+(blk>>6)*8`, inside A's `0x10480` object) and moves A's freeB by
one - the same counter change the old gate import made - with no OOB write and
no 655 syscall before the proven triple phase. On the base console the old
gate bit was never consumed by V's 654 anyway (ORD0 blocks sit below q there),
so V's 654 still maps V's own blocks. The lane check accepts the Pro block
order (prime/forged blocks first when ORD0 > Z). Build
`fw1404-92ac19853219`.

The `fix/step1-preflight` branch is published as its own Pages site:
https://azmoe.github.io/1404hen-fix/ (repo `azmoe/1404hen-fix`, default branch
`main`, Pages: `main` / `/`). Its build id is `fw1404-92ac19853219`.

## Why it is wired through the server and not into the bootstrap

`chain_afunix.js` here is the **byte-identical** copy that ran the 14.04 chain
on hardware. It long-polls `GET /cmd`, evals what it gets with the exploit
primitive in scope, and POSTs the answer to `/result` - and `/cmd` already
refuses to hand out a second command while one is in flight. So a run is just
"push a stage, wait for its result, check its gate, push the next", which the
server does in `jb_thread()`.

The 14.02 package did this differently: its `chain_afunix.js` carries a
`window.__RUN` hook that fetches `/auto1400.js`. **That hook does not exist in
the 14.04 bootstrap**, and the standing rule here is *never reimplement the
bootstrap*. Driving it from the server needs no edit to it at all.

The button arms only once `GET /jbstat` reports `page_alive` - i.e. once the
console's own REPL is long-polling `/cmd`. Arming on anything else would queue
work that nothing is listening for.

## Step 1, the part that was hard

The post-HEN panic `failed to free DMEM: 2` is fixed by **two bytes** in
kernel `.text`, carried as the 25th entry of the kexec patch table:

    rva 0x427df0   (VA 0xffffffff82627df0)
      stock : 0f 8e 2d 01 00 00    jle  82627F23
      patch : 90 e9 2d 01 00 00    nop ; jmp 82627F23

The displacement is untouched: a `jcc rel32` is 6 bytes and a `jmp rel32` is
5, so a `90` in front leaves the jump ending at the same address the `jcc` did
and it resolves to the same target. Taking it unconditionally skips **only**
the blockpool destructor's DMEM release walk - `82627F23` onward is still the
complete teardown (`mtx_lock`, `LIST_REMOVE` with both sanity checks,
`dec dword_FFFFFFFF844CD270[idx]`, `mtx_unlock`, `free(pool)`). Cost: DMEM
blocks leak until reboot.

If that patch ever fails to verify, step 1 falls back to pinning `f_count` at
`struct file + 0x28` on each open pool, which needs no page-table walk because
`struct file` is a UMA object. Offsets are measured from `finit` (`822C5680`)
and `blockpool_create` (`82628050`), not assumed.

## Contents

| file | bytes | sha256 (first 16) | origin |
|------|-------|-------------------|--------|
| `index.html` / `h.html` | 16230 | `86c58836dfe045fe` | new; ES5 only; dark card UI (tag, title, big JB button that reads **Jailbreak Running** while the chain runs, progress rail, status/diag box, `build fw1404-<hash>` + **UPDATE / CLEAR CACHE** button); loads `host.js?v=<build>`, `manifest="cache.appcache"`, registers `sw.js` on https |
| `host.js` | (branch) | see `cache.appcache` | in-page static host: XHR shim + 8-step runner (preflight + 7), step-1 cold-boot message, stage-01 NOTHING-fired retries, `/jbstat`, `/cmd`, `/result`, `/t` |
| `chain_afunix.js` | 1239689 | `6382c9490bea8a58` | verbatim from `zrm`, ran on 14.04 |
| `int64.js` | 2787 | `a79a3334a3f2c75b` | verbatim |
| `mem.js` | 28202 | `4a1b688e8061372b` | verbatim |
| `rpc_worker.js` | 6534 | `b3b0e3ee54284764` | verbatim |
| `stages/00_preflight.js` | (branch) | see `cache.appcache` | new; read-only planner check (step 1/8), same search as stage 01 (gate region fully bisected, q 0x41..0x7F), gate `PLAN-OK` |
| `stages/01_fire_bh.js` | (branch) | see `cache.appcache` | fire BH, as it ran; planner widened: every gate-region free run, q 0x41..0x7F (rest of the file unchanged) |
| `stages/02_hen_def.js` | 13816 | `204a2edf88861d86` | the H4 loader, GoldHEN v2.4b19 only (14 measured gates) |
| `patches/hen_1404_v2.bin` | 574464 | `15bcd0bb546e2164` | the HEN 2.2.0 blob; kept from upstream, no longer loaded or cached |
| `patches/goldhen_1404.bin` | 324984 | `7d5985ae6ffd22d6` | GoldHEN v2.4b19 `goldhen.bin` by SiSTRo, verbatim; 14.04 dispatch arms at 0x21b2 / 0x24a5; completed the 7-step run on 14.04 hardware on 2026-12-17 |
| `serve_1404.py` | (branch) | see `cache.appcache` | `serve_zrm.py` + `/jb` + `/jbstat`; same 8 stages, retries and messages as `host.js` |

The page, the loader and the server were edited after this table was first
written; the rows above were re-measured on 2026-12-16. `chain_afunix.js`,
`core.js`, `mem.js`, `int64.js`, `rpc_worker.js`, `stages/01_fire_bh.js`, the
HEN blob and the GoldHEN blob are byte-identical to the hashes above (they
are also listed in `cache.appcache`). `stages/02_hen_def.js` is the one
behaviour change: `H4.load()` now loads only GoldHEN v2.4b19 (14 measured
gates); `patches/hen_1404_v2.bin` is no longer loaded or cached.

The blob's full sha256 is
`15bcd0bb546e2164e2640bcded2fa8835d4f769b5043288c9636bc7ec37210fe`, and
`H4.load()` refuses to proceed unless its own 16 structural gates pass on it.

## Operating notes, learned the hard way

- **One press per boot.** A second run in the same boot cannot work: the cred
  gate sees a cred it does not recognise and takes the no-write branch, and
  the kexec stage sees the kernel already patched. Cold boot between attempts.
  On the `fix/step1-preflight` branch the preflight (step 1/8) detects the
  fragmented map before firing and tells you to cold boot.
- **Do not Refresh and do not go Back.** Reloading a page that is driving the
  exploit kills it.
- HEN restarts SceShellUI itself, so the screen blinks and this page closes.
  That is step 7 succeeding, not a crash.
- Nothing on the console is deleted: `/data/hen`, `hen.ini`, plugins and
  settings are left as they are.
- The run leaks DMEM blocks and some VA until reboot. Harmless in a HEN
  session.
- GoldHEN v2.4b19 is the only payload now and it completed the 7-step run on
  14.04 hardware on 2026-12-17 (user-verified). The HEN 2.2.0 blob is kept
  from upstream but is no longer loaded or cached.

## What is NOT claimed here

- GoldHEN v2.4b19 ran through the main site on 14.04 hardware on 2026-12-17
  (7/7 steps, user-verified). The fake-console selftest (27/27 on the fix
  branch) covers the in-page host paths: 8-step happy path, "already done"
  refusal, preflight NO-PLAN stop at step 1, stage-01 NOTHING-fired halt with
  2 retries, forced gate failure at step 3.
- The preflight's planner port is verified against a simulated DMEM device
  (fresh boot, the measured 4-run map, the held-region map, and the PS4 Pro
  low map with a gate run covering q=0x6B -> `PLAN-OK`; heavy fragmentation,
  no free runs, failed gate query, the Pro low map without such a gate run ->
  `NO-PLAN`) and syntax-checked; on hardware it has been run on a cold-booted
  PS4 Pro (which answered `NO-PLAN` with the old single-run gate window), not
  yet with the widened planner.
- The seven execution commands are the ones that succeeded in the 2026-12-05
  session; step 3's gate is `"safe":true` (hardware answer `{"safe":true,
  "verdict":"NO-WINDOW"}`).
- PS4 Pro CUH-7200 / 14.04: three cold-boot preflights (old single-run gate
  window, widened planner, widened planner at 1080p output) all answered
  `NO-PLAN` with the identical map: `free_runs ["0x43+29","0x1ae0+2656"]`,
  `gate_runs ["0x60000+704"]`, `q_window "0x41..0x4b"`. The Pro's boot DMEM
  map has no free gate block for q 0x6B..0x7F and no free low blocks for
  q 0x41..0x4B; 1080p did not move it. `lite.html` is the remaining cheap
  test; otherwise a Pro-specific heap geometry is needed. Nothing was fired on
  the Pro in any run.

## Pro result of build fw1404-92ac19853219: no dialog, stage 01 ran to the end, gate did not plant the forged bit (build fw1404-27a0ea6d6b15)
- Tester photo (CUH-7115B): step 2/8 host error "the console's answer does not contain ['"JLE":true', '"bad":0,"sy_call":true'] -- answer: {…}". No PS4 system dialog: the 655 gate is gone. The answer is stage 01's full result `r` (no `NOTHING fired`, so no retry): runs 0x43+29 and 0x1ae0+2656, plan q=0x6b Z=0x1ae0 idxA=0x182a ORD0=0x23e7 NEED=345; `E_gate_region.gate_mode` still reads "655" (stale label in that build).
- Cause (by construction): on Pro the old gate block 0x60004 is occupied, so the in-bounds import (0x43 into A) wrote the bit at A+0x8280 = A's own bitmap B -- nothing V's 654 consumes (ORD0 sits above q, V maps ORD0 blocks only). The JSON in the photo is truncated, so the `why` line and lanes are not visible.
- Change (stages/01_fire_bh.js): old gate import first when its block is free (base console: byte-identical to the proven 8/8 gate), else in-bounds import. Records `gate_tag/gate_blk/gate_off/gate_voff/gate_dst/gate_on_gate_leaf/gate_q_before/after/gate_bit_set`, `lanes_final`, `row.why`, and `F_NOTPATCHED` (gate passed on pair N | gate FAILED (n pairs; last why), triple …, no kernel patch).
- Verified: preflight-sim ALL PASS, `node --check` OK; fake-console harness on both maps picks the right tag (base `old`, Pro `in-bounds`) and the checkpoint text matches. Harness bit-visibility artifact unresolved (harmless; the stage read path was confirmed coherent in a standalone view read). Build fw1404-27a0ea6d6b15, pushed to azmoe/1404hen fix/step1-preflight and azmoe/1404hen-fix main, live verified.

## Pro run of 27a0ea6d6b15: in-bounds gate chosen, GATE=false, safe exit; saved log fix (build fw1404-7e706e2ef362)
- Tester photo: AA14-GATE-IMPORT `gate=in-bounds import block 0x43 ... A's own bitmap B`, AA15-GATE-DONE ok, AA19-GATE-VERDICT pair 1 lanes none forged_seen=false GATE=false why "gate import rc 0 but no bit changed at A's own bitmap B (last 0x0,0x0)" lanes0 all 0; AA28-END, exit SAFE, 44/44 pools closed. Old gate block 0x60004 is occupied on this Pro ("only appears from the 16th to AA28").
- Meaning: with the 0x14000 A/V/W spacing no measured free Pro block aliases into V's bitmap A; gate cannot pass on this boot geometry. Next path: scan every free block for a V alias (diagnostic, no patch).
- host.js: saved log (localStorage) now caps at 160 lines / 20000 chars instead of 80 lines (24-char AA tag padding x 80 pushed AA1..AA15 out), and a new run no longer wipes the old log until its first AA line arrives.
