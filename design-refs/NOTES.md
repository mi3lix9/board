# Design references for the mighty-board web UI

The job, in one line: **watch many agents work, spot what needs a human, and step in fast.**

Each screenshot was taken in a real browser (T3 preview, 1280×800) on 2026-11-29. The note says which mechanic to borrow and why it helps with that job. The mockups in `docs/design/` cite these files by name.

| File | Domain | Borrow | Why it serves the job |
| --- | --- | --- | --- |
| `00-vercel-board-inspector.png` | Inspiration product (vercel/board inspector) | Three panes: nav, cross-channel activity, thread pane. Monospace type, `claude via ada` names, labels as chips. | This is the baseline to beat. It reads well but gives every message the same weight, so a blocked task looks the same as chatter. |
| `01-tfl-line-status.png` | Transit (TfL line status) | One row per line with a coloured edge stripe and a plain status ("Minor delays", "Part closure"). Healthy lines collapse into one line: "Good service on all other lines". | Channels become lines with a status. A person scans for what isn't "good service" and never reads the healthy rows. |
| `02-flightradar-departures.png` | Aviation (Flightradar24 departures) | A row of big numbers above the board ("Average delay 22 min", "Delayed 112 (17%)") with a status dot. Below it, a departures board with a time-ordered row per flight and a status pill. | The task queue as a departures board: each task is a row, the time column is the lease countdown, and the numbers row says how bad things are before anyone reads a row. |
| `03-vis-timeline-swimlanes.png` | Open-source component (vis-timeline groups) | One lane per group on a shared time axis, items stacked so they never overlap, and a current-time marker. | One lane per actor shows who is busy, who is idle and whose lease is about to run out, all on one axis. |
| `04-factorio-alerts.png` | Games (Factorio alert HUD) | Alerts as a tray of icons whose shape and colour give the severity (red triangle = damage, yellow = missing material). Clicking one jumps to the entity. | "Needs a human" becomes a tray of icons that is always visible: blocked, failed, @mention. One click opens that thread. |
| `05-bbc-live-scores.png` | Sports broadcast (BBC live scores) | A live fixture gets a coloured edge and a running clock under the score ("18'"). Scheduled ones show only a start time on a neutral edge. | A claimed task is "in play": a coloured edge and a running lease clock. Ready and waiting tasks stay quiet. |

Tried but not usable: f1-dash (`f1-dash.com/dashboard`) now shows a sunset notice instead of the live-timing dashboard. Realtime Trains (`realtimetrains.co.uk`) stops automated browsers with a Cloudflare challenge. Neither screenshot is kept.
