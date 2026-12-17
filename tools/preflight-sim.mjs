#!/usr/bin/env node
/* tools/preflight-sim.mjs - test stages/00_preflight.js against a SIMULATED
 * DMEM device, without a PS4. Node only.
 *
 *   node tools/preflight-sim.mjs
 *
 * The preflight is the read-only step 1/8: it runs the same planner search as
 * stages/01_fire_bh.js against this boot's DMEM free map and answers
 * PLAN-OK / NO-PLAN / PREFLIGHT-FAIL. This script fakes the handful of
 * primitives it uses (libkernelBase.add32, off.k__error, callAddr, alloc,
 * int64, p.read1/4/8) over a fake /dev/dmem0 whose free runs are given per
 * case, then checks the verdict:
 *
 *   A fresh boot (one big low run + the gate run)            -> PLAN-OK
 *   B the measured 4-run map from the stage-01 comments      -> PLAN-OK
 *   C the held-region map from eight fires in one boot       -> PLAN-OK
 *   D heavy fragmentation (no 12-block run in q window)      -> NO-PLAN
 *   E gate-region query fails and no free gate block         -> NO-PLAN
 *   F no free runs at all                                    -> NO-PLAN
 *   G1 PS4 Pro CUH-7200 low map ["0x43+29","0x1ae0+2656"] plus a second
 *      gate run (0x60a90+64) that hosts q=0x6B's Jgate       -> PLAN-OK
 *   G2 same low map, gate region with only 0x60000+704       -> NO-PLAN
 *   G3 same low map, gate run exactly 0x60a81+53             -> PLAN-OK
 *
 * It also asserts that every case opens /dev/dmem0 exactly once and closes it
 * exactly once (the preflight must never leak the fd) and that the only ioctl
 * it ever issues is the free-run query 0xC0208016.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(ROOT, "stages", "00_preflight.js"), "utf8");
const BASE = 0x100000;

function makeEnv(runs, opts = {}) {
  const R = runs.map(([b, n]) => ({ b, n }));
  const allocs = [];
  function alloc(sz) {
    const off = BASE + (allocs.length + 1) * 0x1000;
    const u8 = new Uint8Array(sz);
    const o = { off, u8, dv: new DataView(u8.buffer), addr: off };
    allocs.push(o);
    return o;
  }
  function bufAt(addr) {
    const b = allocs.find((x) => addr >= x.off && addr < x.off + x.u8.length);
    if (!b) throw new Error("bad pointer " + addr);
    return { b, o: addr - b.off };
  }
  const st = { opens: 0, closes: 0, ioctls: 0, badIoctl: 0 };
  function rawCall(fn, a, b, c) {
    switch (fn._fn) {
      case 5: { /* open */
        const { b: B, o } = bufAt(a);
        let s = "", i = o;
        while (B.u8[i]) s += String.fromCharCode(B.u8[i++]);
        st.opens++;
        return s === "/dev/dmem0" ? 7 : -1;
      }
      case 6: st.closes++; return 0;
      case 54: { /* ioctl 0xC0208016: largest free run in [start, end) */
        if (b !== 0xC0208016) { st.badIoctl++; return -1; }
        const { b: B, o } = bufAt(c);
        const dv = B.dv;
        const sLo = dv.getUint32(o, true), sHi = dv.getUint32(o + 4, true);
        const eLo = dv.getUint32(o + 8, true), eHi = dv.getUint32(o + 12, true);
        const s = (sHi - 0x20) * 65536 + (sLo >>> 16);
        const en = (eHi - 0x20) * 65536 + (eLo >>> 16);
        st.ioctls++;
        if (opts.gateFails && sHi >= 0x26 && eHi === 0x50) return -1;
        let best = null;
        for (const r of R) {
          const lo = Math.max(r.b, s), hi = Math.min(r.b + r.n, en);
          if (hi - lo <= 0) continue;
          if (!best || (hi - lo) > best.n) best = { b: lo, n: hi - lo };
        }
        if (!best) return -1;
        dv.setUint32(o, ((best.b & 0xFFFF) << 16) >>> 0, true);
        dv.setUint32(o + 4, (0x20 + (best.b >>> 16)) >>> 0, true);
        const bytes = best.n * 0x10000;
        dv.setUint32(o + 0x18, (bytes & 0xFFFFFFFF) >>> 0, true);
        dv.setUint32(o + 0x1c, Math.floor(bytes / 0x100000000) >>> 0, true);
        return 0;
      }
      case 0x2001: return BASE + 0xF000;   /* k__error pointer */
      default: throw new Error("unexpected call " + fn._fn);
    }
  }
  function callAddr(fn, a, b, c) {
    const v = rawCall(fn, a, b, c);
    return { i32: v, lo: 0, hi: 0 };
  }
  const VEN = { 0x10000: 5, 0x10008: 6, 0x10010: 54, 0x2001: 0x2001 };
  function node(rva) {
    return { _rva: rva, _fn: VEN[rva] || 0, add32(n) { return node(rva + n); } };
  }
  const libkernelBase = { add32(rva) { return node(rva >>> 0); } };
  const p = {
    read8(a) {
      const fn = VEN[a._rva];
      if (fn === undefined) return { low: 0, hi: 0 };
      const low = (0x00c0c748 | ((fn & 0xFF) << 24)) >>> 0;
      const hi = (((fn >>> 8) & 0x00ffffff) | (0x49 << 24)) >>> 0;
      return { low, hi };
    },
    read1(a) {
      for (const rva of [0x10000, 0x10008, 0x10010]) {
        if (a._rva === rva + 12) return 0x72;
        if (a._rva === rva + 13) return 0x01;
        if (a._rva === rva + 14) return 0xc3;
      }
      return 0;
    },
    read4() { return 0; }
  };
  function int64(lo, hi) { this.lo = lo; this.hi = hi; }
  return { env: { libkernelBase, off: { k__error: 0x2001 }, callAddr, alloc, int64, p }, st };
}

function run(label, runs, opts, expect) {
  const { env, st } = makeEnv(runs, opts);
  const fn = new Function("libkernelBase", "off", "callAddr", "alloc", "int64", "p",
    "return (\n" + src + "\n);");
  let r;
  try { r = fn(env.libkernelBase, env.off, env.callAddr, env.alloc, env.int64, env.p); }
  catch (e) { console.log("FAIL", label, "threw:", e.stack); return false; }
  const ok = r.verdict === expect && st.opens === 1 && st.closes === 1 && st.badIoctl === 0;
  console.log((ok ? "PASS" : "FAIL"), label, "->", r.verdict,
    "failed=[" + (r.failed || []).join(",") + "]",
    r.plan ? ("q=" + r.plan.q + " Z=" + r.plan.Z + " ORD0=" + r.plan.ORD0 + " NEED=" + r.plan.NEED) : "",
    "| free_runs", JSON.stringify(r.free_runs),
    "| ioctls", st.ioctls, "opens", st.opens, "closes", st.closes);
  if (!ok) console.log(JSON.stringify(r, null, 1).slice(0, 1200));
  return ok;
}

let all = true;
all = run("A fresh boot (1632-run + gate 702)", [[0xea0, 1632], [0x60002, 702]], {}, "PLAN-OK") && all;
all = run("B measured 4-run map", [[0xea0, 416], [0x1043, 6], [0x104a, 54], [0x12fb, 517], [0x60002, 702]], {}, "PLAN-OK") && all;
all = run("C held 0x1074..0x1468 (eight fires)", [[0xea0, 468], [0x1469, 151], [0x60002, 702]], {}, "PLAN-OK") && all;
all = run("D heavy fragmentation", [[0xea0, 60], [0x1500, 50], [0x60002, 702]], {}, "NO-PLAN") && all;
all = run("E gate query fails, no free gate block", [[0xea0, 1632]], { gateFails: true }, "NO-PLAN") && all;
all = run("F no free runs", [[0x60002, 702]], {}, "NO-PLAN") && all;
/* PS4 Pro CUH-7200 / 14.04, cold boot, from the live preflight answer:
   free_runs ["0x43+29","0x1ae0+2656"], gate region largest run 0x60000+704. */
all = run("G1 PS4 Pro low map + gate run covering q=0x6B (0x60a90+64)",
  [[0x43, 29], [0x1ae0, 2656], [0x60000, 704], [0x60a90, 64]], {}, "PLAN-OK") && all;
all = run("G2 PS4 Pro low map, gate region only 0x60000+704",
  [[0x43, 29], [0x1ae0, 2656], [0x60000, 704]], {}, "NO-PLAN") && all;
all = run("G3 PS4 Pro low map + exact gate run 0x60a81+53",
  [[0x43, 29], [0x1ae0, 2656], [0x60000, 704], [0x60a81, 53]], {}, "PLAN-OK") && all;
/* A Pro whose boot low run happens to cover the 0x1040..0x12FF window fits the
   EXISTING plan: the Pro's gate run 0x60000+704 already covers Jg 0x60001..0x602B5
   for q 0x41..0x4B, and ORD0 comes from the 0x1ae0+2656 run. */
all = run("G4 PS4 Pro gate run + low run covering 0x1043..0x12FF",
  [[0x43, 29], [0x1043, 700], [0x1ae0, 2656], [0x60000, 704]], {}, "PLAN-OK") && all;
console.log(all ? "ALL PASS" : "SOME FAILED");
process.exit(all ? 0 : 1);
