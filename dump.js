/* knicks-scoreboard dump — the same box score main.js paints, as one JSON
 * object per line (the score line plus the full roster), for jq and friends.
 * CPU is a rate, so each record needs two samples; with --interval it streams
 * a fresh object every N ms.
 *
 *   yeet run github:yeet-src/knicks-scoreboard/dump.js | jq .score
 *   yeet run github:yeet-src/knicks-scoreboard/dump.js -- --interval 1000 | jq -c '.starters[0]'
 */

import { boxScore, rawSample } from "./data.js";

const args = (typeof yeet !== "undefined" && yeet.args) || {};
const INTERVAL = args.interval != null ? Math.max(100, Number(args.interval) | 0) : null;
const GAP = Math.min(INTERVAL ?? 500, 500);

const round1 = (x) => Math.round(x * 10) / 10;

function record(box) {
  const player = (p) => ({
    num: p.pid,
    player: p.name,
    state: p.state,
    pts: round1(p.pts),
    user_pct: round1(p.userPct),
    sys_pct: round1(p.sysPct),
    reb_mb: Math.round(p.rebMb),
    ast: p.ast,
    min_secs: Math.round(p.ageSecs),
  });
  const roster = box.players.slice(0, 10).map(player);
  return {
    quarter: box.clock.quarter,
    clock: `${String(box.clock.mins).padStart(2, "0")}:${String(box.clock.secs).padStart(2, "0")}`,
    uptime_secs: Math.round(box.uptimeSecs),
    cores: box.ncores,
    score: { knicks: box.knicks, opponent: box.opponent },
    iowait_pct: round1(box.iowaitPct),
    load: box.load,
    starters: roster.slice(0, 5),
    bench: roster.slice(5, 10),
  };
}

async function emit(prev) {
  const cur = await rawSample();
  console.log(JSON.stringify(record(boxScore(prev, cur))));
  return cur;
}

let prev = await rawSample();
await new Promise((r) => setTimeout(r, GAP));
prev = await emit(prev);

if (INTERVAL != null) {
  setInterval(async () => {
    try {
      prev = await emit(prev);
    } catch {
      /* Keep the last good sample and try again on the next tick. */
    }
  }, INTERVAL);
  await new Promise(() => {});
}
