# mcode-usage-viewer

[中文](README.md) ｜ **English**

[![Platform](https://img.shields.io/badge/platform-MiniMax%20Code%20desktop-6f42c1?style=flat-square)](https://www.minimax.io)
[![Plugin size](https://img.shields.io/badge/plugin%20size-~200%20KB-blue?style=flat-square)](https://github.com/zenhonor/mcode-usage-viewer/tree/main/plugin)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.5-339933?style=flat-square)](https://nodejs.org/)
[![Runtime](https://img.shields.io/badge/runtime-local%20sessions-lightgrey?style=flat-square)](https://github.com/zenhonor/mcode-usage-viewer#requirements)
[![License](https://img.shields.io/badge/license-MIT-3DA639?style=flat-square)](https://github.com/zenhonor/mcode-usage-viewer/blob/main/LICENSE)

> A session status band for the [MiniMax Code](https://www.minimax.io) desktop app: context usage, per-session input/output totals (sub-agents included) and the **remaining plan quota of the provider you are actually using** — complementary to the built-in stats row below the composer.

The built-in row below the composer shows TTFT, generation speed, total tokens and cache hit rate, but it cannot break input and output down (sub-agents included) and shows nothing about how much of your plan is left. This plugin adds them, and queries **the provider the current session is really using**, so switching providers switches the quota source too (at most 30 seconds behind).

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
- [Version and release](#version-and-release)
- [Development](#development)
- [Acknowledgements](#acknowledgements)
- [License](#license)

## Features

**One row above the composer** (it complements the built-in stats row below the composer instead of repeating it):

![The status band above the composer](assets/status-band.png)

- **Context usage** — prompt tokens of the latest request ÷ window size; warns at ≥70%, danger at ≥90%
- **Accumulated usage** — total input (cached + uncached) and output of this session, **including spawned sub-agents**
- **Plan quota** — the first two quota windows of the current provider as remaining percentages; below 10% it turns into a warning state; balance-based providers show an amount
- **Two icons on the right** — ⟳ refetches usage and quota immediately; ⓘ opens the detail page

> TTFT, generation speed, total tokens and cache hit rate are shown by the built-in stats row below the composer; the band no longer repeats them. The detail page keeps speed, hit rate and their exact definitions.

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

After a successful automatic check the plugin does not request again for 24 hours; after a failure automatic checks are skipped for 15 minutes and retried at the next session start (there is no in-session retry timer). `检查更新` (check for updates) requests immediately and is not affected by that backoff. When a new version exists, the band above the composer shows a `新版 x.y.z` tag and the last card on the detail page, "Version and update", offers the release notes plus `安装` (install) and `回滚` (roll back) buttons. The current version is backed up before installing; a failed write restores the previous version.

- Checks and downloads go through the `api.github.com` release API (assets fetched by id), so they still work where `github.com` itself is unreachable.
- Automatic checks are on by default and can be turned off on the detail page; when off, `检查更新` (check for updates) still works manually.
- After installing, restart MiniMax Code to load the new code; whether reopening a local session alone is enough depends on host caching.
- Development previews (`extension preview`) never auto-update, so the workspace is not overwritten.
- **Upgrading from 0.1.2 to 0.2.0 requires running the installer once more**: 0.1.2 has no updater; the script writes the install marker, and automatic updates work from then on.
- Installs that are forks or have local code changes should turn automatic checks off: an automatic check only adds the `新版` prompt, and turning it off avoids an accidental install overwriting local changes.

If GitHub is unreachable, re-run the install script to update manually.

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
- A successful automatic update check makes no further GitHub request for 24 hours; after a failure automatic checks are skipped for 15 minutes and retried at the next session start, while `检查更新` (check for updates) requests immediately. It only fetches the public version files, and requests carry no key, conversation content or user identifier (GitHub can see the request IP). It can be turned off on the detail page.

## Known limitations

- **No live ticking while sub-agents run**: the band refreshes at the end of each main-session turn, so numbers stay at the previous total while a sub-agent is working.
- **t/s is generation speed, not end-to-end throughput**: `decode_duration_ms` covers first token to last token only, excluding prefill and queueing; the end-to-end figure is on the detail page.
- **t/s keeps `—` when no duration is available**: a call without decode time still occupies its slot instead of being hidden or filled with 0, so the number of labels in the row does not jump around; the hit rate does not follow this exception.
- **Undocumented endpoint**: OpenCode Go's `/zen/go/v1/usage` is a first-party but unpublished route that has changed its response shape before. The parser tolerates each window independently and hides what it cannot parse, so a future change makes the segment disappear instead of showing wrong numbers.
- **New Zhipu credit plans**: some plans need extra organization / project headers, which this version does not implement; a direct account works.
- **Plan providers show percentages, balance providers show amounts**: this version parses and shows remaining ratios for plan providers; balance providers (DeepSeek / SiliconFlow / OpenRouter / StepFun / Novita / Moonshot) only expose an available amount, which cannot be converted into "how much of the plan is used".
- **Zhipu's tool-call window** counts calls (e.g. 524/4000), not tokens; it comes after the 5-hour and week windows and appears on the detail page only.
- **A restart is required after an update**: the updater replaces files on disk, but the running extension and MCP process keep executing the old code.
- **Silent degradation when GitHub is unreachable**: the detail page shows the check failure; usage and quota keep working.
- **Development previews never auto-update**: a preview loads the repository directory directly, so writing would overwrite the workspace; it is rejected by `dev-mode`.
- **0.1.2 cannot bootstrap itself**: run the installer once to reach 0.2.0.
- **Extreme interruption**: killing the process or losing power during the write phase can leave a mix of files; re-running the installer recovers, and the backup directory is kept.

## Version and release

1. Change `version` in `plugin/.minimax-plugin/plugin.json`.
2. Add a matching section to `CHANGELOG.md` (CI validates it and fails when missing).
3. Commit, then tag and push: `git tag v0.2.0 && git push origin v0.2.0`.
4. GitHub Actions runs the server tests, generates `version.json` / `update.json`, creates a draft Release first, uploads the assets, and then publishes it.

Publish in increasing SemVer order. The check reads GitHub's latest release; publishing an older version later means users already on a newer version get no prompt.

## Development

```text
mcode-usage-viewer/
├── install.sh             # one-line installer (macOS / Linux)
├── install.ps1            # one-line installer (Windows PowerShell)
├── CHANGELOG.md           # release notes (one section per version)
├── scripts/
│   └── build-release.mjs  # builds version.json and update.json from plugin/
├── .github/
│   └── workflows/
│       └── release.yml    # tests, builds and publishes a Release on tags
└── plugin/                # the package (only this level goes to ~/.minimax/plugins/)
    ├── hooks/             # UI and wiring (reads state only, no requests)
    │   ├── register.tsx   #   status band + detail page + hook wiring
    │   ├── update.ts      #   pure update-flow transitions
    │   ├── update.test.tsx #  update transition unit tests
    │   ├── hud.ts         #   pure state transitions (unit-testable)
    │   ├── format.ts      #   pure formatting and thresholds
    │   ├── state.ts       #   defineState
    │   └── register.test.tsx  # host render tests
    ├── server/            # data backend (plain Node, zero deps, stdio MCP)
    │   ├── hud-server.mjs #   MCP server: session_stats / provider_quota / get_config / set_config / update_status / check_update / install_update / rollback_update
    │   ├── stats.mjs      #   local database reads, aggregation and session tree
    │   ├── providers.mjs  #   provider detection, quota and balance adapters
    │   ├── app-config.mjs #   config.yaml subset reader
    │   ├── version.mjs    #   version comparison and release manifest validation
    │   ├── updater.mjs    #   update check, backup, write and rollback
    │   └── config.mjs     #   the plugin's own config
    └── hud.mcp.json       # MCP server declaration
```

**Tests**

```bash
# UI (host render)
extension { "action": "test", "pluginId": "mcode-usage-viewer" }

# Backend (zero deps, plain node:test)
cd plugin/server && node --test stats.test.mjs providers.test.mjs app-config.test.mjs config.test.mjs version.test.mjs updater.test.mjs server.test.mjs
# Release build (back at the repository root)
cd ../.. && node --test scripts/build-release.test.mjs
```

**Conventions** (worth knowing before editing)

- `ctx` must never be passed as a value — the host's static scan rejects the whole package; every `ctx.*` call has to be written out inside the hook body
- Drawing is read-only: only `ctx.state` and `ctx.clock.now()` may be read
- The band allows at most two rows and three buttons, `sm` text size only, and status expressed through tone; ordinary items match the built-in row below the composer (secondary plain text separated by `·`), and only warnings are tinted
- Zero third-party dependencies: Node built-in modules only

## Acknowledgements

Parts of the plan and balance query approach are derived from [cc-switch](https://github.com/farion1231/cc-switch); thanks to its authors and contributors.

## License

[MIT](LICENSE) © zenhonor

---

<sub>Built for MiniMax Code. Not affiliated with MiniMax, OpenCode, or Z.ai.</sub>
