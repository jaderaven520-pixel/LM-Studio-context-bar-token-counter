'use strict';
// LM Studio Token Bar - startup hook.
// LM Studio starts this file instead of its own. It adds the token bar to
// every LM Studio window, follows LM Studio's server log for live progress,
// offers a stats & settings window, then starts LM Studio exactly as normal
// from its original files.
// Everything is wrapped in try/catch, so a bar problem never stops LM Studio.

const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const { app, BrowserWindow } = require('electron');

// Where LM Studio's own files are:
//  - older versions: packed archive resources\app-orig.asar
//  - newer versions: the hook sits INSIDE LM Studio's own resources\app folder
//    (only package.json's "main" is changed), so the files are right here.
const ORIG = fs.existsSync(path.join(__dirname, '..', 'app-orig.asar'))
  ? path.join(__dirname, '..', 'app-orig.asar')
  : fs.existsSync(path.join(__dirname, 'package.tokbar-orig.json'))
    ? __dirname
    : path.join(__dirname, '..', 'app-orig');
const VERSION = '1.0.0';
const pkg = require('./package.json');
const ORIG_MAIN = pkg.tokbarOriginalMain || 'index.js';

// LM Studio looks up its own files with app.getAppPath(); point it at the
// original archive so it behaves exactly as unpatched.
if (ORIG !== __dirname) { try { app.getAppPath = () => ORIG; } catch (_) {} }

// ---- Files ------------------------------------------------------------------
const DIR = path.join(os.homedir(), 'TokenTracker');
const DATA_FILE = path.join(DIR, 'tokens.json');        // written by the plugin on Send
const SEND_LOG = path.join(DIR, 'tokens-log.csv');      // written by the plugin on Send
const REPLY_LOG = path.join(DIR, 'replies-log.csv');    // written here, one line per model reply
const SETTINGS_FILE = path.join(DIR, 'settings.json');  // written by the settings window
const HEARTBEAT = path.join(DIR, 'bar-running.json');   // tells the plugin the bar is installed
const UI_FILE = path.join(DIR, 'ui', 'token-bar.html'); // the stats & settings window

// ---- Settings -----------------------------------------------------------------
const DEFAULTS = {
  position: 'top-center',   // top-left | top-center | top-right | bottom-left | bottom-center | bottom-right
  style: 'full',            // full | compact | line
  showModel: false,
  showChat: true,
  showInOut: true,          // split counts into input / output
  showLifetime: true,
  showToday: true,
  showWeek: false,
  showContext: true,
  showCost: false,
  showSpeedGraph: true,
  showLive: true,
  showTimeLeft: true,
  showSettingsButton: true,
  shortcut: true,           // Ctrl+Alt+T opens the stats & settings window
  warnAt: 70,               // context bar turns orange at this %
  dangerAt: 90,             // ...and red at this %
  fontSize: 12,
  opacity: 88,              // background opacity, %
  fadeWhenIdle: false,
  fadeAfter: 15,            // seconds without activity
  fadedOpacity: 30,         // % opacity of the whole bar once faded
  numberStyle: 'short',     // short (12.4k) | full (12,431)
  costModel: 'claude-sonnet-5.5',
  customName: 'Custom',
  customIn: 2,
  customOut: 10,
};

// Cloud prices in US$ per 1 million tokens (standard rates, checked December
// 2026 on the providers' pricing pages). Edit "custom" in settings for others.
const PRICES = {
  'gpt-6.3-astra': { name: 'GPT-6.3 Astra', in: 8, out: 40 },
  'gpt-6.2-sol': { name: 'GPT-6.2 Sol', in: 2, out: 10 },
  'claude-opus-5.5': { name: 'Claude Opus 5.5', in: 4, out: 20 },
  'claude-sonnet-5.5': { name: 'Claude Sonnet 5.5', in: 2, out: 10 },
  'gemini-3.1-pro': { name: 'Gemini 3.1 Pro', in: 2, out: 12 },
  'gemini-3.5-flash': { name: 'Gemini 3.5 Flash', in: 1.5, out: 9 },
};

let settings = { ...DEFAULTS };
function loadSettings() {
  try {
    const s = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    settings = { ...DEFAULTS, ...s };
  } catch (_) { settings = { ...DEFAULTS }; }
}
function priceFor(s) {
  if (s.costModel === 'custom') return { name: s.customName || 'Custom', in: +s.customIn || 0, out: +s.customOut || 0 };
  return PRICES[s.costModel] || PRICES[DEFAULTS.costModel];
}

// ---- Data from the plugin (tokens.json + tokens-log.csv) ----------------------
let data = {};
function loadData() {
  try { data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) || {}; } catch (_) {}
}

const dayKey = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
let perDay = {}; // local date -> tokens added that day
function loadSendLog() {
  const days = {};
  try {
    const lines = fs.readFileSync(SEND_LOG, 'utf8').split(/\r?\n/);
    for (let i = 1; i < lines.length; i++) {
      const f = lines[i].split(',');
      if (f.length < 6) continue;
      const t = new Date(f[0]);
      const added = parseInt(f[3], 10);
      if (isNaN(t) || !(added > 0)) continue;
      const k = dayKey(t);
      days[k] = (days[k] || 0) + added;
    }
  } catch (_) {}
  perDay = days;
}
function todayTokens() { return perDay[dayKey(new Date())] || 0; }
function weekTokens() {
  let sum = 0;
  const d = new Date();
  for (let i = 0; i < 7; i++) { sum += perDay[dayKey(d)] || 0; d.setDate(d.getDate() - 1); }
  return sum;
}

// ---- Replies (from LM Studio's server log) -------------------------------------
// One line per finished model reply: speeds, and the tokens a cloud API would
// bill (the whole prompt as input, the reply as output).
const REPLY_HEADER = 'time,chat,model,prompt_new,prompt_tps,output,output_tps,context\n';
const replies = { speeds: [], perChat: {} }; // speeds: recent output t/s; perChat: chat -> {in, out}
function addReplyStats(r) {
  if (r.outputTps > 0) { replies.speeds.push(r.outputTps); if (replies.speeds.length > 40) replies.speeds.shift(); }
  const c = replies.perChat[r.chat] || (replies.perChat[r.chat] = { in: 0, out: 0 });
  c.in += Math.max(0, r.context - r.output);
  c.out += r.output;
}
function loadReplyLog() {
  try {
    const lines = fs.readFileSync(REPLY_LOG, 'utf8').split(/\r?\n/);
    for (let i = 1; i < lines.length; i++) {
      const f = lines[i].split(',');
      if (f.length < 8) continue;
      const n = f.length;
      addReplyStats({ chat: f[1], output: +f[n - 3] || 0, outputTps: +f[n - 2] || 0, context: +f[n - 1] || 0 });
    }
  } catch (_) {}
}
function saveReply(r) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    if (!fs.existsSync(REPLY_LOG)) fs.writeFileSync(REPLY_LOG, REPLY_HEADER);
    fs.appendFileSync(REPLY_LOG, [new Date().toISOString(), r.chat, '"' + String(r.model).replace(/"/g, "'") + '"',
      r.promptNew, r.promptTps.toFixed(1), r.output, r.outputTps.toFixed(1), r.context].join(',') + '\n');
  } catch (_) {}
}

// ---- All saved chats (lifetime, input and output) ------------------------------
// LM Studio saves every chat as a .json file under <lmstudio home>\conversations.
// Each file has "tokenCount" (the chat's size), and every model reply in it has
// genInfo.stats with promptTokensCount (input: the whole prompt the model read)
// and predictedTokensCount (output: everything it wrote, thinking included),
// plus a timestamp (stepIdentifier) and the model name. That covers every chat
// ever, including ones from before this tool. A file is re-read only when it
// changes, on a background thread, so LM Studio is never held up.
const HISTORY_FILE = path.join(DIR, 'history.json'); // small summary, also read by the plugin
const USAGE_FILE = path.join(DIR, 'usage.json');     // details for the stats window
const history = { total: 0, newestTokens: 0, newestFile: '', in: 0, out: 0, replies: 0, chatIn: 0, chatOut: 0, at: 0 };
let usageDays = {};             // local date -> { in, out, n } across all chats
const convCache = new Map();    // file -> summary of that chat
let unsaved = { in: 0, out: 0 }; // finished replies LM Studio hasn't saved into the chat file yet
let lastNewest = { file: '', mtime: 0 };
let scanning = false;

function parseConversation(text, mtime) {
  const dk = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const num = re => { const m = text.match(re); return m ? parseInt(m[1], 10) : 0; };
  let name = null;
  try { const nm = text.match(/^\s*\{\s*"name"\s*:\s*("(?:[^"\\]|\\.)*"|null)/); if (nm) name = JSON.parse(nm[1]); } catch (_) {}
  const c = {
    mtime, name, tc: num(/"tokenCount"\s*:\s*(\d+)/),
    t: Math.max(num(/"userLastMessagedAt"\s*:\s*(\d+)/), num(/"assistantLastMessagedAt"\s*:\s*(\d+)/)) || mtime,
    in: 0, out: 0, n: 0, days: {}, models: {}, speeds: [],
  };
  const re = /"stepIdentifier"\s*:\s*"(\d+)|"identifier"\s*:\s*"([^"]*)"|"stats"\s*:\s*\{([^{}]*)\}/g;
  let ts = 0, model = '', m;
  while ((m = re.exec(text))) {
    if (m[1]) { ts = parseInt(m[1], 10); continue; }
    if (m[2] !== undefined) { model = m[2]; continue; }
    const body = m[3];
    const g = k => { const x = body.match(new RegExp('"' + k + '"\\s*:\\s*([\\d.]+)')); return x ? parseFloat(x[1]) : 0; };
    const i = g('promptTokensCount'), o = g('predictedTokensCount');
    if (!i && !o) continue;
    const tps = g('tokensPerSecond');
    c.in += i; c.out += o; c.n++;
    const k = dk(new Date(ts || mtime));
    const d = c.days[k] || (c.days[k] = { in: 0, out: 0, n: 0 });
    d.in += i; d.out += o; d.n++;
    const mk = model || 'unknown';
    const mm = c.models[mk] || (c.models[mk] = { in: 0, out: 0, n: 0, tpsSum: 0, tpsN: 0, last: 0 });
    mm.in += i; mm.out += o; mm.n++;
    if (tps > 0) { mm.tpsSum += tps; mm.tpsN++; c.speeds.push([ts, Math.round(tps * 10) / 10]); }
    if (ts > mm.last) mm.last = ts;
  }
  return c;
}

// Background thread for reading chat files (some are several MB).
let worker = null, workerFailed = false, workerSeq = 0;
const workerWaits = new Map();
function parseFile(file, mtime) {
  if (!workerFailed) {
    try {
      if (!worker) {
        const { Worker } = require('worker_threads');
        const code = 'const { parentPort } = require("worker_threads"); const fs = require("fs");\n' +
          'const parseConversation = ' + parseConversation.toString() + ';\n' +
          'parentPort.on("message", ({ id, file, mtime }) => { let r = null; try { r = parseConversation(fs.readFileSync(file, "utf8"), mtime); } catch (_) {} parentPort.postMessage({ id, r }); });';
        worker = new Worker(code, { eval: true });
        worker.unref();
        worker.on('message', ({ id, r }) => { const w = workerWaits.get(id); if (w) { workerWaits.delete(id); w(r); } });
        worker.on('error', () => { workerFailed = true; worker = null; for (const w of workerWaits.values()) w(undefined); workerWaits.clear(); });
      }
      return new Promise(res => { const id = ++workerSeq; workerWaits.set(id, res); worker.postMessage({ id, file, mtime }); })
        .then(r => r === undefined ? parseFile(file, mtime) : r);
    } catch (_) { workerFailed = true; worker = null; }
  }
  return fs.promises.readFile(file, 'utf8').then(t => parseConversation(t, mtime)).catch(() => null);
}

function writeJson(file, obj) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(obj));
    fs.renameSync(file + '.tmp', file);
  } catch (_) {}
}

function summarize() {
  let total = 0, tin = 0, tout = 0, n = 0, newest = null, newestT = 0, newestFile = '';
  const days = {}, models = {}, chats = [];
  let speeds = [];
  for (const [f, c] of convCache) {
    total += c.tc || 0; tin += c.in; tout += c.out; n += c.n;
    const t = c.t || c.mtime;
    if (t > newestT) { newestT = t; newest = c; newestFile = f; }
    for (const [k, d] of Object.entries(c.days)) { const x = days[k] || (days[k] = { in: 0, out: 0, n: 0 }); x.in += d.in; x.out += d.out; x.n += d.n; }
    for (const [k, d] of Object.entries(c.models)) {
      const x = models[k] || (models[k] = { in: 0, out: 0, n: 0, tpsSum: 0, tpsN: 0, last: 0 });
      x.in += d.in; x.out += d.out; x.n += d.n; x.tpsSum += d.tpsSum; x.tpsN += d.tpsN; x.last = Math.max(x.last, d.last);
    }
    chats.push({ name: c.name, file: path.basename(f), tokens: c.tc, in: c.in, out: c.out, n: c.n, t });
    speeds = speeds.concat(c.speeds);
  }
  // LM Studio saved the active chat again: its file now includes the finished replies.
  if (newest && (newestFile !== lastNewest.file || newest.mtime !== lastNewest.mtime)) {
    unsaved = { in: 0, out: 0 };
    lastNewest = { file: newestFile, mtime: newest.mtime };
  }
  usageDays = days;
  Object.assign(history, {
    total, newestTokens: newest ? newest.tc : 0, newestFile,
    in: tin, out: tout, replies: n,
    chatIn: newest ? newest.in : 0, chatOut: newest ? newest.out : 0, at: Date.now(),
  });
  writeJson(HISTORY_FILE, history);
  speeds.sort((x, y) => x[0] - y[0]);
  chats.sort((x, y) => (y.tokens || 0) - (x.tokens || 0));
  writeJson(USAGE_FILE, { at: history.at, totals: { tokens: total, in: tin, out: tout, replies: n }, days, models, chats: chats.slice(0, 50), speeds: speeds.slice(-200) });
}

async function scanHistory() {
  if (scanning) return false;
  scanning = true;
  try {
    const root = path.join(lmsHome(), 'conversations');
    const files = [];
    const walk = dir => {
      let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of ents) {
        const fp = path.join(dir, e.name);
        if (e.isDirectory()) walk(fp);
        else if (e.name.endsWith('.json')) files.push(fp);
      }
    };
    walk(root);
    let changed = false;
    const seen = new Set();
    for (const f of files) {
      seen.add(f);
      let st; try { st = fs.statSync(f); } catch (_) { continue; }
      const old = convCache.get(f);
      if (old && old.mtime === st.mtimeMs && old.size === st.size) continue;
      const c = await parseFile(f, st.mtimeMs);
      if (!c) continue;
      c.size = st.size;
      convCache.set(f, c);
      changed = true;
    }
    for (const k of [...convCache.keys()]) if (!seen.has(k)) { convCache.delete(k); changed = true; }
    if (changed || !history.at) { summarize(); return true; }
    if (Date.now() - history.at > 120000) { history.at = Date.now(); writeJson(HISTORY_FILE, history); } // stay "fresh" for the plugin
    return false;
  } catch (_) {
    return false;
  } finally {
    scanning = false;
  }
}

function dayInOut(k) { return usageDays[k] || { in: 0, out: 0, n: 0 }; }
function weekInOut() {
  const r = { in: 0, out: 0 }, d = new Date();
  for (let i = 0; i < 7; i++) { const x = dayInOut(dayKey(d)); r.in += x.in; r.out += x.out; d.setDate(d.getDate() - 1); }
  return r;
}

// ---- Live progress from LM Studio's server log ---------------------------------
//   "launch_slot_ ... task 12"                                  a request starts
//   "prompt processing, n_tokens = 2048, progress = 0.92, t = 7.09 s"
//   "n_gen = 890, tg = 28.93 t/s"                               writing the reply
//   "prompt eval time = ... / 4598 tokens (..., 268.18 tokens per second)"
//   "eval time = ... / 63 tokens (..., 29.16 tokens per second)"
//   "stop processing: n_tokens = 31532"                          done
function lmsHome() {
  try {
    const p = fs.readFileSync(path.join(os.homedir(), '.lmstudio-home-pointer'), 'utf8').trim();
    if (p && fs.existsSync(p)) return p;
  } catch (_) {}
  return path.join(os.homedir(), '.lmstudio');
}
const LOG_ROOT = path.join(lmsHome(), 'server-logs');
const log = { file: null, offset: 0, rest: '', lastScan: 0 };
const tasks = new Map(); // task id -> state
let pending = 0;         // tokens written by finished replies since the last Send
let lastActivity = Date.now();
let logModel = '';

function newestLog() {
  try {
    const months = fs.readdirSync(LOG_ROOT).filter(n => /^\d{4}-\d{2}$/.test(n)).sort();
    for (let i = months.length - 1; i >= 0 && i >= months.length - 2; i--) {
      const dir = path.join(LOG_ROOT, months[i]);
      let best = null, bestT = 0;
      for (const n of fs.readdirSync(dir)) {
        if (!n.endsWith('.log')) continue;
        const t = fs.statSync(path.join(dir, n)).mtimeMs;
        if (t > bestT) { bestT = t; best = path.join(dir, n); }
      }
      if (best) return best;
    }
  } catch (_) {}
  return null;
}

function finishTask(id, contextTokens) {
  const t = tasks.get(id);
  if (!t) return;
  tasks.delete(id);
  pending += t.gen;
  if (contextTokens > 0) { unsaved.in += Math.max(0, contextTokens - t.gen); unsaved.out += t.gen; }
  if (contextTokens > 0 && t.gen > 0) {
    const c = data.current || {};
    const r = {
      chat: c.chat || 'unknown',
      model: c.model || logModel || 'unknown',
      promptNew: t.promptNew, promptTps: t.promptTps,
      output: t.gen, outputTps: t.finalTps || t.tps,
      context: contextTokens,
    };
    addReplyStats(r);
    saveReply(r);
  }
}

function parseLine(line) {
  let m;
  if ((m = line.match(/load_model: loading model '([^']+)'/))) {
    logModel = path.basename(m[1].replace(/\\/g, '/')).replace(/(-\d{5}-of-\d{5})?\.gguf$/i, '');
    return false;
  }
  const tm = line.match(/\btask (\d+)/);
  if (!tm) return false;
  const id = tm[1];
  let t = tasks.get(id);
  const now = Date.now();
  if (line.includes('launch_slot_')) {
    tasks.set(id, { phase: 'read', progress: 0, pAt: null, rate: 0, gen: 0, tps: 0, finalTps: 0, promptNew: 0, promptTps: 0, updated: now });
  } else if ((m = line.match(/prompt processing, n_tokens =\s*\d+, progress =\s*([\d.]+), t =\s*([\d.]+) s/))) {
    if (!t) { t = { phase: 'read', progress: 0, pAt: null, rate: 0, gen: 0, tps: 0, finalTps: 0, promptNew: 0, promptTps: 0 }; tasks.set(id, t); }
    const p = parseFloat(m[1]) || 0, secs = parseFloat(m[2]) || 0;
    if (t.pAt && secs > t.pAt.secs && p > t.pAt.p) t.rate = (p - t.pAt.p) / (secs - t.pAt.secs);
    t.pAt = { p, secs };
    t.phase = 'read'; t.progress = p; t.updated = now;
  } else if ((m = line.match(/n_gen =\s*(\d+), tg =\s*([\d.]+) t\/s/))) {
    if (!t) { t = { phase: 'write', gen: 0, tps: 0, finalTps: 0, promptNew: 0, promptTps: 0 }; tasks.set(id, t); }
    t.phase = 'write'; t.gen = parseInt(m[1], 10) || 0; t.tps = parseFloat(m[2]) || 0; t.updated = now;
  } else if ((m = line.match(/prompt eval time =\s*[\d.]+ ms \/\s*(\d+) tokens \([^,]*,\s*([\d.]+) tokens per second/))) {
    if (t) { t.promptNew = parseInt(m[1], 10) || 0; t.promptTps = parseFloat(m[2]) || 0; }
  } else if ((m = line.match(/\beval time =\s*[\d.]+ ms \/\s*(\d+) tokens \([^,]*,\s*([\d.]+) tokens per second/))) {
    if (t) { t.gen = parseInt(m[1], 10) || t.gen; t.finalTps = parseFloat(m[2]) || 0; }
  } else if ((m = line.match(/stop processing: n_tokens =\s*(\d+)/))) {
    finishTask(id, parseInt(m[1], 10) || 0);
  } else {
    return false;
  }
  lastActivity = now;
  return true;
}

function pollLog() {
  let changed = false;
  try {
    const now = Date.now();
    if (!log.file || now - log.lastScan > 3000) {
      log.lastScan = now;
      const f = newestLog();
      if (f && f !== log.file) {
        // New log file: start at its end (old lines are history).
        log.file = f; log.rest = '';
        try { log.offset = fs.statSync(f).size; } catch (_) { log.offset = 0; }
        return false;
      }
    }
    if (!log.file) return false;
    const size = fs.statSync(log.file).size;
    if (size < log.offset) { log.offset = size; log.rest = ''; return false; }
    if (size > log.offset) {
      const len = Math.min(size - log.offset, 1 << 20);
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(log.file, 'r');
      try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
      log.offset = size;
      const lines = (log.rest + buf.toString('utf8')).split(/\r?\n/);
      log.rest = lines.pop() || '';
      for (const line of lines) if (parseLine(line)) changed = true;
    }
    // A request with no news for 30 s was stopped or lost: drop it.
    for (const [id, t] of tasks) if (now - (t.updated || 0) > 30000) { finishTask(id, 0); changed = true; }
  } catch (_) {}
  return changed;
}

function liveState() {
  let best = null;
  for (const t of tasks.values()) if (!best || (t.updated || 0) > (best.updated || 0)) best = t;
  if (!best) return null;
  if (best.phase === 'read') {
    let left = null;
    if (best.rate > 0) left = Math.max(0, Math.round((1 - best.progress) / best.rate));
    return { phase: 'read', progress: best.progress, left };
  }
  return { phase: 'write', gen: best.gen, tps: best.tps };
}
function activeGen() { let g = 0; for (const t of tasks.values()) g += t.gen || 0; return g; }

// ---- The bar (runs inside each LM Studio window) ------------------------------
// It only draws what it is given; all numbers are worked out in this file.
// Avoids inline event handlers so it works under LM Studio's page rules.
const BAR_SCRIPT = `(() => {
  if (window.__tokbar) return;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  let bar = null;
  const ensure = () => {
    if (bar && document.body.contains(bar)) return bar;
    bar = document.createElement('div');
    bar.id = 'tokbar';
    document.body.appendChild(bar);
    bar.addEventListener('click', e => {
      if (e.target && e.target.closest && e.target.closest('[data-tokbar-gear]')) console.log('__TOKBAR_OPEN__');
    });
    return bar;
  };
  const sep = '<span style="opacity:.35">|</span>';
  window.__tokbar = v => {
    if (!document.body) return;
    const b = ensure();
    const vert = v.pos.indexOf('bottom') === 0 ? 'bottom:2px;' : 'top:2px;';
    let horiz = 'left:50%;transform:translateX(-50%);';
    if (v.pos.indexOf('left') > 0) horiz = 'left:8px;';
    if (v.pos.indexOf('right') > 0) horiz = 'right:8px;';
    if (v.style === 'line') {
      b.style.cssText = 'position:fixed;left:0;' + (v.pos.indexOf('bottom') === 0 ? 'bottom:0;' : 'top:0;') +
        'height:3px;z-index:2147483647;pointer-events:none;transition:width .4s,opacity .6s;' +
        'width:' + v.line.pct + '%;background:' + v.line.color + ';opacity:' + (v.faded ? v.fadedOpacity : 1);
      b.innerHTML = '';
      return;
    }
    b.style.cssText = 'position:fixed;' + vert + horiz + 'z-index:2147483647;display:flex;align-items:center;gap:8px;' +
      'font:' + v.fontSize + 'px/' + Math.round(v.fontSize * 1.5) + 'px system-ui,Segoe UI,sans-serif;color:#e8e8e8;' +
      'background:rgba(25,25,28,' + v.bgAlpha + ');border:1px solid rgba(255,255,255,.12);padding:1px 10px;' +
      'border-radius:6px;pointer-events:none;white-space:nowrap;transition:opacity .6s;opacity:' + (v.faded ? v.fadedOpacity : 1);
    const parts = [];
    for (const s of v.segs) {
      if (s.k === 'text') parts.push('<span' + (s.title ? ' style="opacity:.75"' : '') + '>' + esc(s.t) + '</span>');
      else if (s.k === 'ctx') parts.push('<span style="display:flex;align-items:center;gap:6px">' + (s.label ? '<span>Context</span>' : '') +
        '<span style="position:relative;width:' + s.w + 'px;height:8px;border-radius:4px;background:rgba(255,255,255,.15);overflow:hidden">' +
        '<span style="position:absolute;left:0;top:0;bottom:0;width:' + s.pct + '%;background:' + s.color + '"></span></span>' +
        '<span>' + esc(s.t) + '</span></span>');
      else if (s.k === 'spark') {
        const w = 46, h = 14, lo = Math.min.apply(null, s.pts), hi = Math.max.apply(null, s.pts), r = (hi - lo) || 1;
        const pts = s.pts.map((p, i) => (i * w / Math.max(1, s.pts.length - 1)).toFixed(1) + ',' + (h - 1 - (p - lo) / r * (h - 2)).toFixed(1)).join(' ');
        parts.push('<span style="display:flex;align-items:center;gap:4px"><svg width="' + w + '" height="' + h + '" style="display:block">' +
          '<polyline points="' + pts + '" fill="none" stroke="#8ab4f8" stroke-width="1.4"/></svg><span style="opacity:.75">' + esc(s.t) + '</span></span>');
      }
      else if (s.k === 'live') parts.push('<span style="display:flex;align-items:center;gap:5px"><span style="width:7px;height:7px;border-radius:50%;background:' +
        (s.phase === 'read' ? '#42a5f5' : '#4caf50') + '"></span><span>' + esc(s.t) + '</span></span>');
      else if (s.k === 'gear') parts.push('<span data-tokbar-gear title="Token Bar stats & settings (Ctrl+Alt+T)" style="pointer-events:auto;-webkit-app-region:no-drag;app-region:no-drag;cursor:pointer;opacity:.7;padding:0 2px">&#9881;</span>');
    }
    b.innerHTML = parts.join(sep);
  };
})();`;

// ---- Working out what the bar shows -------------------------------------------
function fmt(n) {
  n = Math.round(n || 0);
  if (settings.numberStyle === 'full') return n.toLocaleString('en-US');
  return n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n);
}
function money(x) {
  if (x > 0 && x < 0.01) return '<$0.01';
  return '$' + (x >= 100 ? Math.round(x).toLocaleString('en-US') : x.toFixed(2));
}
function shortModel(m) {
  m = String(m || '').split('@')[0];
  return m.length > 28 ? m.slice(0, 27) + '…' : m;
}
function ctxColor(pct, s) { return pct >= s.dangerAt ? '#e53935' : pct >= s.warnAt ? '#fb8c00' : '#4caf50'; }
function isFaded() {
  return !!settings.fadeWhenIdle && tasks.size === 0 && Date.now() - lastActivity > (+settings.fadeAfter || 15) * 1000;
}

// Lifetime = tokens across every saved chat (history scan) + the live chat's
// growth not yet written to its file + the reply being generated right now.
// If the scan hasn't produced anything (first moment, or it failed), fall back
// to the plugin's own running counter so the bar still shows something sane.
function lifetimeTokens(c, extra) {
  if (history.total > 0) {
    const activeDelta = Math.max(0, (c.tokens || 0) - history.newestTokens);
    return history.total + activeDelta + extra;
  }
  return (data.lifetime || 0) + extra;
}

function buildView() {
  const s = settings;
  const c = data.current || {};
  const extra = pending + activeGen();
  const chat = (c.tokens || 0) + extra;
  const ctxLen = c.contextLength || 0;
  const pct = ctxLen > 0 ? Math.min(100, Math.round(100 * chat / ctxLen)) : 0;
  const live = liveState();
  const segs = [];

  let liveText = null;
  if (s.showLive && live) {
    if (live.phase === 'read') {
      liveText = 'Reading ' + Math.round(live.progress * 100) + '%';
      if (s.showTimeLeft && live.left != null) liveText += ' · ~' + (live.left >= 90 ? Math.round(live.left / 60) + ' min' : live.left + ' s') + ' left';
    } else {
      liveText = 'Writing ' + fmt(live.gen) + ' tok · ' + live.tps.toFixed(1) + ' t/s';
    }
  }

  if (s.style === 'compact') {
    if (s.showContext) segs.push({ k: 'ctx', w: 40, pct, color: ctxColor(pct, s), t: ctxLen > 0 ? pct + '%' : 'n/a' });
    if (liveText) segs.push({ k: 'live', phase: live.phase, t: liveText });
    else if (s.showSpeedGraph && replies.speeds.length) segs.push({ k: 'text', t: replies.speeds[replies.speeds.length - 1].toFixed(1) + ' t/s' });
  } else {
    const est = c.estimated ? '~' : '';
    if (s.showModel && (c.model || logModel)) segs.push({ k: 'text', title: true, t: shortModel(c.model || logModel) });
    const gen = activeGen();
    const io = (i, o) => (s.showInOut && history.at ? ' (in ' + fmt(i) + ' · out ' + fmt(o) + ')' : '');
    if (s.showChat) segs.push({ k: 'text', t: 'This chat: ' + est + fmt(chat) + ' tok' + io(history.chatIn + unsaved.in, history.chatOut + unsaved.out + gen) });
    if (s.showLifetime) segs.push({ k: 'text', t: 'Lifetime: ' + fmt(lifetimeTokens(c, extra)) + ' tok' + io(history.in + unsaved.in, history.out + unsaved.out + gen) });
    const td = dayInOut(dayKey(new Date())), wk = weekInOut();
    // With input/output on, today and week show those (they cover all saved chats);
    // otherwise the tokens added to chats, counted since the tracker was installed.
    const span = (label, plain, i, o) => (s.showInOut && history.at ? label + ': in ' + fmt(i) + ' · out ' + fmt(o) : label + ': ' + fmt(plain));
    if (s.showToday) segs.push({ k: 'text', t: span('Today', todayTokens() + extra, td.in + unsaved.in, td.out + unsaved.out + gen) });
    if (s.showWeek) segs.push({ k: 'text', t: span('Week', weekTokens() + extra, wk.in + unsaved.in, wk.out + unsaved.out + gen) });
    if (s.showContext) segs.push({ k: 'ctx', w: 90, label: true, pct, color: ctxColor(pct, s), t: ctxLen > 0 ? pct + '% of ' + fmt(ctxLen) : 'n/a' });
    if (s.showCost) {
      const p = priceFor(s);
      const u = history.at ? { in: history.chatIn + unsaved.in, out: history.chatOut + unsaved.out + activeGen() } : (replies.perChat[c.chat] || { in: 0, out: 0 });
      segs.push({ k: 'text', t: '≈ ' + money((u.in * p.in + u.out * p.out) / 1e6) + ' on ' + p.name });
    }
    if (s.showSpeedGraph && replies.speeds.length >= 2) {
      const pts = replies.speeds.slice(-20);
      segs.push({ k: 'spark', pts, t: pts[pts.length - 1].toFixed(1) + ' t/s' });
    }
    if (liveText) segs.push({ k: 'live', phase: live.phase, t: liveText });
  }
  if (s.showSettingsButton) segs.push({ k: 'gear' });

  return {
    pos: s.position, style: s.style,
    fontSize: Math.max(8, Math.min(24, +s.fontSize || 12)),
    bgAlpha: Math.max(0, Math.min(100, +s.opacity)) / 100,
    faded: isFaded(), fadedOpacity: Math.max(5, Math.min(100, +s.fadedOpacity || 30)) / 100,
    segs,
    line: { pct: ctxLen > 0 ? pct : 0, color: live ? (live.phase === 'read' ? '#42a5f5' : ctxColor(pct, s)) : ctxColor(pct, s) },
  };
}

// ---- Windows --------------------------------------------------------------------
let creatingUi = false;
let uiWin = null;

function push(win) {
  try {
    if (!win || win.isDestroyed() || win === uiWin) return;
    win.webContents.executeJavaScript('window.__tokbar && window.__tokbar(' + JSON.stringify(buildView()) + ')').catch(() => {});
  } catch (_) {}
}
function pushAll() {
  try { for (const w of BrowserWindow.getAllWindows()) push(w); } catch (_) {}
}

function openUi() {
  try {
    if (uiWin && !uiWin.isDestroyed()) {
      // Bring it back even if it was minimized, hidden or left on a screen
      // that's no longer connected (show() alone doesn't un-minimize on Windows).
      if (uiWin.isMinimized()) uiWin.restore();
      try {
        const { screen } = require('electron');
        const b = uiWin.getBounds();
        const onScreen = screen.getAllDisplays().some(d => {
          const a = d.workArea;
          return b.x + 100 > a.x && b.x < a.x + a.width - 100 && b.y + 50 > a.y && b.y < a.y + a.height - 50;
        });
        if (!onScreen) uiWin.center();
      } catch (_) {}
      uiWin.show();
      uiWin.setAlwaysOnTop(true); uiWin.focus(); uiWin.setAlwaysOnTop(false);
      return;
    }
    fs.mkdirSync(path.dirname(UI_FILE), { recursive: true });
    fs.writeFileSync(UI_FILE, uiHtml());
    creatingUi = true;
    try {
      uiWin = new BrowserWindow({
        width: 980, height: 760, title: 'Token Bar', backgroundColor: '#18181b', autoHideMenuBar: true,
        webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false },
      });
    } finally { creatingUi = false; }
    // The window only shows the local page; never let it go anywhere else.
    uiWin.webContents.on('will-navigate', e => e.preventDefault());
    uiWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    uiWin.on('closed', () => { uiWin = null; });
    uiWin.loadFile(UI_FILE);
  } catch (_) {}
}

function hookWindow(win) {
  try {
    if (creatingUi) return; // our own stats window gets no bar
    const wc = win.webContents;
    wc.on('did-finish-load', () => {
      wc.executeJavaScript(BAR_SCRIPT).then(() => push(win)).catch(() => {});
    });
    // The bar's gear button asks for the stats window through the console.
    wc.on('console-message', (e, _level, message) => {
      const msg = message !== undefined ? message : e && e.message;
      if (msg === '__TOKBAR_OPEN__') openUi();
    });
    wc.on('before-input-event', (e, input) => {
      if (settings.shortcut && input.type === 'keyDown' && input.control && input.alt && !input.shift &&
          String(input.key).toLowerCase() === 't') {
        e.preventDefault();
        openUi();
      }
    });
  } catch (_) {}
}

function heartbeat() {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(HEARTBEAT, JSON.stringify({ time: new Date().toISOString(), pid: process.pid }));
  } catch (_) {}
}

let wasFaded = false;
try {
  loadSettings(); loadData(); loadSendLog(); loadReplyLog();
  app.on('browser-window-created', (_e, win) => hookWindow(win));
  // The plugin rewrites tokens.json on every Send: everything up to now
  // (earlier replies included) is counted exactly, so drop our live extras.
  fs.watchFile(DATA_FILE, { interval: 1000 }, () => {
    loadData(); loadSendLog();
    pending = 0; lastActivity = Date.now();
    scanHistory().then(ch => { if (ch) pushAll(); }); // a send just changed the active chat
    pushAll();
  });
  fs.watchFile(SETTINGS_FILE, { interval: 1000 }, () => { loadSettings(); pushAll(); });
  setInterval(() => {
    const changed = pollLog();
    const f = isFaded();
    if (changed || f !== wasFaded) { wasFaded = f; pushAll(); }
  }, 500).unref();
  heartbeat();
  setInterval(heartbeat, 60000).unref();
  // First scan of saved chats shortly after launch (off the startup path), then
  // every 5 s; only chat files that changed are read again.
  setTimeout(() => { scanHistory().then(ch => { if (ch) pushAll(); }); }, 2500).unref();
  setInterval(() => { scanHistory().then(ch => { if (ch) pushAll(); }); }, 5000).unref();
} catch (_) {}

// ---- Stats & settings window --------------------------------------------------
// A local page (no internet) that reads the log files and writes settings.json.
// The bar picks up a saved setting within a second.
function uiHtml() {
  const cfg = { dir: DIR, defaults: DEFAULTS, prices: PRICES, version: VERSION };
  return UI_PAGE.replace('__CONFIG__', JSON.stringify(cfg).replace(/</g, '\\u003c'));
}

const UI_PAGE = String.raw`<!doctype html>
<html><head><meta charset="utf-8"><title>Token Bar</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:">
<style>
  :root { color-scheme: dark; }
  body { margin: 0; font: 14px/1.45 system-ui, "Segoe UI", sans-serif; background: #18181b; color: #e6e6e6; }
  header { display: flex; align-items: center; gap: 18px; padding: 14px 22px; border-bottom: 1px solid #2c2c31; position: sticky; top: 0; background: #18181b; }
  h1 { font-size: 17px; margin: 0; font-weight: 600; }
  nav button { background: none; border: 0; color: #a1a1aa; font: inherit; padding: 6px 10px; border-radius: 6px; cursor: pointer; }
  nav button.on { background: #2c2c31; color: #fff; }
  main { padding: 18px 22px 40px; max-width: 980px; }
  h2 { font-size: 14px; font-weight: 600; margin: 26px 0 10px; color: #d4d4d8; }
  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
  .card { background: #222226; border: 1px solid #2c2c31; border-radius: 10px; padding: 10px 12px; }
  .card .n { font-size: 21px; font-weight: 600; }
  .card .l { color: #a1a1aa; font-size: 12px; }
  .box { background: #222226; border: 1px solid #2c2c31; border-radius: 10px; padding: 12px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #2c2c31; }
  th { color: #a1a1aa; font-weight: 500; }
  td.r, th.r { text-align: right; font-variant-numeric: tabular-nums; }
  .muted { color: #8b8b94; font-size: 12px; }
  svg text { fill: #8b8b94; font-size: 10px; }
  .grid { display: grid; grid-template-columns: 220px 1fr; gap: 10px 16px; align-items: center; max-width: 640px; }
  .grid label { color: #d4d4d8; }
  select, input[type=number], input[type=text] { background: #222226; color: #e6e6e6; border: 1px solid #3a3a40; border-radius: 6px; padding: 5px 8px; font: inherit; }
  input[type=number] { width: 80px; }
  .checks { display: grid; grid-template-columns: repeat(2, minmax(240px, 1fr)); gap: 6px 16px; max-width: 640px; }
  .checks label { display: flex; gap: 8px; align-items: center; }
  .btn { background: #2c2c31; color: #e6e6e6; border: 1px solid #3a3a40; border-radius: 6px; padding: 6px 12px; font: inherit; cursor: pointer; }
  .warn { color: #fbbf24; font-size: 12px; }
  .saved { color: #4ade80; font-size: 12px; margin-left: 10px; }
</style></head>
<body>
<header><h1>Token Bar</h1>
  <nav><button data-tab="stats" class="on">Stats</button><button data-tab="settings">Settings</button></nav>
  <span id="saved" class="saved"></span>
</header>
<main id="stats"></main>
<main id="settings" hidden></main>
<script>
const CFG = __CONFIG__;
const fs = require('fs');
const path = require('path');
const F = n => path.join(CFG.dir, n);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

function readJson(f, dflt) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return dflt; } }
function csvSplit(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur); return out;
}
function readCsv(f) {
  try {
    const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean);
    const head = csvSplit(lines.shift() || '');
    return lines.map(l => { const v = csvSplit(l), o = {}; head.forEach((h, i) => { o[h] = v[i]; }); return o; });
  } catch (e) { return []; }
}
function settingsNow() { return Object.assign({}, CFG.defaults, readJson(F('settings.json'), {})); }
function fmt(n) {
  n = Math.round(n || 0);
  if (settingsNow().numberStyle === 'full') return n.toLocaleString('en-US');
  return n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n);
}
function money(x) { if (x > 0 && x < 0.01) return '<$0.01'; return '$' + (x >= 100 ? Math.round(x).toLocaleString('en-US') : x.toFixed(2)); }
const dayKey = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
function allPrices(s) {
  const p = Object.assign({}, CFG.prices);
  p.custom = { name: s.customName || 'Custom', in: +s.customIn || 0, out: +s.customOut || 0 };
  return p;
}

// ---------- Stats ----------
function barChart(days, color, colorOld) {
  const W = 920, H = 150, pad = 26, n = days.length, bw = (W - pad) / n;
  const max = Math.max(1, ...days.map(d => d.v));
  let s = '<svg viewBox="0 0 ' + W + ' ' + (H + 18) + '" width="100%">';
  s += '<text x="0" y="10">' + fmt(max) + '</text><text x="0" y="' + H + '">0</text>';
  days.forEach((d, i) => {
    const h = Math.round((H - 14) * d.v / max), x = pad + i * bw;
    s += '<rect x="' + (x + 1).toFixed(1) + '" y="' + (H - h) + '" width="' + Math.max(1, bw - 3).toFixed(1) + '" height="' + h + '" rx="2" fill="' + (i === n - 1 ? (color || '#8ab4f8') : (colorOld || '#5b7fc7')) + '"><title>' + esc(d.k) + ': ' + fmt(d.v) + ' tokens</title></rect>';
    if (i % 5 === 0 || i === n - 1) s += '<text x="' + (x + 1).toFixed(1) + '" y="' + (H + 14) + '">' + esc(d.k.slice(5)) + '</text>';
  });
  return s + '</svg>';
}
function lineChart(vals, color, unit) {
  if (vals.length < 2) return '<div class="muted">Not enough replies yet. Speeds appear here after a few replies.</div>';
  const W = 920, H = 120, pad = 30;
  const max = Math.max(...vals) * 1.1, min = 0;
  const pts = vals.map((v, i) => (pad + i * (W - pad) / (vals.length - 1)).toFixed(1) + ',' + (H - (v - min) / (max - min || 1) * (H - 10)).toFixed(1)).join(' ');
  return '<svg viewBox="0 0 ' + W + ' ' + (H + 4) + '" width="100%"><text x="0" y="10">' + max.toFixed(0) + '</text><text x="0" y="' + H + '">0 ' + unit + '</text>' +
    '<polyline points="' + pts + '" fill="none" stroke="' + color + '" stroke-width="2"/></svg>';
}

function renderStats() {
  const s = settingsNow();
  const data = readJson(F('tokens.json'), { lifetime: 0, chats: {} });
  const hist = readJson(F('history.json'), { total: 0, newestTokens: 0 });
  const u = readJson(F('usage.json'), null);
  const sends = readCsv(F('tokens-log.csv'));
  const cur = (data.current && data.current.tokens) || 0;
  const lifetime = hist.total > 0 ? hist.total + Math.max(0, cur - (hist.newestTokens || 0)) : (data.lifetime || 0);
  const today = dayKey(new Date());
  const perDay = {};
  for (const r of sends) { const t = new Date(r.time); if (!isNaN(t)) { const k = dayKey(t); perDay[k] = (perDay[k] || 0) + (+r.added || 0); } }

  if (!u) {
    document.getElementById('stats').innerHTML = '<div class="cards">' + card(fmt(lifetime), 'Lifetime tokens') + card(fmt(perDay[today] || 0), 'Today') + '</div>' +
      '<p class="muted">Reading your saved LM Studio chats for input/output counts. This takes a few seconds after LM Studio starts.</p>';
    return;
  }
  const D = k => u.days[k] || { in: 0, out: 0, n: 0 };
  const days = [];
  for (let i = 29; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); const k = dayKey(d); days.push({ k, in: D(k).in, out: D(k).out, n: D(k).n }); }
  const sum = (arr, f) => arr.reduce((a, d) => a + d[f], 0);
  const wk = days.slice(-7), td = D(today);
  const speeds = (u.speeds || []).map(x => x[1]).slice(-80);
  const avg = speeds.length ? speeds.reduce((a, b) => a + b, 0) / speeds.length : 0;

  let h = '<div class="cards">' +
    card(fmt(lifetime), 'Lifetime tokens (size of all chats)') +
    card(fmt(u.totals.in), 'Input, all time') + card(fmt(u.totals.out), 'Output, all time') +
    card(fmt(td.in) + ' / ' + fmt(td.out), 'Today in / out') +
    card(fmt(sum(wk, 'in')) + ' / ' + fmt(sum(wk, 'out')), 'Last 7 days in / out') +
    card(String(u.totals.replies), 'Model replies') +
    card(avg ? avg.toFixed(1) + ' t/s' : '-', 'Average writing speed') + '</div>' +
    '<p class="muted"><b>Input</b> is everything the model read to write each reply: your messages, the system prompt, files, tool results and the earlier chat, which it re-reads every time (this is also how paid APIs bill). <b>Output</b> is everything it wrote, thinking included. Counts come from LM Studio\'s own saved chats, so they cover every chat you have, including ones from before this tool. Chats you deleted aren\'t counted.</p>';

  h += '<h2>Output per day (last 30 days)</h2><div class="box">' + barChart(days.map(d => ({ k: d.k, v: d.out })), '#4ade80', '#22c55e') + '</div>';
  h += '<h2>Input per day (last 30 days)</h2><div class="box">' + barChart(days.map(d => ({ k: d.k, v: d.in })), '#8ab4f8', '#5b7fc7') + '</div>';
  h += '<h2>Writing speed, recent replies</h2><div class="box">' + lineChart(speeds, '#4ade80', 't/s') + '</div>';

  const models = Object.entries(u.models || {}).sort((a, b) => b[1].last - a[1].last);
  h += '<h2>By model</h2><div class="box"><table><tr><th>Model</th><th class="r">Replies</th><th class="r">Input</th><th class="r">Output</th><th class="r">Writing speed</th><th>Last used</th></tr>';
  if (!models.length) h += '<tr><td colspan="6" class="muted">Nothing yet.</td></tr>';
  for (const [name, m] of models) {
    h += '<tr><td>' + esc(name) + '</td><td class="r">' + m.n + '</td><td class="r">' + fmt(m.in) + '</td><td class="r">' + fmt(m.out) + '</td><td class="r">' +
      (m.tpsN ? (m.tpsSum / m.tpsN).toFixed(1) + ' t/s' : '-') + '</td><td>' + esc(m.last ? new Date(m.last).toLocaleString() : '') + '</td></tr>';
  }
  h += '</table></div>';

  const titles = {};
  for (const c of Object.values(data.chats || {})) if (c.title) titles[c.tokens] = c.title;
  const chats = (u.chats || []).slice(0, 15);
  h += '<h2>Biggest chats</h2><div class="box"><table><tr><th>Chat</th><th class="r">Size</th><th class="r">Input</th><th class="r">Output</th><th class="r">Replies</th><th>Last message</th></tr>';
  if (!chats.length) h += '<tr><td colspan="6" class="muted">Nothing yet.</td></tr>';
  for (const c of chats) {
    const name = c.name || titles[c.tokens] || '';
    h += '<tr><td>' + (name ? esc(name) : '<span class="muted">Untitled chat</span>') + '</td><td class="r">' + fmt(c.tokens) + '</td><td class="r">' + fmt(c.in) +
      '</td><td class="r">' + fmt(c.out) + '</td><td class="r">' + c.n + '</td><td>' + esc(c.t ? new Date(c.t).toLocaleString() : '') + '</td></tr>';
  }
  h += '</table></div>';

  const P = allPrices(s);
  const tot = { today: { i: td.in, o: td.out }, week: { i: sum(wk, 'in'), o: sum(wk, 'out') }, all: { i: u.totals.in, o: u.totals.out } };
  const cost = (t, p) => money((t.i * p.in + t.o * p.out) / 1e6);
  h += '<h2>What this would have cost in the cloud</h2><div class="box"><table><tr><th>Cloud model</th><th class="r">$ in / out per 1M</th><th class="r">Today</th><th class="r">Last 7 days</th><th class="r">All time</th></tr>';
  for (const [k, p] of Object.entries(P)) {
    h += '<tr' + (k === s.costModel ? ' style="color:#8ab4f8"' : '') + '><td>' + esc(p.name) + '</td><td class="r">$' + p.in + ' / $' + p.out + '</td><td class="r">' +
      cost(tot.today, p) + '</td><td class="r">' + cost(tot.week, p) + '</td><td class="r">' + cost(tot.all, p) + '</td></tr>';
  }
  h += '</table><p class="muted">Your cost running locally: $0 (plus electricity). Uses the input and output counts above at standard prices with no caching discounts. Cloud models use different tokenizers, so treat these as rough estimates. Prices are from December 2026; set your own under Settings → Cost comparison.</p></div>';

  h += '<p class="muted">Token Bar v' + esc(CFG.version || '') + ' · Data folder: ' + esc(CFG.dir) + ' <button class="btn" id="openDir">Open</button></p>';
  document.getElementById('stats').innerHTML = h;
  const od = document.getElementById('openDir');
  if (od) od.onclick = () => { try { require('electron').shell.openPath(CFG.dir); } catch (e) {} };
}
function card(n, l) { return '<div class="card"><div class="n">' + esc(n) + '</div><div class="l">' + esc(l) + '</div></div>'; }

// ---------- Settings ----------
const PARTS = [
  ['showChat', 'This chat tokens'], ['showInOut', 'Split into input / output'], ['showLifetime', 'Lifetime tokens'], ['showToday', 'Today\'s tokens'], ['showWeek', 'Last 7 days'],
  ['showContext', 'Context bar'], ['showModel', 'Model name'], ['showSpeedGraph', 'Speed graph'], ['showCost', 'Cloud cost comparison'],
  ['showLive', 'Live status (reading / writing)'], ['showTimeLeft', 'Time left while reading'],
];
function sel(key, opts, s) {
  return '<select data-k="' + key + '">' + opts.map(o => '<option value="' + esc(o[0]) + '"' + (String(s[key]) === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('') + '</select>';
}
function num(key, s, min, max, step) { return '<input type="number" data-k="' + key + '" value="' + esc(s[key]) + '" min="' + min + '" max="' + max + '" step="' + (step || 1) + '">'; }
function chk(key, label, s) { return '<label><input type="checkbox" data-k="' + key + '"' + (s[key] ? ' checked' : '') + '> ' + esc(label) + '</label>'; }

function renderSettings() {
  const s = settingsNow();
  const P = allPrices(s);
  let h = '<h2>Look</h2><div class="grid">' +
    '<label>Style</label>' + sel('style', [['full', 'Full bar'], ['compact', 'Compact (context % and speed)'], ['line', 'Thin line along the window edge']], s) +
    '<label>Position</label>' + sel('position', [['top-left', 'Top left'], ['top-center', 'Top center'], ['top-right', 'Top right'], ['bottom-left', 'Bottom left'], ['bottom-center', 'Bottom center'], ['bottom-right', 'Bottom right']], s) +
    '<label>Text size</label><span>' + num('fontSize', s, 8, 24) + ' px</span>' +
    '<label>Background opacity</label><span>' + num('opacity', s, 0, 100, 5) + ' %</span>' +
    '<label>Numbers</label>' + sel('numberStyle', [['short', 'Short (12.4k)'], ['full', 'Full (12,431)']], s) +
    '</div>';
  h += '<h2>Show on the bar</h2><div class="checks">' + PARTS.map(p => chk(p[0], p[1], s)).join('') + '</div>' +
    '<p class="muted">Compact style shows only the context bar and live status or speed. The thin line shows how full the context is (blue while the model reads).</p>';
  h += '<h2>Context bar colors</h2><div class="grid"><label>Orange from</label><span>' + num('warnAt', s, 1, 100) + ' % full</span>' +
    '<label>Red from</label><span>' + num('dangerAt', s, 1, 100) + ' % full</span></div>';
  h += '<h2>Fade when idle</h2><div class="checks">' + chk('fadeWhenIdle', 'Fade the bar when nothing is happening', s) + '</div><div class="grid" style="margin-top:8px">' +
    '<label>Fade after</label><span>' + num('fadeAfter', s, 3, 600) + ' seconds</span>' +
    '<label>Faded opacity</label><span>' + num('fadedOpacity', s, 5, 100, 5) + ' %</span></div>';
  h += '<h2>Cost comparison</h2><div class="grid"><label>Compare with</label>' +
    sel('costModel', Object.entries(P).map(([k, p]) => [k, p.name + ' ($' + p.in + ' / $' + p.out + ' per 1M)']), s) +
    '<label>Custom name</label><input type="text" data-k="customName" value="' + esc(s.customName) + '">' +
    '<label>Custom $ per 1M input</label>' + num('customIn', s, 0, 1000, 0.01) +
    '<label>Custom $ per 1M output</label>' + num('customOut', s, 0, 1000, 0.01) + '</div>';
  h += '<h2>Opening this window</h2><div class="checks">' + chk('showSettingsButton', 'Gear button on the bar', s) + chk('shortcut', 'Ctrl+Alt+T in LM Studio', s) + '</div>' +
    (!s.showSettingsButton && !s.shortcut ? '<p class="warn">With both off, the only way back here is deleting ' + esc(F('settings.json')) + '.</p>' : '');
  h += '<p style="margin-top:26px"><button class="btn" id="reset">Reset all to defaults</button></p>' +
    '<p class="muted">The in-chat status line (for people without the bar) is set in LM Studio: plugin settings for token-tracker.</p>';
  const el = document.getElementById('settings');
  el.innerHTML = h;
  el.querySelectorAll('[data-k]').forEach(inp => inp.addEventListener('change', () => {
    const cur = settingsNow(), k = inp.dataset.k;
    let v = inp.type === 'checkbox' ? inp.checked : inp.value;
    if (inp.type === 'number') { v = parseFloat(v); if (isNaN(v)) v = CFG.defaults[k]; }
    cur[k] = v;
    save(cur);
    if (k === 'showSettingsButton' || k === 'shortcut' || k === 'customName' || k === 'customIn' || k === 'customOut') renderSettings();
  }));
  document.getElementById('reset').onclick = () => { save(Object.assign({}, CFG.defaults)); renderSettings(); };
}
function save(s) {
  try {
    fs.mkdirSync(CFG.dir, { recursive: true });
    const tmp = F('settings.json.tmp');
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
    fs.renameSync(tmp, F('settings.json'));
    const el = document.getElementById('saved'); el.textContent = 'Saved';
    clearTimeout(save.t); save.t = setTimeout(() => { el.textContent = ''; }, 1500);
  } catch (e) { document.getElementById('saved').textContent = 'Could not save: ' + e.message; }
}

let tab = 'stats';
document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
  tab = b.dataset.tab;
  document.querySelectorAll('nav button').forEach(x => x.classList.toggle('on', x === b));
  document.getElementById('stats').hidden = tab !== 'stats';
  document.getElementById('settings').hidden = tab !== 'settings';
  if (tab === 'stats') renderStats(); else renderSettings();
});
renderStats();
setInterval(() => { if (tab === 'stats') renderStats(); }, 5000);
</script></body></html>`;

// ---- Start LM Studio as normal -------------------------------------------------
const target = path.join(ORIG, ORIG_MAIN);
try {
  require(target);
} catch (e) {
  if (e && e.code === 'ERR_REQUIRE_ESM') {
    import(pathToFileURL(target).href);
  } else {
    throw e;
  }
}
