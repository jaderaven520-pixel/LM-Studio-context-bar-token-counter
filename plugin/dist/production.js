"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/index.ts
var src_exports = {};
__export(src_exports, {
  globalConfig: () => globalConfig,
  main: () => main
});
function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {
    if (fs.existsSync(FILE)) {
      fs.copyFileSync(FILE, `${FILE}.damaged-${Date.now()}`);
    }
    return { version: 1, lifetime: 0, chats: {} };
  }
}
function save(store) {
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, FILE);
}
async function measure(ctl, userMessage) {
  const history = await ctl.pullHistory();
  try {
    history.append(userMessage);
  } catch (e) {
    ctl.debug("Could not append current message; counting history only.", e);
  }
  const messages = history.getMessagesArray();
  const firstPart = messages.slice(0, 2).map((m) => `${m.getRole()}:${m.getText()}`).join("\n");
  const chatKey = (0, import_crypto.createHash)("sha1").update(firstPart).digest("hex").slice(0, 16);
  const firstUser = messages.find((m) => m.getRole() === "user");
  const title = (firstUser?.getText() ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  let tokens = 0;
  let contextLength = 0;
  let model = "unknown";
  let estimated = false;
  try {
    const llm = await ctl.client.llm.model();
    model = llm.identifier ?? model;
    try {
      contextLength = await llm.getContextLength();
    } catch (e) {
      ctl.debug("Could not read context length.", e);
    }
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
function lmStudioHome() {
  try {
    const p = fs.readFileSync(path.join(os.homedir(), ".lmstudio-home-pointer"), "utf8").trim();
    if (p && fs.existsSync(p)) return p;
  } catch {
  }
  return path.join(os.homedir(), ".lmstudio");
}
function readConversation(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const num = (re2) => {
    const m2 = text.match(re2);
    return m2 ? parseInt(m2[1], 10) : 0;
  };
  let tin = 0, tout = 0;
  const re = /"stats"\s*:\s*\{([^{}]*)\}/g;
  let m;
  while (m = re.exec(text)) {
    const i = m[1].match(/"promptTokensCount"\s*:\s*(\d+)/);
    const o = m[1].match(/"predictedTokensCount"\s*:\s*(\d+)/);
    tin += i ? parseInt(i[1], 10) : 0;
    tout += o ? parseInt(o[1], 10) : 0;
  }
  return {
    tc: num(/"tokenCount"\s*:\s*(\d+)/),
    t: Math.max(num(/"userLastMessagedAt"\s*:\s*(\d+)/), num(/"assistantLastMessagedAt"\s*:\s*(\d+)/)),
    in: tin,
    out: tout
  };
}
function historyTotals() {
  try {
    const h = JSON.parse(fs.readFileSync(path.join(DIR, "history.json"), "utf8"));
    if (Date.now() - (h.at || 0) < 5 * 60 * 1e3 && h.total > 0) {
      return { total: h.total, newestTokens: h.newestTokens || 0, in: h.in || 0, out: h.out || 0, chatIn: h.chatIn || 0, chatOut: h.chatOut || 0 };
    }
  } catch {
  }
  const r = { total: 0, newestTokens: 0, in: 0, out: 0, chatIn: 0, chatOut: 0 };
  let newestT = 0;
  const seen = /* @__PURE__ */ new Set();
  const walk = (dir) => {
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) walk(fp);
      else if (e.name.endsWith(".json")) {
        seen.add(fp);
        let mtime = 0;
        try {
          mtime = fs.statSync(fp).mtimeMs;
        } catch {
          continue;
        }
        let c = convCache.get(fp);
        if (!c || c.mtime !== mtime) {
          const x = readConversation(fp);
          if (!x) continue;
          c = { mtime, ...x };
          convCache.set(fp, c);
        }
        r.total += c.tc;
        r.in += c.in;
        r.out += c.out;
        const t = c.t || c.mtime;
        if (t > newestT) {
          newestT = t;
          r.newestTokens = c.tc;
          r.chatIn = c.in;
          r.chatOut = c.out;
        }
      }
    }
  };
  walk(CONV_ROOT);
  for (const k of [...convCache.keys()]) if (!seen.has(k)) convCache.delete(k);
  return r;
}
function fmt(n) {
  return n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n);
}
function barRemovedByUpdate() {
  try {
    return Date.now() - fs.statSync(HEARTBEAT).mtimeMs > 3 * 60 * 1e3;
  } catch {
    return false;
  }
}
function barIsRunning() {
  try {
    return Date.now() - fs.statSync(HEARTBEAT).mtimeMs < 3 * 60 * 1e3;
  } catch {
    return false;
  }
}
function todayTokens() {
  let sum = 0;
  try {
    const now = /* @__PURE__ */ new Date();
    for (const line of fs.readFileSync(LOG, "utf8").split(/\r?\n/).slice(1)) {
      const f = line.split(",");
      const t = new Date(f[0]);
      if (f.length < 6 || isNaN(t.getTime())) continue;
      if (t.getFullYear() === now.getFullYear() && t.getMonth() === now.getMonth() && t.getDate() === now.getDate()) {
        sum += parseInt(f[3], 10) || 0;
      }
    }
  } catch {
  }
  return sum;
}
async function preprocess(ctl, userMessage) {
  try {
    let config;
    try {
      config = ctl.getGlobalPluginConfig(globalConfig);
    } catch (e) {
      ctl.debug("Could not read plugin settings; using defaults.", e);
    }
    const get = (key, dflt) => {
      try {
        const v = config?.get(key);
        return v === void 0 ? dflt : v;
      } catch {
        return dflt;
      }
    };
    const m = await measure(ctl, userMessage);
    const store = load();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const previous = store.chats[m.chatKey]?.tokens ?? 0;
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
      updated: now
    };
    save(store);
    if (!fs.existsSync(LOG)) {
      fs.writeFileSync(LOG, "time,chat,chat_tokens,added,lifetime,context_length,model\n");
    }
    fs.appendFileSync(
      LOG,
      `${now},${m.chatKey},${m.tokens},${delta},${store.lifetime},${m.contextLength},"${m.model}"
`
    );
    if (!warnedThisSession && get("warnBarMissing", true) && barRemovedByUpdate()) {
      warnedThisSession = true;
      try {
        ctl.createStatus({
          status: "error",
          text: "Token Bar: an LM Studio update removed the bar (your numbers are safe). Close LM Studio and run repair-after-update.bat to bring it back."
        });
      } catch (e) {
        ctl.debug("Could not show the Token Bar warning.", e);
      }
    }
    const mode = get("chatStatus", "auto");
    if (mode === "always" || mode === "auto" && !barIsRunning()) {
      const h = historyTotals();
      const io = (i, o) => get("statusInOut", true) && (h.in > 0 || h.out > 0) ? ` (in ${fmt(i)} \xB7 out ${fmt(o)})` : "";
      const parts = [`This chat: ${m.estimated ? "~" : ""}${fmt(m.tokens)} tok${io(h.chatIn, h.chatOut)}`];
      if (get("statusContext", true) && m.contextLength > 0) {
        parts.push(`${Math.min(100, Math.round(100 * m.tokens / m.contextLength))}% of ${fmt(m.contextLength)} context`);
      }
      if (get("statusLifetime", true)) {
        const life = h.total > 0 ? h.total + Math.max(0, m.tokens - h.newestTokens) : store.lifetime;
        parts.push(`Lifetime: ${fmt(life)}${io(h.in, h.out)}`);
      }
      if (get("statusToday", true)) parts.push(`Today: ${fmt(todayTokens())}`);
      try {
        ctl.createStatus({ status: "done", text: parts.join(" \xB7 ") });
      } catch (e) {
        ctl.debug("Could not show the status line.", e);
      }
    }
  } catch (e) {
    ctl.debug("Token tracker failed.", e);
  }
  return userMessage;
}
async function main(context) {
  context.withGlobalConfigSchematics(globalConfig);
  context.withPromptPreprocessor(preprocess);
}
var import_sdk, import_crypto, fs, os, path, DIR, FILE, LOG, HEARTBEAT, globalConfig, CONV_ROOT, convCache, warnedThisSession;
var init_src = __esm({
  "src/index.ts"() {
    "use strict";
    import_sdk = require("@lmstudio/sdk");
    import_crypto = require("crypto");
    fs = __toESM(require("fs"));
    os = __toESM(require("os"));
    path = __toESM(require("path"));
    DIR = path.join(os.homedir(), "TokenTracker");
    FILE = path.join(DIR, "tokens.json");
    LOG = path.join(DIR, "tokens-log.csv");
    HEARTBEAT = path.join(DIR, "bar-running.json");
    globalConfig = (0, import_sdk.createConfigSchematics)().field(
      "chatStatus",
      "select",
      {
        displayName: "Show token count in chat",
        hint: "A status line above each reply. Auto shows it only when the Token Bar isn't installed.",
        options: [
          { value: "auto", displayName: "Auto (only without the Token Bar)" },
          { value: "always", displayName: "Always" },
          { value: "never", displayName: "Never" }
        ]
      },
      "auto"
    ).field("statusContext", "boolean", { displayName: "In chat: how full the context is" }, true).field("statusLifetime", "boolean", { displayName: "In chat: lifetime tokens" }, true).field("statusInOut", "boolean", { displayName: "In chat: split into input / output" }, true).field("statusToday", "boolean", { displayName: "In chat: today's tokens" }, true).field(
      "warnBarMissing",
      "boolean",
      {
        displayName: "Warn when an LM Studio update removed the Token Bar",
        hint: "Shows a one-time note in the chat with how to bring the bar back."
      },
      true
    ).field(
      "saveChatNames",
      "boolean",
      {
        displayName: "Save chat names for the stats page",
        hint: "Keeps the first 60 characters of each chat's first message in TokenTracker\\tokens.json, on your PC only."
      },
      true
    ).build();
    CONV_ROOT = path.join(lmStudioHome(), "conversations");
    convCache = /* @__PURE__ */ new Map();
    warnedThisSession = false;
  }
});

// .lmstudio/entry.ts
var import_sdk2 = __toESM(require("@lmstudio/sdk"));
var clientIdentifier = process.env.LMS_PLUGIN_CLIENT_IDENTIFIER;
var clientPasskey = process.env.LMS_PLUGIN_CLIENT_PASSKEY;
var baseUrl = process.env.LMS_PLUGIN_BASE_URL;
var client = new import_sdk2.LMStudioClient({ clientIdentifier, clientPasskey, baseUrl });
globalThis.__LMS_PLUGIN_CONTEXT = true;
var promptPreprocessorSet = false;
var globalConfigSchematicsSet = false;
var selfRegistrationHost = client.plugins.getSelfRegistrationHost();
var pluginContext = {
  withPromptPreprocessor: (p) => {
    if (promptPreprocessorSet) throw new Error("PromptPreprocessor already registered");
    promptPreprocessorSet = true;
    selfRegistrationHost.setPromptPreprocessor(p);
    return pluginContext;
  },
  withGlobalConfigSchematics: (c) => {
    if (globalConfigSchematicsSet) throw new Error("Global config schematics already registered");
    globalConfigSchematicsSet = true;
    selfRegistrationHost.setGlobalConfigSchematics(c);
    return pluginContext;
  },
  withConfigSchematics: () => pluginContext,
  withPredictionLoopHandler: () => pluginContext,
  withToolsProvider: () => pluginContext,
  withGenerator: () => pluginContext
};
Promise.resolve().then(() => (init_src(), src_exports)).then(async (m) => {
  await m.main(pluginContext);
}).then(() => selfRegistrationHost.initCompleted()).catch((e) => {
  console.error("Failed to execute the main function of the plugin.");
  console.error(e);
});
