# mcode-usage-viewer

[中文](README.md) ｜ **English**

[![GitHub release](https://img.shields.io/github/v/release/zenhonor/mcode-usage-viewer?style=flat-square&label=release)](https://github.com/zenhonor/mcode-usage-viewer/releases)
[![GitHub downloads](https://img.shields.io/github/downloads/zenhonor/mcode-usage-viewer/total?style=flat-square&label=downloads)](https://github.com/zenhonor/mcode-usage-viewer/releases)
[![GitHub stars](https://img.shields.io/github/stars/zenhonor/mcode-usage-viewer?style=flat-square)](https://github.com/zenhonor/mcode-usage-viewer/stargazers)
[![GitHub Discussions](https://img.shields.io/github/discussions/zenhonor/mcode-usage-viewer?style=flat-square)](https://github.com/zenhonor/mcode-usage-viewer/discussions)
[![Platform](https://img.shields.io/badge/platform-MiniMax%20Code%20desktop-6f42c1?style=flat-square)](https://www.minimax.io)
[![Plugin size](https://img.shields.io/badge/plugin%20size-~200%20KB-blue?style=flat-square)](https://github.com/zenhonor/mcode-usage-viewer/tree/main/plugin)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.5-339933?style=flat-square)](https://nodejs.org/)
![Runtime](https://img.shields.io/badge/runtime-local%20sessions-lightgrey?style=flat-square)
[![License](https://img.shields.io/github/license/zenhonor/mcode-usage-viewer?style=flat-square)](LICENSE)

> A session status band for the [MiniMax Code](https://www.minimax.io) desktop app: context usage, generation speed, per-session token totals and cache hit rate, plus the **remaining plan quota of the provider you are actually using**.

The built-in indicator shows context usage and cache hit rate only — no generation speed, no accumulated usage, and nothing about how much of your plan is left. This plugin adds them, and queries **the provider the current session is really using**, so switching providers switches the quota source too (at most 30 seconds behind).

---

## Contents

- [Features](#features)
- [Supported providers](#supported-providers)
- [States and degradation](#states-and-degradation)
- [Requirements](#requirements)
- [Installation](#installation)
- [Configuration](#configuration)
- [Privacy and data](#privacy-and-data)
- [Known limitations](#known-limitations)
- [Development](#development)
- [License](#license)

## Features

**One row above the composer** (it sits next to the built-in indicator, it does not replace it):

```text
[context 51%]  [TPS 115.2 t/s]  [in 3.6M · out 24.1k]  [cache 97%]  [5h 91%]  [week 80%]  ⟳  ⓘ
```

- **Context usage** — prompt tokens of the latest request ÷ window size; warns at ≥70%, danger at ≥90%
- **Generation speed** — `TPS` = `Σ output ÷ Σ decode time` (`decode_duration_ms`, excluding prefill and queueing)
- **Accumulated usage** — total input (cached + uncached) and output of this session, **including spawned sub-agents**
- **Cache hit rate** — `cacheRead / (cacheRead + uncached input)` for this session
- **Plan quota** — the first two quota windows of the current provider as remaining percentages; below 10% it turns into a warning state; balance-based providers show an amount
- **Two icons on the right** — ⟳ refetches usage and quota immediately; ⓘ opens the detail page

**Detail page** (side-panel tab, opened by the ⓘ icon):

- Session usage: model, turns and call count, input split (cached / uncached), output, hit rate, generation speed and end-to-end throughput
- Main session vs. sub-agents: call count, output and generation speed for each, plus the combined total (the card is absent when there are no sub-agents)
- Context: used / window and percentage, plus the six components — system prompt / memory / tools / skills / messages / other (zero-token components take no row)
- Plan quota: provider name and tier (when available), "X% left, resets in Y" per window, last query time
- Last 5 calls: time, input / cache / output, generation speed; sub-agent calls carry a "sub" marker
- MiniMax subscription key form (only appears when it is actually needed)

## Supported providers

**Automatic detection**: the plugin reads `options.baseURL` of the segment named by the `model` prefix in `~/.minimax/config.yaml` and decides by **host name** (segment and display names are only a fallback). Whatever you call your custom provider does not matter.

**Plan-based (windows + percentages)**

| Provider | Windows | Endpoint |
| --- | --- | --- |
| MiniMax (`minimax` and `custom_provider`) | 5-hour / week | `token_plan/remains` and `openplatform/coding_plan/remains`, both tried |
| Zhipu / Z.ai coding plan (`open.bigmodel.cn`, `api.z.ai`) | 5-hour / week / tools | `/api/monitor/usage/quota/limit`; raw key on the CN site, Bearer on the international one |
| Kimi coding plan (`api.kimi.com`) | 5-hour / 7-day / month | `/coding/v1/usages`, both the old and the new field shape |
| OpenCode Go (`opencode.ai` under `/zen/go` or `/inference/go`) | 5-hour / week / month | `/zen/go/v1/usage` and `/inference/go/v1/usage` |
| Xiaomi MiMo Token Plan | plan windows | `/v1/platform/token_plan` (shape not verified against the live service; hidden when unparsable) |

**Balance-based (amount only)**

DeepSeek, SiliconFlow, OpenRouter, StepFun, Novita, Moonshot. The band shows "balance ¥/$ amount"; the detail page adds the currency and the query time.

Unregistered providers simply have no quota segment and raise no error — everything else (context, speed, usage, hit rate) keeps working.

## States and degradation

The plugin prefers showing less over showing something wrong:

| Situation | Behaviour |
| --- | --- |
| No turn in the session yet | Only the refresh and detail icons, no numbers |
| Quota request fails but succeeded before | Keeps the last percentages and marks them "quota stale" |
| Key invalid / expired | Red "key invalid" and the settings form becomes editable again |
| No key configured | The whole quota segment is hidden (not shown as 0%) |
| No matching provider | The whole segment is hidden |
| MCP / database failure | Keeps the last numbers marked "stale"; shows `—` if it never succeeded |

## Requirements

- **MiniMax Code desktop**
- **Node.js ≥ 22.5** (the bundled data service uses `node:sqlite` to read the local database)
- **git** (only for the one-line installer and a manual clone; downloading the repository archive works too)
- Local sessions only. Mini Chat, Home, Web, **SSH** and Remote Control sessions render no plugin UI at all — that is a platform limit, not a configuration problem.
- No third-party dependencies: no `npm install`, no build step.

## Installation

The plugin package lives in `plugin/` and installs to `~/.minimax/plugins/mcode-usage-viewer` (`%USERPROFILE%\.minimax\plugins\mcode-usage-viewer` on Windows).

### Option 1: one-line installer (recommended)

The script takes `plugin/` from the repository, copies it file by file into the plugin directory and checks the Node version. Re-running it updates an existing install in place.

**macOS / Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/zenhonor/mcode-usage-viewer/main/install.sh | bash
```

**Windows (PowerShell)**

```powershell
irm https://raw.githubusercontent.com/zenhonor/mcode-usage-viewer/main/install.ps1 | iex
```

Already cloned? Run the script from the repository root and it uses the local files, no network needed:

```bash
./install.sh
```

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

Custom location or branch:

```bash
# macOS / Linux
./install.sh --dest /path/to/plugins/mcode-usage-viewer --branch main
```

```powershell
# Windows
.\install.ps1 -Destination "D:\mcode-plugins\mcode-usage-viewer" -Branch main
```

### Option 2: manual copy

```bash
# macOS / Linux
git clone --depth 1 https://github.com/zenhonor/mcode-usage-viewer.git
mkdir -p ~/.minimax/plugins
cp -R mcode-usage-viewer/plugin ~/.minimax/plugins/mcode-usage-viewer
```

```powershell
# Windows PowerShell
git clone --depth 1 https://github.com/zenhonor/mcode-usage-viewer.git
New-Item -ItemType Directory -Force "$env:USERPROFILE\.minimax\plugins" | Out-Null
Copy-Item -Recurse -Force ".\mcode-usage-viewer\plugin" "$env:USERPROFILE\.minimax\plugins\mcode-usage-viewer"
```

Only the `plugin/` directory itself is needed. `.minimax-plugin/types/` is a type cache produced by development previews and must not be copied (the one-line installer skips it).

### Option 3: let an agent install it

Paste this prompt into MiniMax Code or any agent that can run commands:

```text
Install the MiniMax Code plugin mcode-usage-viewer on this machine:

1. Shallow-clone https://github.com/zenhonor/mcode-usage-viewer into a temp directory (git clone --depth 1); only its plugin/ directory is needed.
2. Copy the files of plugin/ into ~/.minimax/plugins/mcode-usage-viewer/, keeping the directory structure; overwrite same-named files if the target already exists.
3. Do not copy .minimax-plugin/types/ (if present). Do not modify ~/.minimax/config.yaml. Do not read or echo any API key.
4. Verify that node --version is at least 22.5 and report the number of files installed.
5. Report the result and remind me to reopen a local session to see the status band.
```

### Verify the install

1. Reopen a **local session** (the band renders in this session type only).
2. A single row appears above the composer; the ⓘ icon opens the detail page.
3. `mcode-usage-viewer` appears in the plugin list with `source: local` and `enabled: true`. If it does not, restart the desktop app.

### Update

Run the one-line installer again; same-named files are overwritten. If an upgrade from an older version misbehaves, delete `~/.minimax/plugins/mcode-usage-viewer` and install again.

### Uninstall

Disable or remove the plugin in the plugin list, or delete `~/.minimax/plugins/mcode-usage-viewer` and restart the app.

### Development preview (when changing code)

Load this repository's `plugin/` directory as a preview source — edits apply without reinstalling:

```text
extension { "action": "preview", "pluginId": "mcode-usage-viewer", "sourcePath": "<repo>/plugin" }
```

## Configuration

**Usually nothing to configure.** Apart from MiniMax, every provider key is read from MiniMax Code's own provider configuration (`apiKey` or `options.apiKey` of that segment in `~/.minimax/config.yaml`): whichever provider you already use is the one the plugin queries.

Only the **MiniMax plan quota** needs a subscription key (`sk-…` or `sk-cp-…`) entered once on the detail page. A key belonging to another provider is rejected by the prefix check with a hint instead of being written silently.

> Note: MiniMax plan quota requires a **subscription key**, not a pay-as-you-go API key.

## Privacy and data

- The local database is opened **read-only** (`readOnly`); no write lock, no writes at all
- A provider key is read from `~/.minimax/config.yaml` for the **current provider only**, and is sent to that provider's own quota endpoint only; host names are hard-coded constants. Providers with regional sites (SiliconFlow / Moonshot) pick among their own whitelisted hosts; the configured `baseURL` is used for identification only and is never requested directly
- The MiniMax subscription key is stored in `~/.minimax/v2/plugin-data/mcode-usage-viewer/config.json` (owner-readable) and is only ever displayed masked
- No key ever reaches logs, error messages, toasts, UI text or the conversation body

## Known limitations

- **No live ticking while sub-agents run**: the band refreshes at the end of each main-session turn, so numbers stay at the previous total while a sub-agent is working.
- **t/s is generation speed, not end-to-end throughput**: `decode_duration_ms` covers first token to last token only, excluding prefill and queueing; the end-to-end figure is on the detail page.
- **t/s keeps `—` when no duration is available**: a call without decode time still occupies its slot instead of being hidden or filled with 0, so the number of labels in the row does not jump around; the hit rate does not follow this exception.
- **Undocumented endpoint**: OpenCode Go's `/zen/go/v1/usage` is a first-party but unpublished route that has changed its response shape before. The parser tolerates each window independently and hides what it cannot parse, so a future change makes the segment disappear instead of showing wrong numbers.
- **New Zhipu credit plans**: some plans need extra organization / project headers, which this version does not implement; a direct account works.
- **Plan providers show percentages, balance providers show amounts**: this version parses and shows remaining ratios for plan providers; balance providers (DeepSeek / SiliconFlow / OpenRouter / StepFun / Novita / Moonshot) only expose an available amount, which cannot be converted into "how much of the plan is used".
- **Zhipu's tool-call window** counts calls (e.g. 524/4000), not tokens; it comes after the 5-hour and week windows and appears on the detail page only.

## Development

```text
mcode-usage-viewer/
├── install.sh             # one-line installer (macOS / Linux)
├── install.ps1            # one-line installer (Windows PowerShell)
└── plugin/                # the package (only this level goes to ~/.minimax/plugins/)
    ├── hooks/             # UI and wiring (reads state only, no requests)
    │   ├── register.tsx   #   status band + detail page + hook wiring
    │   ├── hud.ts         #   pure state transitions (unit-testable)
    │   ├── format.ts      #   pure formatting and thresholds
    │   ├── state.ts       #   defineState
    │   └── register.test.tsx  # host render tests
    ├── server/            # data backend (plain Node, zero deps, stdio MCP)
    │   ├── hud-server.mjs #   MCP server: session_stats / provider_quota / get_config / set_config
    │   ├── stats.mjs      #   local database reads, aggregation and session tree
    │   ├── providers.mjs  #   provider detection, quota and balance adapters
    │   ├── app-config.mjs #   config.yaml subset reader
    │   └── config.mjs     #   the plugin's own config
    └── hud.mcp.json       # MCP server declaration
```

**Tests**

```bash
# UI (host render)
extension { "action": "test", "pluginId": "mcode-usage-viewer" }

# Backend (zero deps, plain node:test)
cd plugin/server && node --test stats.test.mjs providers.test.mjs app-config.test.mjs config.test.mjs server.test.mjs
```

**Conventions** (worth knowing before editing)

- `ctx` must never be passed as a value — the host's static scan rejects the whole package; every `ctx.*` call has to be written out inside the hook body
- Drawing is read-only: only `ctx.state` and `ctx.clock.now()` may be read
- The band allows at most two rows and three buttons, `sm` text size only, and status expressed through `Tag` tone only
- Zero third-party dependencies: Node built-in modules only

## License

[MIT](LICENSE) © zenhonor

---

<sub>Built for MiniMax Code. Not affiliated with MiniMax, OpenCode, or Z.ai.</sub>
