/* knicks-scoreboard — a live Linux system monitor wearing a Madison Square
 * Garden scoreboard. The headline "score" is CPU split into user time
 * (KNICKS) versus system + iowait (the OPPONENT); the box score is the top
 * processes as players, with PTS = CPU%, REB = resident MB, AST = threads,
 * MIN = process age. The game clock is the host's uptime folded into four
 * quarters. It's telemetry in basketball drag — there is no live NBA data
 * here, and no network access to fetch any.
 *
 *   yeet run github:yeet-src/knicks-scoreboard
 *   yeet run github:yeet-src/knicks-scoreboard -- --sort reb
 *   yeet run github:yeet-src/knicks-scoreboard -- --once | cat
 *
 * Flags:
 *   --sort pts|reb|ast   box-score order (default pts)
 *   --interval N         refresh period in ms (default 1000)
 *   --secs N             exit cleanly after N seconds (default: until Ctrl-C)
 *   --once               print one snapshot and exit (pipe-safe)
 */

import { boxScore, rawSample, SORT_KEYS } from "./data.js";

const args = (typeof yeet !== "undefined" && yeet.args) || {};

const TTY = (typeof tty !== "undefined" && tty) || null;
const ONCE = !!args.once || !TTY;
const INTERVAL = Math.max(100, Number(args.interval ?? 1000) | 0);
const SECS = args.secs != null ? Number(args.secs) : null;
const SORT = SORT_KEYS[args.sort] ? args.sort : "pts";

const ESC = "\x1b";
const ALT = `${ESC}[?1049h`;
const MAIN = `${ESC}[?1049l`;
const HIDE = `${ESC}[?25l`;
const SHOW = `${ESC}[?25h`;
const CLEAR = `${ESC}[2J`;
const ERASE = `${ESC}[2K`;
const at = (row, col) => `${ESC}[${row};${col}H`;

const ORANGE = [245, 132, 38];
const BLUE = [0, 107, 182];
const WHITE = [238, 238, 238];
const SILVER = [165, 170, 178];

const orange = (s) => style.fg(String(s), ...ORANGE);
const blue = (s) => style.fg(String(s), ...BLUE);
const white = (s) => style.fg(String(s), ...WHITE);
const silver = (s) => style.fg(String(s), ...SILVER);

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
const visLen = (s) => stripAnsi(s).length;

function clip(line, width) {
  if (visLen(line) <= width) return line;
  let out = "";
  let vis = 0;
  for (let i = 0; i < line.length && vis < width; ) {
    const esc = line[i] === "\x1b" && /^\x1b\[[0-9;]*m/.exec(line.slice(i));
    if (esc) {
      out += esc[0];
      i += esc[0].length;
    } else {
      out += line[i++];
      vis++;
    }
  }
  return out.includes("\x1b[") ? out + "\x1b[0m" : out;
}

function center(s, width) {
  const pad = width - visLen(s);
  if (pad <= 0) return s;
  const left = pad >> 1;
  return " ".repeat(left) + s + " ".repeat(pad - left);
}

function log(msg = "") {
  const s = String(msg);
  console.log(TTY ? s.replace(/\r?\n/g, "\r\n") + "\r" : s);
}

/* A thin seven-segment font, three columns by five rows per glyph. The score
 * is the one thing on a real scoreboard you read from across the arena, so it
 * gets drawn big when the terminal can spare the width. */
const SEGMENTS = {
  0: "abcdef",
  1: "bc",
  2: "abged",
  3: "abgcd",
  4: "fgbc",
  5: "afgcd",
  6: "afgecd",
  7: "abc",
  8: "abcdefg",
  9: "abgfcd",
};

function glyph(ch) {
  if (ch === " ") return ["   ", "   ", "   ", "   ", "   "];
  const s = SEGMENTS[ch] || "g";
  const h = (on) => (on ? "███" : "   ");
  const v = (l, r) => (l ? "█" : " ") + " " + (r ? "█" : " ");
  return [
    h(s.includes("a")),
    v(s.includes("f"), s.includes("b")),
    h(s.includes("g")),
    v(s.includes("e"), s.includes("c")),
    h(s.includes("d")),
  ];
}

/* Five rows of big digits for `text`, one space between glyphs. */
function bigNumber(text) {
  const rows = ["", "", "", "", ""];
  const chars = String(text).split("");
  chars.forEach((ch, i) => {
    const g = glyph(ch);
    for (let r = 0; r < 5; r++) rows[r] += (i ? " " : "") + g[r];
  });
  return { rows, width: chars.length ? chars.length * 4 - 1 : 0 };
}

function bannerLines(cols) {
  return [
    orange(center(style.bold("NEW YORK KNICKS"), cols)),
    blue(center("MADISON SQUARE GARDEN", cols)),
    orange("═".repeat(cols)),
  ];
}

function fmtClock(c) {
  const mm = String(c.mins).padStart(2, "0");
  const ss = String(c.secs).padStart(2, "0");
  return `Q${c.quarter}  ${mm}:${ss}`;
}

/* The headline: two big numbers pinned to the edges of a centered panel, the
 * leader flagged. Falls back to a single bold line when the terminal can't
 * hold the seven-segment digits side by side. */
function scorePanel(box, cols) {
  const homeLead = box.knicks >= box.opponent;
  const flag = (lead) => (lead ? orange(" ◄") : "  ");
  const homeLabel = style.bold(orange("KNICKS")) + flag(homeLead);
  const awayLabel = flag(!homeLead) + style.bold(silver("OPPONENT"));

  const home = bigNumber(box.knicks);
  const away = bigNumber(box.opponent);
  const panelW = home.width + away.width + 6;

  if (cols < panelW + 2 || cols < 40) {
    const score =
      style.bold(orange(`KNICKS ${box.knicks}`)) +
      silver("  vs  ") +
      style.bold(silver(`${box.opponent} OPPONENT`));
    return [center(score, cols), center(white(fmtClock(box.clock)), cols)];
  }

  const lines = [];
  const left = (cols - panelW) >> 1;
  const pad = " ".repeat(Math.max(0, left));
  lines.push(pad + homeLabel + " ".repeat(Math.max(1, panelW - visLen(homeLabel) - visLen(awayLabel))) + awayLabel);
  for (let r = 0; r < 5; r++) {
    const gap = " ".repeat(panelW - home.width - away.width);
    lines.push(pad + orange(home.rows[r]) + gap + silver(away.rows[r]));
  }
  lines.push(center(style.bold(white(fmtClock(box.clock))), cols));
  return lines;
}

function fmtAge(secs) {
  const s = Math.floor(secs);
  if (s < 6000) {
    const m = Math.floor(s / 60);
    return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }
  const h = Math.floor(s / 3600);
  if (h < 48) return `${h}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
  return `${Math.floor(h / 24)}d${String(h % 24).padStart(2, "0")}h`;
}

function fmtReb(mb) {
  if (mb >= 10240) return `${(mb / 1024).toFixed(1)}G`;
  return String(Math.round(mb));
}

const SEP = "  ";

const COLUMNS = [
  { key: "num", label: "#", width: 6, align: "right", drop: 99 },
  { key: "player", label: "PLAYER", flex: true, min: 8, drop: 99 },
  { key: "pts", label: "PTS", width: 6, align: "right", drop: 99 },
  { key: "reb", label: "REB", width: 6, align: "right", drop: 2 },
  { key: "ast", label: "AST", width: 5, align: "right", drop: 1 },
  { key: "min", label: "MIN", width: 6, align: "right", drop: 3 },
];

const PLAYER_MAX = 22;

function fit(text, width, align) {
  let s = String(text ?? "");
  if (s.length > width) s = width <= 1 ? s.slice(0, width) : s.slice(0, width - 1) + "…";
  return align === "right" ? s.padStart(width) : s.padEnd(width);
}

/* Drop the lowest-priority columns until the row fits, then let PLAYER absorb
 * the slack (capped so a runaway process name can't dominate the table). */
function layout(cols) {
  let sel = COLUMNS.map((c) => ({ ...c }));
  const fixed = (a) => a.reduce((n, c) => (c.flex ? n : n + c.width), 0);
  const seps = (n) => SEP.length * Math.max(0, n - 1);
  const flex = () => sel.find((c) => c.flex);

  while (sel.length > 2) {
    const base = fixed(sel) + seps(sel.length) + (flex() ? flex().min : 0);
    if (base <= cols) break;
    let victim = null;
    for (const c of sel) if (c.drop < 99 && (!victim || c.drop < victim.drop)) victim = c;
    if (!victim) break;
    sel = sel.filter((c) => c !== victim);
  }

  const f = flex();
  if (f) {
    const leftover = cols - fixed(sel) - seps(sel.length);
    if (leftover < f.min) sel = sel.filter((c) => c !== f);
    else f.width = Math.min(PLAYER_MAX, leftover);
  }
  return sel;
}

function cellText(col, p) {
  switch (col.key) {
    case "num":
      return `#${p.pid}`;
    case "player":
      return p.name;
    case "pts":
      return p.pts.toFixed(1);
    case "reb":
      return fmtReb(p.rebMb);
    case "ast":
      return String(p.ast);
    case "min":
      return fmtAge(p.ageSecs);
    default:
      return "";
  }
}

function row(sel, p, starter) {
  return sel
    .map((c) => {
      const text = fit(cellText(c, p), c.width, c.align);
      if (c.key === "pts") return starter ? style.bold(orange(text)) : silver(text);
      if (c.key === "num") return blue(text);
      if (c.key === "player") return starter ? white(text) : silver(text);
      return starter ? white(text) : silver(text);
    })
    .join(SEP);
}

function tableHeader(sel) {
  return silver(sel.map((c) => fit(c.label, c.width, c.align)).join(SEP));
}

function tempoBar(load, ncores, width) {
  const frac = ncores > 0 ? Math.min(1, (load ?? 0) / ncores) : 0;
  const on = Math.round(frac * width);
  return orange("▰".repeat(on)) + silver("▱".repeat(Math.max(0, width - on)));
}

function tickerLine(box, cols) {
  const l = box.load;
  const n = (x) => (x == null ? "—" : x.toFixed(2));
  const label = orange("♪ CROWD");
  const loads = silver(`load ${n(l.one)} ${n(l.five)} ${n(l.fifteen)}`);
  const barW = Math.max(4, Math.min(16, cols - 40));
  const tempo = `${silver("TEMPO")} ${tempoBar(l.one, box.ncores, barW)}`;
  const line = `${label}  ${loads}  ${silver("·")}  ${tempo}`;
  return clip(line, cols);
}

export function renderScreen(box, cols, rows) {
  const players = [...box.players].sort(SORT_KEYS[SORT]);
  const starters = players.slice(0, 5);
  const bench = players.slice(5, 10);
  const sel = layout(cols);

  const top = [...bannerLines(cols), ...scorePanel(box, cols), ""];
  top.push(style.bold(orange("STARTING FIVE")));
  top.push(tableHeader(sel));
  for (const p of starters) top.push(row(sel, p, true));

  const bottom = [orange("─".repeat(cols)), tickerLine(box, cols)];

  const mid = [];
  if (bench.length) {
    mid.push("");
    mid.push(style.bold(blue("BENCH")));
    for (const p of bench) mid.push(row(sel, p, false));
  }

  const out = [...top];
  let avail = rows - out.length - bottom.length;
  for (const line of mid) {
    if (avail <= 0) break;
    out.push(line);
    avail--;
  }
  if (rows !== Infinity) while (out.length < rows - bottom.length) out.push("");
  out.push(...bottom);
  return out.slice(0, rows === Infinity ? out.length : rows).map((l) => clip(l, cols));
}

function size() {
  const s = TTY?.size?.() || {};
  return {
    cols: Math.max(34, (s.cols | 0) || 80),
    rows: Math.max(16, (s.rows | 0) || 24),
  };
}

async function snapshot() {
  const prev = await rawSample();
  await new Promise((r) => setTimeout(r, Math.min(INTERVAL, 500)));
  const cur = await rawSample();
  const box = boxScore(prev, cur);
  const { cols } = size();
  for (const line of renderScreen(box, cols, Infinity)) log(line);
}

async function live() {
  TTY.write(ALT + HIDE + CLEAR);
  TTY.on?.("resize", () => TTY.write(CLEAR));

  let stop = false;
  if (SECS != null) setTimeout(() => (stop = true), SECS * 1000);

  let prev = await rawSample();
  try {
    while (!stop) {
      const t0 = Date.now();
      await new Promise((r) => setTimeout(r, Math.max(0, INTERVAL - (Date.now() - t0))));
      try {
        const cur = await rawSample();
        const box = boxScore(prev, cur);
        prev = cur;
        const { cols, rows } = size();
        const lines = renderScreen(box, cols, rows);
        let out = "";
        let r = 1;
        for (const line of lines) out += at(r++, 1) + ERASE + line;
        for (; r <= rows; r++) out += at(r, 1) + ERASE;
        TTY.beginFrame?.();
        TTY.write(out);
        TTY.endFrame?.();
      } catch {
        /* A transient query failure keeps the last frame up; try again next tick. */
      }
    }
  } finally {
    TTY.write(SHOW + MAIN);
  }
}

if (import.meta.main) {
  try {
    await (ONCE ? snapshot() : live());
  } catch (err) {
    if (TTY) TTY.write(SHOW + MAIN);
    console.error(String((err && err.stack) || err));
  }
}
