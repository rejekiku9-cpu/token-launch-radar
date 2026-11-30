# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/rejekiku9-cpu/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/rejekiku9-cpu/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Launch Radar is a deterministic, network-free radar that reads a sealed DefiLlama snapshot of the protocol universe, scores every protocol that records no token with an implied value derived only from its own record (TVL multiplied by a category peer median market-cap-to-TVL ratio, an age factor and a growth factor), and hands back a ranked board of up to 360 protocols plus concrete, costed farm plans for each. It ships a static, sortable and filterable dashboard with a per-protocol detail view, an integrity strip that accounts for every protocol, and a held-out validation of the implied-value model.

## How to run

```bash
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input ../tokenradar/token-radar-01-kit/input/snapshot.json
```

The program writes `out/board.json`, `out/data.js`, copies `dashboard/` and `screenshots/` to `out/`, and writes `out/dossier.json`. Node 22 or later is required; no dependencies are installed.

## Repo layout

- `main.ts` — entrypoint: parses the snapshot, builds the board, writes outputs, builds the dossier.
- `lib/model.ts` — scoring model, integrity strip, held-out validation, costed farm verdicts.
- `dashboard/` — static page (`index.html`, `app.css`, `app.js`) that reads `../data.js`.
- `screenshots/` — three dashboard screenshots used by the dossier.
- `vendor/makefun-board.ts` — vendored make.fun dossier library.
- `README.md`, `LICENSE` — project metadata.