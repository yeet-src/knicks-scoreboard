/* knicks-scoreboard data layer — turns two sysgraph snapshots into a
 * basketball box score. CPU is a rate, not a level, so every number here is
 * a delta between consecutive samples: per-process user/system ticks and the
 * kernel's iowait counter, normalized to "percent of one core" (100 = one
 * core pegged, so a 16-core box tops out near 1600). main.js and dump.js
 * share this; nothing here knows about colors or columns. */

const QUERY = `{
  host { uptime { uptime } ticks_per_second }
  load_average { one five fifteen }
  cpu { num_cores }
  kernel_stats { total { iowait_ms } }
  procs {
    pid
    stat { comm utime stime starttime num_threads rss_bytes state }
  }
}`;

const BYTES_PER_MB = 1024 * 1024;

/* One graph round-trip, flattened to the raw counters we diff. `tsMs` is the
 * wall clock at sample time — the denominator for every rate below. */
export async function rawSample() {
  const res = await yeet.graph.query(QUERY);
  const d = (res && res.data) || {};
  const clkTck = d.host?.ticks_per_second || 100;

  const procs = [];
  for (const p of d.procs || []) {
    const s = p.stat;
    if (!s) continue;
    procs.push({
      pid: p.pid,
      comm: s.comm || "?",
      state: s.state || "?",
      utime: s.utime || 0,
      stime: s.stime || 0,
      starttime: s.starttime || 0,
      threads: s.num_threads || 0,
      rssBytes: s.rss_bytes || 0,
    });
  }

  return {
    tsMs: Date.now(),
    uptimeSecs: d.host?.uptime?.uptime ?? 0,
    clkTck,
    ncores: d.cpu?.num_cores ?? 0,
    load: {
      one: d.load_average?.one ?? null,
      five: d.load_average?.five ?? null,
      fifteen: d.load_average?.fifteen ?? null,
    },
    iowaitMs: d.kernel_stats?.total?.iowait_ms ?? 0,
    procs,
  };
}

const clampPos = (x) => (x > 0 && Number.isFinite(x) ? x : 0);

/* Ticks scheduled over `elapsedS` seconds, as percent of a single core. */
const tickPct = (dTicks, clkTck, elapsedS) =>
  clampPos((dTicks / clkTck / elapsedS) * 100);

const QUARTER_SECS = 12 * 60;
const GAME_SECS = 4 * QUARTER_SECS;

/* A monotonic 48-minute game derived from uptime: the clock counts down
 * 12:00→00:00 within each quarter and rolls Q1→Q4→Q1. Never negative,
 * never NaN — `uptime % GAME_SECS` is always in [0, GAME_SECS). */
export function gameClock(uptimeSecs) {
  const g = Math.floor(clampPos(uptimeSecs)) % GAME_SECS;
  const quarter = Math.floor(g / QUARTER_SECS) + 1;
  const remaining = QUARTER_SECS - (g % QUARTER_SECS);
  return {
    quarter,
    mins: Math.floor(remaining / 60),
    secs: remaining % 60,
  };
}

/* Build the box score from two raw samples. A process is matched across
 * samples by (pid, starttime) so a recycled PID can't inherit a predecessor's
 * counters and spike a bogus rate. The team line is summed from the very same
 * per-process deltas, so KNICKS + OPPONENT always reconciles with the players
 * (within rounding, plus unattributable iowait folded into the opponent). */
export function boxScore(prev, cur) {
  const elapsedS = prev ? (cur.tsMs - prev.tsMs) / 1000 : 0;
  const live = elapsedS > 0.02;

  const before = new Map();
  if (prev) for (const p of prev.procs) before.set(`${p.pid}:${p.starttime}`, p);

  let knicks = 0;
  let opponent = 0;
  const players = [];

  for (const p of cur.procs) {
    const old = live ? before.get(`${p.pid}:${p.starttime}`) : null;
    const userPct = old ? tickPct(p.utime - old.utime, cur.clkTck, elapsedS) : 0;
    const sysPct = old ? tickPct(p.stime - old.stime, cur.clkTck, elapsedS) : 0;
    knicks += userPct;
    opponent += sysPct;

    const ageSecs = clampPos(cur.uptimeSecs - p.starttime / cur.clkTck);
    players.push({
      pid: p.pid,
      name: p.comm,
      state: p.state,
      pts: userPct + sysPct,
      userPct,
      sysPct,
      rebMb: p.rssBytes / BYTES_PER_MB,
      ast: p.threads,
      ageSecs,
    });
  }

  const iowaitPct = prev ? clampPos((cur.iowaitMs - prev.iowaitMs) / (elapsedS * 10)) : 0;
  opponent += iowaitPct;

  players.sort((a, b) => b.pts - a.pts || a.pid - b.pid);

  return {
    live,
    uptimeSecs: cur.uptimeSecs,
    ncores: cur.ncores,
    load: cur.load,
    clock: gameClock(cur.uptimeSecs),
    knicks: Math.round(knicks),
    opponent: Math.round(opponent),
    iowaitPct,
    players,
  };
}

export const SORT_KEYS = {
  pts: (a, b) => b.pts - a.pts || a.pid - b.pid,
  reb: (a, b) => b.rebMb - a.rebMb || a.pid - b.pid,
  ast: (a, b) => b.ast - a.ast || a.pid - b.pid,
};
