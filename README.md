# LM Studio Token Bar

A small bar at the top of the LM Studio window that shows how many tokens you're using:

![The Token Bar at the top of LM Studio](docs/bar-preview.svg)

<!-- Replace with a real screenshot: save it as docs/screenshot.png and change the line above to ![The Token Bar in LM Studio](docs/screenshot.png) -->

- **This chat**: tokens in the current conversation, counted with the loaded model's own tokenizer and chat template, exactly as the model sees it.
- **Lifetime**: tokens across *every* chat saved in LM Studio, read straight from your chat files, so it counts chats from before you installed this. Re-checked on startup and once an hour.
- **Today** and **Last 7 days**: tokens sent since you installed the tracker.
- **Context**: how full the model's context window is. Green, then orange and red at levels you choose.
- **Live status** while the model works: `Reading 60% · ~8 s left` (blue), then `Writing 890 tok · 28.9 t/s` (green). The numbers climb as the reply is written.
- **Speed graph**: a tiny graph of writing speed over your recent replies.
- **Model name** and **cloud cost comparison** (`≈ $0.42 on Claude Sonnet 5.5`): what the chat would have cost on a paid API.
- **⚙ Stats & settings window** (click the gear or press **Ctrl+Alt+T**): charts of tokens per day, speed history, per-model speeds, your biggest chats, cloud cost totals, and every setting.
- A `~` in front of the chat number means the exact count failed and it's an estimate (4 characters ≈ 1 token).

Every part can be turned on or off.

Everything stays on your computer. It makes no network requests and sends nothing anywhere.

> Windows only. Tested with LM Studio 0.4.31 on Windows 11. Not affiliated with or endorsed by LM Studio.

---

## Install

You need **Node.js** (the LTS version from [nodejs.org](https://nodejs.org)).

1. Download the latest zip from the [Releases page](../../releases) and unzip it anywhere. (Or **Code → Download ZIP** for the newest code.)
2. Close LM Studio.
3. Double-click **`install.bat`**.
4. Open LM Studio, and turn on **token-tracker** in your chat's plugins.
5. Send a message. The bar fills in.

The numbers update live while the model writes. The exact count, done with the model's tokenizer, happens each time you press **Send**; the live numbers come from LM Studio's server log and are corrected by that exact count.

## Settings

Open the window with the **⚙** on the bar or **Ctrl+Alt+T** in LM Studio, then go to **Settings**. Changes apply within a second.

| Setting | Options |
|---|---|
| Style | Full bar, compact (context % and speed only), or a thin line along the window edge |
| Position | Top or bottom; left, center or right |
| Show on the bar | This chat, input/output split, lifetime, today, last 7 days, context bar, model name, speed graph, cloud cost, live status, time left |
| Context bar colors | % full where it turns orange and red (default 70 and 90) |
| Look | Text size, background opacity, short (12.4k) or full (12,431) numbers |
| Fade when idle | Fade the bar after some seconds without activity, and how faded |
| Cost comparison | GPT-6.3 Astra, GPT-6.2 Sol, Claude Opus 5.5, Claude Sonnet 5.5, Gemini 3.1 Pro, Gemini 3.5 Flash, or your own prices |
| Opening the window | Gear button and/or Ctrl+Alt+T |

Settings are saved in `%USERPROFILE%\TokenTracker\settings.json`. Delete that file to get the defaults back.

The plugin has its own settings in LM Studio (plugin settings for **token-tracker**): an in-chat status line (Auto / Always / Never, plus which numbers it shows) and whether to save chat names for the stats page.

## After every LM Studio update

LM Studio updates remove the bar (your numbers are kept). The plugin notices and shows a note in the chat. Close LM Studio and double-click **`repair-after-update.bat`**.

## Uninstall

Double-click **`uninstall.bat`**. It puts LM Studio back exactly as it was and removes the plugin. Your numbers are kept in `%USERPROFILE%\TokenTracker\`; delete that folder if you don't want them.

---

## What's in this repo

| Path | What it is |
|---|---|
| `install.bat` | First-time install: the plugin, then the bar |
| `repair-after-update.bat` | Brings the bar back after an LM Studio update |
| `uninstall.bat` | Removes the bar and the plugin |
| `scripts/install-plugin.ps1` | Installs the token-tracker plugin into LM Studio's plugins folder |
| `scripts/install-bar.ps1` | Patches LM Studio's startup so the bar shows. Safe to run any number of times |
| `scripts/uninstall.ps1` | Undoes both |
| `patch/tokbar-main.cjs` | The startup hook: the bar, live progress, and the stats & settings window |
| `docs/` | Pictures for this README |
| `.github/` | Bug report forms, and the job that builds the release zip |
| `plugin/` | The token-tracker plugin: source in `src/`, ready-built file in `dist/` |

## Where your numbers live

`%USERPROFILE%\TokenTracker\`, outside LM Studio, so updates and uninstalls never touch it.

- `tokens.json`: the current numbers. The bar reads this file.
- `tokens-log.csv`: one line per message sent (time, chat, chat tokens, tokens added, lifetime, context length, model). If `tokens.json` is ever lost, the last `lifetime` value here is your total.
- `replies-log.csv`: one line per model reply (time, chat, model, new prompt tokens, reading speed, reply tokens, writing speed, total context). Used for the speed graph, per-model speeds and cloud costs.
- `settings.json`: your bar settings.
- `history.json` and `usage.json`: totals worked out from LM Studio's saved chats (`.lmstudio\conversations\`): input, output, per day, per model and per chat. Rebuilt automatically; safe to delete.
- `bar-running.json`: updated every minute while the bar runs, so the plugin knows not to show its in-chat status line.
- `history.json`: the last scan of your chat folder (total tokens across all chats). Refreshed by the bar; read by the stats window and the plugin.
- `ui\token-bar.html`: the stats & settings page (rewritten each time the window opens).
- `tokens.json.damaged-<time>`: only appears if `tokens.json` was ever corrupted. The plugin keeps a copy instead of overwriting it.

---

## How it works

There are two independent parts. Either can break without affecting the other or your numbers.

### 1. The counter (an LM Studio plugin)

The plugin registers a **prompt preprocessor**, which LM Studio calls every time you press Send. It never changes your message; it only measures it. Preprocessors chain, so it works alongside other plugins.

On each Send it:

1. Gets the chat so far (`ctl.pullHistory()`) and adds the message being sent.
2. Formats it with the loaded model's chat template (`applyPromptTemplate`) and counts it with the model's tokenizer (`countTokens`). That's **This chat**.
3. Reads the model's context length. That's the **Context** bar.
4. Identifies the chat by hashing its first two messages (LM Studio gives plugins no chat ID).
5. Adds only the chat's *growth* since last time to **Lifetime**, so re-sending never double-counts.
6. Writes `tokens.json` safely (write to a temp file, then rename) and appends to `tokens-log.csv`.
7. Catches every error, so your message is always sent normally.

`scripts/install-plugin.ps1` copies the plugin into `%USERPROFILE%\.lmstudio\extensions\plugins\local\token-tracker` (or wherever `%USERPROFILE%\.lmstudio-home-pointer` says LM Studio's data folder is) and runs `npm install` there, so it loads with LM Studio like any other plugin. Plugins live in your user folder, so LM Studio updates don't remove it.

**Developing the plugin:** in `plugin/`, run `npm install` then `lms dev`. That loads your working copy while the terminal is open. To rebuild `dist/production.js`, copy `.lmstudio/dev.js` (created by `lms dev`) over it.

### 2. The bar (a patch to LM Studio's startup)

LM Studio is an Electron app. Electron starts the app described by `resources\app.asar` or, if that file doesn't exist, the `resources\app` folder, using the `"main"` file named in its `package.json`. The installer handles both layouts:

- **Folder layout** (current LM Studio, e.g. 0.4.31): LM Studio's code is a plain `resources\app` folder. The installer saves LM Studio's `package.json` as `package.tokbar-orig.json`, changes `"main"` to `tokbar-main.cjs`, and copies the hook in. Nothing is moved or renamed, because LM Studio finds some of its own files by the exact path `resources\app\...` (moving the folder breaks GPU detection).
- **Archive layout** (older LM Studio): the installer renames `app.asar` to `app-orig.asar` (and `app.asar.unpacked` to match), then creates `resources\app` with a copy of LM Studio's `package.json` pointing at the hook. LM Studio's own `package.json` is read straight out of the archive.

When LM Studio starts, the hook:

- adds the bar to every LM Studio window once its page loads. The bar ignores the mouse (`pointer-events: none`), so it never blocks clicks;
- checks `%USERPROFILE%\TokenTracker\tokens.json` once a second and sends new numbers to the bar;
- reads new lines from LM Studio's server log (`.lmstudio\server-logs\`) twice a second. llama.cpp writes progress there every few seconds (`prompt processing ... progress = 0.92`, `n_gen = 890, tg = 28.9 t/s`), which drives the live status and adds the reply's tokens until the next Send. If the log isn't there, the bar works as before, just without live updates;
- then starts LM Studio exactly as normal from its original start file.

The ⚙ window is a normal LM Studio-owned window showing a local page from `TokenTracker\ui\`. It can't navigate anywhere else or open links, and it only reads the log files above and writes `settings.json`.

**Lifetime** is not a counter that only goes up. On startup, and once an hour, the bar reads `<LM Studio>\conversations\*.json` and adds up each chat's `tokenCount` (LM Studio stores one per chat). It reads only the first 16 KB of each file, where that number sits, so scanning hundreds of chats takes a fraction of a second. The live chat is topped up from the plugin's exact count until LM Studio saves it. Because the number is read fresh each time rather than accumulated, restarting LM Studio never double-counts it.

**Input and output** come from LM Studio's saved chat files. Every model reply in them records `promptTokensCount` (input), `predictedTokensCount` (output), its speed, its model and a timestamp. The hook re-reads a chat file only when it changes, on a background thread, so LM Studio isn't slowed down. While a reply is being written, the live numbers from the server log fill the gap until LM Studio saves the chat. Chats you delete in LM Studio drop out of these counts, and requests that don't go through a chat (other apps using LM Studio's server, sub-agents) aren't counted.

**Cloud cost** is worked out per reply the way an API would bill it: the whole prompt as input plus the reply as output, at the standard price (no caching discounts). Cloud models use different tokenizers, so it's a rough estimate. Prices are from the providers' pricing pages in December 2026; use custom prices if they change.

Everything in the hook is wrapped in try/catch, so a bar problem can't stop LM Studio from opening.

**Why updates remove it:** the updater replaces LM Studio's files, including the edited `package.json` (or puts a fresh `app.asar` back). LM Studio then simply runs unpatched until you run `repair-after-update.bat`.

---

## LM Studio Hub version

LM Studio Hub only hosts plugins, so the Hub version is just the counter. People who install it from the Hub get the in-chat status line instead of the bar (`This chat: 12.4k tok · 38% of 32.8k context · Lifetime: 1.27M · Today: 84k`), and can come here for the full bar.

To publish it:

1. In `plugin/manifest.json`, change `"owner": "local"` to your LM Studio Hub username.
2. Open a terminal in the `plugin` folder and run `lms login`, then `lms push`.
3. Change the owner back to `local` before running `install.bat` yourself, or install from the Hub instead.

## Troubleshooting

- **LM Studio won't start after installing or updating:** double-click `uninstall.bat`. A future LM Studio version might block apps from loading this way; if so, this method won't work for that version.
- **Nothing happens when clicking ⚙:** use Ctrl+Alt+T, or check that the gear is turned on in settings. If both are off, delete `%USERPROFILE%\TokenTracker\settings.json`.
- **The bar shows but stays at `-`:** the plugin isn't running. Turn on **token-tracker** in your chat's plugins, then send a message and check that `%USERPROFILE%\TokenTracker\tokens.json` changes.
- **"Could not find LM Studio":** run `powershell -ExecutionPolicy Bypass -File scripts\install-bar.ps1 -LMStudioDir "C:\path\to\folder with LM Studio.exe"`.
- **Windows blocks the scripts:** use the `.bat` files, which run PowerShell with `-ExecutionPolicy Bypass` for that one script.
- **No live status:** live updates come from LM Studio's server log. They work for models run by LM Studio's llama.cpp engine (GGUF models); MLX models and other engines may not write these progress lines.
- **Two chats that start with the same first two messages** are treated as one chat. Only the lifetime number is affected, and only slightly.

## Changes and bug reports

See [CHANGELOG.md](CHANGELOG.md) for what's new in each version. Found a bug or have an idea? [Open an issue](../../issues/new/choose).

## License

MIT. See [LICENSE](LICENSE).
