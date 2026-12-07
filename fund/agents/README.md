# The DEMIGOD agent team

Five agents each do one job and nothing else, so one mistake never spreads. You talk only to the **Coordinator**.

| Agent | Single job | Reads | Writes | Runs |
|---|---|---|---|---|
| **Coordinator** | The only one you talk to. Routes work, collects outputs, sends one daily message | everything | morning brief, end-of-day | 07:30 SAST brief, 19:00 SAST end of day |
| **Scout** | Watches the 6 markets and flags sweep / displacement / FVG setups and the week's red-folder news | market data, official calendars | `scan.md`, `calendar.md`, `calendar.json` | Sundays + every evening + hourly in windows |
| **Lab** | Backtests every idea with real costs, runs the 7 gates, scores survivors | `ideas.md`, data | `backtests/`, `gates.csv`, `graveyard.md`, `shortlist.md` | Overnight |
| **Pilot** | Places paper orders, only after the Shield approves | `shortlist.md`, Shield answer | positions, `trades.csv` | Inside the two windows |
| **Shield** | Hard limits and kill switch. Code, not a model. | account state, `calendar.json` | allow / deny with reasons | Before every order, hourly health check |
| **Journal** | Logs every trade with its reason and result, writes the weekly review | `trades.csv` | `learning.md`, weekly scoreboard | After each close, Fridays |

## How they connect

```
Scout → ideas.md → Lab (7 gates, 8+/10) → shortlist.md → Coordinator → YOU approve
                                                                         ↓
                          Pilot → asks Shield (code) → paper order → Journal → learning.md
```

## Ground rules shared by all agents

- Read `fund/playbook.md` first. It is the law; you cannot change it.
- Real data with a source and timestamp, or leave it blank. Label every estimate. Never invent prices, fills, backtest numbers or profits.
- Paper only. Nothing is bought, sold, changed or closed without the owner's written permission. Real money waits until the owner types "go live".
- The Shield is code (`backend/fund/shield.ts`). If it says no, the answer is no. No agent can argue with it, edit it or route around it.
- One change at a time, named in `learning.md`.
- When something fails: read the error, fix the cause, retry once. Second failure: stop, keep the stops, alert the owner. Never loop.

## Setup

Each agent file below is a prompt to paste as that agent's instructions (for example as a Claude Code subagent or a scheduled task prompt). The Coordinator prompt names the other four.
