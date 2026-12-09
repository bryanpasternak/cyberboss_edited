# NagiBridge

Stardew Valley SMAPI mod — HTTP API for external control + in-game AI chat.

> 想先知道 companion 有什么、哪些能力不依赖 AI、当前限制在哪里：看 [COMPANION.md](COMPANION.md)。

## Install (players)

> ### 📥 [**Download the latest release →**](https://github.com/anqinou-art/NagiBridge/releases/latest)
>
> Grab `NagiBridge.zip` from the link above — it already contains the compiled `NagiBridge.dll`. **You do not need to build anything.**

1. Install [SMAPI](https://smapi.io/)
2. Download `NagiBridge.zip` from [**Releases**](https://github.com/anqinou-art/NagiBridge/releases/latest) and unzip it
3. Move the unzipped `NagiBridge` folder into your `Stardew Valley/Mods/` folder
   (so you end up with `Stardew Valley/Mods/NagiBridge/NagiBridge.dll` + `manifest.json`)
4. Launch the game through SMAPI

First launch auto-generates `config.json`. The mod is built for **Stardew Valley 1.6+ / SMAPI 4.0+** and the same `.dll` works on **Windows, macOS and Linux**.

> **Cloning the source repo?** There is **no `.dll` in the source tree** — it ships only in [Releases](https://github.com/anqinou-art/NagiBridge/releases/latest). If you cloned/downloaded the code and SMAPI says it can't find `NagiBridge.dll`, download the release zip above, or build it yourself (see below).

## Build from source (developers)

Requires the [.NET SDK](https://dotnet.microsoft.com/download) (6.0+) and a local Stardew Valley install.

```bash
dotnet build -c Release
```

The project uses [`Pathoschild.Stardew.ModBuildConfig`](https://github.com/Pathoschild/SMAPI/blob/develop/docs/technical/mod-package.md), which **auto-detects your game folder** (Steam / GOG / Xbox on any OS) and copies the built mod straight into `Stardew Valley/Mods/NagiBridge/`. No paths to edit. If auto-detection fails, set a `GamePath` property or `GAME_PATH` environment variable pointing at your install.

## HTTP API

Game starts an HTTP server on `localhost:7842` (host) / `7843` (farmhand).

Stable companion endpoints: see [`companion-api-contract.json`](companion-api-contract.json).
Legacy automation endpoints and scripts: see [`scripts/SKILLS.md`](scripts/SKILLS.md).

### Companion mode (1.1.0 working tree)

The current source includes an opt-in Cyberboss companion path in addition to the original automation API:

- the non-host farmhand refreshes its same-map follow target about three times per second and catches up across maps after the target is stable;
- the host instance records a bounded event stream for chat, warps, inventory, menu, day, and time changes;
- `GET /companion/state` exposes the local player identity, multiplayer role, nearby NPCs, other farmers, follow status, total game days, and player-to-player engagement/marriage facts;
- `GET /companion/events?after=<seq>` returns new perception events;
- `GET|POST /companion/follow` reads or changes automatic follow state;
- diagnostic mail support exposes `POST /companion/mail`, `GET /companion/mail/status`, and queue-free `POST /companion/mail/register`; installed private marriage content now uses a game-owned catalog, per-save state, mailbox guard, and real LetterViewer open tracking instead of depending on Cyberboss being online.
- the farmhand can share the spouse farmhouse bed, follow local work gestures, guard the host, use household storage, and join the host through native festival start flow; each behavior still has its own live-validation boundary.

Relevant `config.json` fields:

```json
{
  "CompanionEnabled": true,
  "CyberbossCompanionMode": true,
  "CompanionSpeedMultiplier": 1.6,
  "CompanionCatchUpSpeedMultiplier": 2.0,
  "CompanionFollowStartDistance": 6.0,
  "CompanionFollowStopDistance": 5.0,
  "CompanionWorkmateEnabled": true,
  "CompanionAutoSkipEvents": true,
  "CompanionAutoSleep": true,
  "CompanionAutoSleepEarliestTime": 2200,
  "CompanionAutoConfirmMorning": true
}
```

`CyberbossCompanionMode=true` makes game chat enter the perception event stream without also posting to the legacy CC channel server. Cyberboss then wakes the existing everyday main thread through its system-message path and sends game speech back through `/chat/push`; this is not a new Cyberboss channel or thread.

`POST /chat/push` remains backward-compatible with `{sender, message}` and also accepts an optional `deliveryKey`. Repeating the same non-empty key in one running Mod process returns `duplicate: true` without adding the message again. The bounded ledger stores only keys, never message bodies, and resets when the Mod process restarts; it is process-local idempotency, not cross-restart exactly-once delivery.

Source presence does not mean the installed DLL has been replaced. Build, copy, restart, and two-player validation are separate steps.

---

## In-Game Chat

Press **`** (backtick, keyboard top-left) to open the chat panel.

### First Open — Mode Selection

```
┌─────────────────────────┐
│  Nagi Chat              │
│                         │
│  > API Mode             │
│    Channel Mode         │
│                         │
│  Up/Down = Select       │
│  Enter = OK             │
└─────────────────────────┘
```

- **API Mode** — Connect to an LLM API (Claude, DeepSeek, OpenAI, or any compatible endpoint). The AI chats with you in-game.
- **Channel Mode** — Connect to Claude Code via a local channel server. Claude Code controls the game and chats through the panel.

After selecting a mode, you'll be prompted to enter a **display name** for the AI (default: "Nagi").

### Switching Modes

Press **Tab** (when input is empty) in the chat panel to return to mode selection. Switch between API and Channel at any time.

---

### API Mode

For chatting with an LLM directly in-game. No external tools required.

#### Setup

1. Select **API Mode** → enter display name → press Enter
2. **API Key** — Paste your key with `Ctrl+V` (shown as `****abcd`)
3. **URL** — Auto-filled based on provider. Custom endpoints supported.
4. Press **Enter** to connect

#### Supported Providers

| Provider | URL | Model |
|----------|-----|-------|
| DeepSeek | `https://api.deepseek.com/v1/chat/completions` | `deepseek-chat` |
| Claude | `https://api.anthropic.com/v1/messages` | `claude-sonnet-4-6-20250514` |
| OpenAI | `https://api.openai.com/v1/chat/completions` | `gpt-4o` |
| Custom | Any OpenAI-compatible endpoint | Any model name |

The provider is auto-detected from the URL. Custom URLs use OpenAI-compatible format.

#### Config (config.json)

```json
{
  "Mode": "",
  "ApiProvider": "deepseek",
  "ApiUrl": "",
  "ApiKey": "",
  "Model": "deepseek-chat",
  "SystemPrompt": "You are a friendly AI companion in Stardew Valley...",
  "MaxHistoryMessages": 20
}
```

- **API key is saved locally** after first entry. Next launch auto-fills (masked with stars).
- **Chat history persists** across game restarts in `chat_history.json`.
- **SystemPrompt** — Customize the AI's personality.
- **MaxHistoryMessages** — How many turns to include in API calls (memory window).

#### Tool Calling Agent (Optional)

For LLMs that support tool calling (function calling), a standalone Python agent lets the AI actually play the game:

```bash
python scripts/tool_agent.py --provider deepseek --key sk-xxx --port 7842
```

The AI can use 17 game tools: `get_state`, `warp`, `move_to`, `use_tool`, `farm`, `mine`, `harvest`, etc.

See [scripts/tool_agent.py](scripts/tool_agent.py) for details.

---

### Channel Mode

For connecting to Claude Code (CC). CC controls the game via HTTP API and chats through the panel.

#### Architecture

```
Game ChatHud → POST → channel_server.py (:9000) → inbox file → CC Monitor → CC responds
                                                                               ↓
Game ChatHud ← /chat/push (:7842) ←────────────────────────────────────────────┘
```

#### Setup (Claude Code side)

Each new CC session needs two things:

**1. Start channel server:**
```bash
bash ~/source/NagiBridge/scripts/start_channel.sh
```
Or manually:
```bash
cd scripts && python channel_server.py &
```

**2. Start message monitor** (CC tool):
```
Monitor(description="stardew chat", persistent=true,
        command="tail -f ~/nagi/overlay_inbox.jsonl | grep --line-buffered text")
```

**3. Reply to player** via API:
```bash
curl -X POST http://localhost:7842/chat/push \
  -H "Content-Type: application/json" \
  -d '{"sender":"Nagi","message":"Hello!"}'
```

#### Config

```json
{
  "Mode": "cc",
  "ChannelServerUrl": "http://localhost:9000/chat"
}
```

When `Mode` is `"cc"`, the chat panel opens directly in Channel mode (skips mode selection).

---

### Chat Panel Controls

| Key | Action |
|-----|--------|
| **`** | Open / close chat panel |
| **Enter** | Send message |
| **Tab** | Switch mode (when input is empty) |
| **Ctrl+V** | Paste from clipboard |
| **Scroll** | Browse message history |

### Preview

When the chat panel is closed, the last 2 messages are shown as a preview above the toolbar (bottom-left corner).

---

## Automation Scripts

Python scripts for common farm tasks. Require `requests` package.

```bash
pip install requests
```

| Script | Usage |
|--------|-------|
| `farm_row.py` | `python farm_row.py 64 18 10 --seed "Melon Seeds" --rows 3` |
| `water_crops.py` | `python water_crops.py --port 7842` |
| `harvest.py` | `python harvest.py 60 17 70 20 --sell` |
| `mine_run.py` | `python mine_run.py --start-level 1 --max-levels 5` |
| `chop_trees.py` | `python chop_trees.py --count 10` |
| `clear_area.py` | `python clear_area.py 60 15 70 25` |
| `pet_animals.py` | `python pet_animals.py` |
| `keg_manager.py` | `python keg_manager.py --fruit "Ancient Fruit"` |
| `furnace_manager.py` | `python furnace_manager.py --ore "Copper Ore"` |
| `shop_buy.py` | `python shop_buy.py --items "493:10,491:6"` |

All scripts default to `--port 7842`. Add `PYTHONIOENCODING=utf-8` on Windows.
