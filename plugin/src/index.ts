// Token Tracker plugin for LM Studio
// Counts the tokens in the current chat (and how full the context window is)
// every time you press Send, and keeps a lifetime total.
// Everything is saved OUTSIDE LM Studio, in %USERPROFILE%\TokenTracker\,
// so an LM Studio update can never wipe the numbers.
// Without the Token Bar installed (e.g. installed from LM Studio Hub), it can
// also show the numbers as a status line above each reply.

import {
  createConfigSchematics,
  type ChatMessage,
  type PluginContext,
  type PromptPreprocessorController,
} from "@lmstudio/sdk";
import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const DIR = path.join(os.homedir(), "TokenTracker");
const FILE = path.join(DIR, "tokens.json");
const LOG = path.join(DIR, "tokens-log.csv");
const HEARTBEAT = path.join(DIR, "bar-running.json"); // written by the Token Bar while LM Studio runs

// Settings shown in LM Studio's plugin settings for token-tracker.
export const globalConfig = createConfigSchematics()
  .field(
    "chatStatus",
    "select",
    {
      displayName: "Show token count in chat",
      hint: "A status line above each reply. Auto shows it only when the Token Bar isn't installed.",
      options: [
        { value: "auto", displayName: "Auto (only without the Token Bar)" },
        { value: "always", displayName: "Always" },
        { value: "never", displayName: "Never" },
      ],
    },
    "auto",
  )
  .field("statusContext", "boolean", { displayName: "In chat: how full the context is" }, true)
  .field("statusLifetime", "boolean", { displayName: "In chat: lifetime tokens" }, true)
  .field("statusInOut", "boolean", { displayName: "In chat: split into input / output" }, true)
  .field("statusToday", "boolean", { displayName: "In chat: today's tokens" }, true)
  .field(
    "warnBarMissing",
    "boolean",
    {
      displayName: "Warn when an LM Studio update removed the Token Bar",
      hint: "Shows a one-time note in the chat with how to bring the bar back.",
    },
    true,
  )
  .field(
    "saveChatNames",
    "boolean",
    {
      displayName: "Save chat names for the stats page",
      hint: "Keeps the first 60 characters of each chat's first message in TokenTracker\\tokens.json, on your PC only.",
    },
    true,
  )
  .build();

interface Store {
  version: 1;
  lifetime: number;
  chats: Record<string, { tokens: number; updated: string; title?: string }>;
  current?: {
    chat: string;
    tokens: number;
    contextLength: number;
    model: string;
    estimated: boolean;
    updated: string;
  };
}

function load(): Store {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {
    // If the file exists but is damaged, keep a copy instead of overwriting it.
    if (fs.existsSync(FILE)) {
      fs.copyFileSync(FILE, `${FILE}.damaged-${Date.now()}`);
    }
    return { version: 1, lifetime: 0, chats: {} };
  }
}

function save(store: Store) {
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, FILE); // atomic replace: never leaves a half-written file
}

async function measure(ctl: PromptPreprocessorController, userMessage: ChatMessage) {
  const history = await ctl.pullHistory(); // earlier messages in this chat
  try {
    history.append(userMessage); // include the message being sent now
  } catch (e) {
    ctl.debug("Could not append current message; counting history only.", e);
  }

  const messages = history.getMessagesArray();
  // A chat is identified by its first two messages (LM Studio does not give
  // plugins a chat ID).
  const firstPart = messages
    .slice(0, 2)
    .map((m) => `${m.getRole()}:${m.getText()}`)
    .join("\n");
  const chatKey = createHash("sha1").update(firstPart).digest("hex").slice(0, 16);
  const firstUser = messages.find((m) => m.getRole() === "user");
  const title = (firstUser?.getText() ?? "").replace(/\s+/g, " ").trim().slice(0, 60);

  let tokens = 0;
  let contextLength = 0;
  let model = "unknown";
  let estimated = false;
  try {
    const llm = await ctl.client.llm.model(); // the currently loaded model
    model = llm.identifier ?? model;
    try {
      contextLength = await llm.getContextLength();
    } catch (e) {
      ctl.debug("Could not read context length.", e);
    }
    // Exact count: format the chat the way the model sees it, then tokenize.
    const formatted = await llm.applyPromptTemplate(history);
    tokens = await llm.countTokens(formatted);
  } catch (e) {
    ctl.debug("Exact token count failed; using an estimate (4 characters = 1 token).", e);
    const text = messages.map((m) => m.getText()).join("\n");
    tokens = Math.ceil(text.length / 4);
    estimated = true;
  }
  return { chatKey, title, tokens, contextLength, model, estimated };
}

const CONV_ROOT = path.join(lmStudioHome(), "conversations");
const convCache = new Map<string, { mtime: number; tc: number; t: number; in: number; out: number }>();

function lmStudioHome(): string {
  try {
    const p = fs.readFileSync(path.join(os.homedir(), ".lmstudio-home-pointer"), "utf8").trim();
    if (p && fs.existsSync(p)) return p;
  } catch {
    // fall through
  }
  return path.join(os.homedir(), ".lmstudio");
}

// One saved chat: its size ("tokenCount"), when it was last used, and the
// input/output of every model reply in it (genInfo.stats promptTokensCount /
// predictedTokensCount).
function readConversation(file: string): { tc: number; t: number; in: number; out: number } | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const num = (re: RegExp) => {
    const m = text.match(re);
    return m ? parseInt(m[1], 10) : 0;
  };
  let tin = 0, tout = 0;
  const re = /"stats"\s*:\s*\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const i = m[1].match(/"promptTokensCount"\s*:\s*(\d+)/);
    const o = m[1].match(/"predictedTokensCount"\s*:\s*(\d+)/);
    tin += i ? parseInt(i[1], 10) : 0;
    tout += o ? parseInt(o[1], 10) : 0;
  }
  return {
    tc: num(/"tokenCount"\s*:\s*(\d+)/),
    t: Math.max(num(/"userLastMessagedAt"\s*:\s*(\d+)/), num(/"assistantLastMessagedAt"\s*:\s*(\d+)/)),
    in: tin,
    out: tout,
  };
}

interface Totals { total: number; newestTokens: number; in: number; out: number; chatIn: number; chatOut: number }

// Tokens across every saved chat. Prefers history.json (kept fresh by the
// Token Bar) and otherwise reads the conversations folder itself, caching by
// file mtime so repeated sends stay cheap.
function historyTotals(): Totals {
  try {
    const h = JSON.parse(fs.readFileSync(path.join(DIR, "history.json"), "utf8"));
    if (Date.now() - (h.at || 0) < 5 * 60 * 1000 && h.total > 0) {
      return { total: h.total, newestTokens: h.newestTokens || 0, in: h.in || 0, out: h.out || 0, chatIn: h.chatIn || 0, chatOut: h.chatOut || 0 };
    }
  } catch {
    // no bar running; read the chats ourselves
  }
  const r: Totals = { total: 0, newestTokens: 0, in: 0, out: 0, chatIn: 0, chatOut: 0 };
  let newestT = 0;
  const seen = new Set<string>();
  const walk = (dir: string) => {
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) walk(fp);
      else if (e.name.endsWith(".json")) {
        seen.add(fp);
        let mtime = 0;
        try { mtime = fs.statSync(fp).mtimeMs; } catch { continue; }
        let c = convCache.get(fp);
        if (!c || c.mtime !== mtime) {
          const x = readConversation(fp);
          if (!x) continue;
          c = { mtime, ...x };
          convCache.set(fp, c);
        }
        r.total += c.tc; r.in += c.in; r.out += c.out;
        const t = c.t || c.mtime;
        if (t > newestT) { newestT = t; r.newestTokens = c.tc; r.chatIn = c.in; r.chatOut = c.out; }
      }
    }
  };
  walk(CONV_ROOT);
  for (const k of [...convCache.keys()]) if (!seen.has(k)) convCache.delete(k);
  return r;
}

function fmt(n: number) {
  return n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n);
}

// The Token Bar writes bar-running.json every minute while LM Studio runs, and
// uninstall.bat deletes it. If the file exists but has gone stale while LM Studio
// (and so this plugin) is running, an LM Studio update has removed the bar.
let warnedThisSession = false;
function barRemovedByUpdate() {
  try {
    return Date.now() - fs.statSync(HEARTBEAT).mtimeMs > 3 * 60 * 1000;
  } catch {
    return false; // never installed, or uninstalled on purpose
  }
}

function barIsRunning() {
  try {
    return Date.now() - fs.statSync(HEARTBEAT).mtimeMs < 3 * 60 * 1000;
  } catch {
    return false;
  }
}

function todayTokens() {
  let sum = 0;
  try {
    const now = new Date();
    for (const line of fs.readFileSync(LOG, "utf8").split(/\r?\n/).slice(1)) {
      const f = line.split(",");
      const t = new Date(f[0]);
      if (f.length < 6 || isNaN(t.getTime())) continue;
      if (t.getFullYear() === now.getFullYear() && t.getMonth() === now.getMonth() && t.getDate() === now.getDate()) {
        sum += parseInt(f[3], 10) || 0;
      }
    }
  } catch {
    // no log yet
  }
  return sum;
}

async function preprocess(ctl: PromptPreprocessorController, userMessage: ChatMessage) {
  try {
    let config: { get(key: never): unknown } | undefined;
    try {
      config = ctl.getGlobalPluginConfig(globalConfig);
    } catch (e) {
      ctl.debug("Could not read plugin settings; using defaults.", e);
    }
    const get = <T,>(key: string, dflt: T): T => {
      try {
        const v = config?.get(key as never);
        return v === undefined ? dflt : (v as T);
      } catch {
        return dflt;
      }
    };
    const m = await measure(ctl, userMessage);
    const store = load();
    const now = new Date().toISOString();
    const previous = store.chats[m.chatKey]?.tokens ?? 0;
    // Only growth counts toward lifetime, so re-sending the same chat
    // never double-counts. The model's last reply is included here, on the
    // next send, because plugins get no hook after a reply finishes.
    const delta = Math.max(0, m.tokens - previous);
    store.lifetime += delta;
    const oldTitle = store.chats[m.chatKey]?.title;
    store.chats[m.chatKey] = { tokens: m.tokens, updated: now };
    if (get("saveChatNames", true) && (oldTitle || m.title)) store.chats[m.chatKey].title = oldTitle || m.title;
    store.current = {
      chat: m.chatKey,
      tokens: m.tokens,
      contextLength: m.contextLength,
      model: m.model,
      estimated: m.estimated,
      updated: now,
    };
    save(store);
    if (!fs.existsSync(LOG)) {
      fs.writeFileSync(LOG, "time,chat,chat_tokens,added,lifetime,context_length,model\n");
    }
    fs.appendFileSync(
      LOG,
      `${now},${m.chatKey},${m.tokens},${delta},${store.lifetime},${m.contextLength},"${m.model}"\n`,
    );

    // One note per LM Studio session if an update removed the bar.
    if (!warnedThisSession && get("warnBarMissing", true) && barRemovedByUpdate()) {
      warnedThisSession = true;
      try {
        ctl.createStatus({
          status: "error",
          text: "Token Bar: an LM Studio update removed the bar (your numbers are safe). Close LM Studio and run repair-after-update.bat to bring it back.",
        });
      } catch (e) {
        ctl.debug("Could not show the Token Bar warning.", e);
      }
    }

    // Status line in the chat, for people without the Token Bar.
    const mode = get<string>("chatStatus", "auto");
    if (mode === "always" || (mode === "auto" && !barIsRunning())) {
      const h = historyTotals();
      const io = (i: number, o: number) => (get("statusInOut", true) && (h.in > 0 || h.out > 0) ? ` (in ${fmt(i)} · out ${fmt(o)})` : "");
      const parts = [`This chat: ${m.estimated ? "~" : ""}${fmt(m.tokens)} tok${io(h.chatIn, h.chatOut)}`];
      if (get("statusContext", true) && m.contextLength > 0) {
        parts.push(`${Math.min(100, Math.round((100 * m.tokens) / m.contextLength))}% of ${fmt(m.contextLength)} context`);
      }
      if (get("statusLifetime", true)) {
        const life = h.total > 0 ? h.total + Math.max(0, m.tokens - h.newestTokens) : store.lifetime;
        parts.push(`Lifetime: ${fmt(life)}${io(h.in, h.out)}`);
      }
      if (get("statusToday", true)) parts.push(`Today: ${fmt(todayTokens())}`);
      try {
        ctl.createStatus({ status: "done", text: parts.join(" · ") });
      } catch (e) {
        ctl.debug("Could not show the status line.", e);
      }
    }
  } catch (e) {
    // Never block the user's message because of the tracker.
    ctl.debug("Token tracker failed.", e);
  }
  return userMessage; // unchanged; other plugins' preprocessors still run
}

export async function main(context: PluginContext) {
  context.withGlobalConfigSchematics(globalConfig);
  context.withPromptPreprocessor(preprocess);
}
