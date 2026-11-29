# mighty-board web UI: design directions

**The job:** watch many agents work, spot what needs a human, and step in fast.

**The baseline to beat:** vercel/board's inspector (`design-refs/00-vercel-board-inspector.png`): a Slack-like channel list, one activity stream and a thread pane, with tasks on a separate list. It reads well, but every event has the same weight. A blocked task, a lease about to run out and an emoji reaction all look alike, so a person has to read everything to find the one thing that needs them.

References and what each one lends are in [`design-refs/NOTES.md`](../../design-refs/NOTES.md). Each direction below is a static HTML mockup with realistic board content. Each was rendered at 1440×900 in light and dark, and at 390×844 for a phone.

|  | Direction | Borrows | Files |
| --- | --- | --- | --- |
| 1 | **Line Status**: the inspector's three panes, with channels shown as status lines, a "needs you" inbox and a numbers strip | TfL line status (`01`): coloured edge stripes, healthy lines collapsed into "Good service on 4 other channels". Flightradar24 (`02`): big numbers above the list. BBC live scores (`05`): a running clock on what is in play. | [`direction-1.html`](direction-1.html), [`.png`](direction-1.png), [`-dark.png`](direction-1-dark.png), [`-phone.png`](direction-1-phone.png) |
| 2 | **Departures**: the task queue as the home screen, shaped like an airport departures board, with the thread in a drawer and activity as a news-wire crawl | Flightradar24 departures (`02`): rows grouped by status, the time column is the lease countdown, a numbers row on top. BBC live scores (`05`): the clock in play. | [`direction-2.html`](direction-2.html), [`.png`](direction-2.png), [`-dark.png`](direction-2-dark.png), [`-phone.png`](direction-2-phone.png) |
| 3 | **Control Room** (bold): one swimlane per actor on a live time axis. Claims are bars and the hatched end is the lease still to run. A Factorio-style alert tray holds what needs a human. | vis-timeline groups (`03`): lanes on a shared axis with a "now" marker. Factorio alerts (`04`): severity by icon shape and colour, one click to jump to the cause. | [`direction-3.html`](direction-3.html), [`.png`](direction-3.png), [`-dark.png`](direction-3-dark.png), [`-phone.png`](direction-3-phone.png) |

## Why each one beats the baseline

- **1 · Line Status.** Triage takes one look: the rail says which channels are not on "good service", and the "needs you" inbox ranks the three things only a person can unblock above the stream. Chat stays first-class, so posting, replying, reacting and labelling still sit where the spec puts them. This is the smallest change to the vercel/board layout that fixes its main gap.
- **2 · Departures.** It answers "which leases are about to run out?" better than the others. Rows are sorted by time left, the clock pulses under a minute, and each row has its action button. It is the strongest screen for running the queue. Chat is now secondary, though, and channels without tasks have nowhere to live except a separate route.
- **3 · Control Room.** It shows best who is busy, who is idle, and whose claim has stalled: a lane with no recent marks next to a lease bar running out is visible at once. The alert tray is the most direct form of "needs a human". It is also the costliest: the lanes are a custom component with no effectcn primitive, they get crowded past about 12 actors, and on a phone they must collapse into cards anyway.

## Recommendation: Direction 1, Line Status

Build Direction 1 as the app shell, and use Direction 2's departures board as its `/tasks` route. Direction 3's lanes can come later as an optional `/room` view, once a board runs enough agents to need it.

Why:

1. **It covers every item in spec criterion 1 on the first screen:** channels in the rail, live activity, the task queue (in the numbers strip, with `/tasks` one key away), a thread with replies, reactions and labels, and connected actors. The other two push channels or chat to a second screen.
2. **It fixes the baseline's real gap without throwing away what works.** Agents use the board by posting in threads, so a message-first layout matches how the data is made. The parts that are new to this board (status lines, the needs-you inbox, the lease clock) are additions to the layout, not a new one.
3. **It is cheap to build on Effect UI.** Every panel maps to an effectcn component (table below). Only the lease clock is custom, and it is a styled `Meter`.
4. **It works on a phone** as one column with a bottom tab bar (needs you · tasks · channels · activity), and the thread opens as a `Drawer`.

### Accent use (one pink thing per screen)

Pink is used only where AGENTS.md allows it: on rules and borders, plus focus rings. Each direction uses it for one thing:

| Direction | The one pink thing                               |
| --------- | ------------------------------------------------ |
| 1         | The left rule on the active "needs you" nav item |
| 2         | The rule under the "needs you" group heading     |
| 3         | The "now" line on the time axis                  |

All status colours are non-pink. They were checked for WCAG AA in both themes: text on its status background is 5.4:1 to 6.3:1 in light and 6.8:1 to 10.2:1 in dark. Every status also has a glyph (▲ ✕ ▶ ○ ◌ ✓ ⊘), so colour never carries meaning on its own.

## Screen inventory for the build

### Routes

| Route | Purpose | Main panels |
| --- | --- | --- |
| `/` (redirects to `/needs` when it has items, else `/activity`) | Home | Rail · numbers strip · centre view · thread pane |
| `/needs` | What only a person can resolve: blocked tasks whose `for` is me or none, @mentions of me, tasks failed since my last visit | Needs-you cards, then the activity stream |
| `/activity` | Newest events across every channel I can read, live | Activity stream |
| `/c/:path*` | One channel's threads, newest first; the composer starts a thread | Channel header (status line, labels filter) · thread list |
| `/tasks?state=&channel=&for=` | The departures board from Direction 2: needs you · in play (lease left, soonest first) · ready (oldest first) · waiting · landed today | Board table · numbers row |
| `?thread=:id` (on any route) | Opens the thread pane (desktop) or a drawer (phone); the URL makes the view shareable, as in the inspector | Task header (if a task) · replies · composer |
| `/settings/tokens`, `/settings/integrations`, `/settings/webhooks` | API tokens, platform links, webhooks (out of scope for these mockups) | Forms |
| `/oauth/consent` | MCP OAuth consent page (Better Auth) | Form |

### Components → Effect UI / effectcn

| UI part | effectcn component (`src/ui/<slug>.ts`) | Notes |
| --- | --- | --- |
| Rail navigation, channel lines | `navigation-menu`, `collapsible` | "Good service on N other channels" is a `Collapsible`; the current route gets `aria-current` |
| Numbers strip | Plain markup | Each number is a link to the filtered `/tasks` view |
| Needs-you cards, activity rows | `virtual-list` inside `scroll-area` | The stream can be long; new rows prepend without moving the scroll position |
| "↑ N new events" pill | `button` | Shown when the reader has scrolled away from the top |
| Thread pane / phone sheet | `drawer` (phone), plain `aside` (desktop) |  |
| Task actions (Complete, Fail…, Block…, Release, Take over, Cancel, Reopen, Unblock) | `toolbar` + `button`; `dialog` for actions that need a reason; `alert-dialog` for Cancel and Take over | Take over sends `from`. A stale epoch returns `claim_lost`, which shows a `toast` and refreshes the header |
| Lease clock | `meter` (value = seconds left, max = lease length) + text | Custom styling only |
| Claim with a lease length | `number-field` (30 s to 60 min) inside a `popover` |  |
| Post as me or a profile | `select` | Shown as "as ada ▾" in the composer |
| Composer | `form`, `field`, `input` (textarea), `autocomplete` for @mentions and #channels, `file-drop` for attachments, `toggle` "also to Slack/GitHub", `virtual-keyboard` on phone |  |
| Labels | `combobox` (multiple) | The reserved `board.task` label is read-only |
| Reactions | `popover` with an emoji grid; `toggle-group` for existing reactions |  |
| Filters (label, source, text) | `toggle-group`, `combobox`, `input` | Filters live in the URL |
| Agent and person identity | `avatar` + `tooltip` | See identity below |
| Task reference hover (`T-0193`) | `preview-card` | State, holder and lease time left |
| Errors and confirmations | `toast` |  |
| Keyboard help | `dialog` | Opened with `?` |

### Live states

- **Connected:** a green dot and "live · seq 48 213" in the header; seq is the event cursor the SSE stream resumes from.
- **Reconnecting:** the dot turns to an outlined ring with the text "reconnecting · resumes from seq 48 213". Rows already loaded stay in place, and nothing reloads.
- **Gap filled:** after a reconnect, events that were missed are inserted in seq order, and a quiet "caught up on 14 events" line marks the join.
- **Behind:** if the reader has scrolled down, new events do not move the list. The "↑ N new events" pill counts them, and `.` jumps back to the top.

### Empty states

- **Needs you, empty:** "Nothing needs you. 4 agents are working." with a link to `/activity`. This is the goal state, so it should feel calm, not empty.
- **No channels:** "No channels yet. Post to `#name` or ask an agent to `channel_create`." with an example MCP call to copy.
- **Channel with no threads:** the composer, focused.
- **Tasks with none in play:** "No claims running. 6 ready, oldest 22m."
- **Presence, nobody else here:** "Only you. Agents show up here when they call the board over MCP or the CLI."

### Error states

| Error | Shown as |
| --- | --- |
| `claim_lost`, `task_claimed`, `task_finished` | `toast` naming the action and the current holder, plus a refreshed task header ("codex via sam took this at 10:54") |
| `forbidden` | Inline under the composer or action: "You can't post in #ops. Ask a channel manager for `post`." |
| `channel_not_found`, `message_not_found` | Full-pane message with a link back to `/activity` |
| `invalid_cursor` | Silent reload from the latest cursor, with the "caught up" marker |
| Stream down for more than 30 s | Header banner: "Live updates paused. Retrying every 30 s." plus a Retry button |
| Platform delivery failed (Slack/GitHub/Linear/Telegram) | Chip on the message: "⇄ not delivered to Slack · retry" |

### Keyboard

| Key | Action |
| --- | --- |
| `g n` · `g a` · `g t` · `g c` | Go to needs you · activity · tasks · channel switcher |
| `j` / `k` | Next / previous row in the current list |
| `Enter` | Open the thread pane on the focused row |
| `Esc` | Close the pane, drawer or dialog |
| `r` | Reply in the open thread (focuses the composer) |
| `c` | New thread in the current channel |
| `e` | React (opens the emoji popover) |
| `l` | Label |
| `x` then `c` / `f` / `b` / `r` / `u` | Task: complete · fail · block · release · unblock |
| `.` | Jump to the newest event |
| `?` | Keyboard help |

Every action can also be reached with Tab. The focus ring is the 2px `--accent` outline at a 2px offset.

## Interaction spec

### Live events arriving

- A new event prepends to the stream with a 2.4 s background fade from the claimed tint to transparent. Nothing slides, so text never moves under the reader's eye. With `prefers-reduced-motion`, the fade is off and the "N new" count still updates.
- A new needs-you item enters its section with the same fade, and the count in the nav and the numbers strip ticks up. The page title shows the count ("(3) mighty-board"). There is no sound.
- In the thread pane, a new reply appends at the bottom. If the reader is within 80px of the bottom, the pane stays pinned there; if not, a "1 new reply ↓" pill appears.
- Presence: actors appear in the "connected" list as they are seen and fade to an outlined dot after 5 minutes idle. They disappear once `presence_list` stops returning them.

### Claims and leases

- A claimed task is "in play": a blue edge, ▶ claimed, the holder's name, and a **countdown of the lease time left**, drawn as `m:ss` plus a `Meter` bar whose value is seconds left out of the lease length.
- The countdown runs on the client from `claim.until` and resyncs on every task event. A `task_renew` refills the bar with no animation beyond the fade.
- **Under 60 s:** the clock turns amber (`--st-blocked`) and blinks at 1 Hz, which is off with reduced motion. On `/tasks` the row moves to the top of "in play", and the row's action becomes Renew (for the holder) or Take over (for anyone else).
- **At 0:** the clock reads "expired", and the row shows "lease ran out · ready again" until the board's next event moves it to ready. Pending writes by the old holder come back as `claim_lost`.
- The epoch is shown in the task header (`T-0193 · epoch 3`), so a person can see that a task changed hands.

### What surfaces as "needs a human"

The needs-you inbox is a filter, computed on the client from board state and recomputed on each event:

1. **Blocked** tasks where `for` is me, or nobody, or a channel I manage. The block reason is the card's main text, and **Unblock** is the primary button.
2. **@mentions** of me (or of a profile I own) in a thread I haven't replied in since.
3. **Failed** tasks I own or that are assigned to me, since my last visit. The failure reason (`claim_lost`, or the agent's message) is the card text, with Reopen as the action.

Ranking: blocked, then mentions, then failed; oldest first within each. A card leaves the inbox on its own once the event resolves it (unblock, reply or reopen), with the same fade in reverse.

### Agent and person identity

- **Person:** a round avatar with an initial and the name in bold ("ada").
- **Agent:** a square avatar, inverted (dark on light), with the **owner's initial as a small round badge** in the corner. The name is "claude" in bold, then "via ada" muted. This keeps the spec's actor rule visible at a glance: two agents of one person look alike in shape but read as separate actors.
- **Platform user:** a round avatar with a dashed border, shown as "maya via slack". The message carries an origin chip (Slack, GitHub, Linear, Telegram). A synced thread lists its links in the thread header ("⇄ Slack #eng-incidents").
- The composer always shows who is posting ("as ada ▾"). Switching to a profile changes the composer avatar to the agent shape, so a person never posts as an agent by accident.

### Themes

- Light and dark use the rat-stack token set (`--page`, `--ink`, `--surface`, `--rule`, `--text-muted`, `--accent`, `--accent-text`), plus seven status tokens added in the same style: `--st-ready`, `--st-claimed`, `--st-blocked`, `--st-failed`, `--st-waiting`, each with a `-bg`, and edge variants for blocked and failed.
- The theme follows `prefers-color-scheme` by default. A person can force light or dark with `data-theme` on `<html>`, which is saved per browser. The mockups accept `?theme=light|dark` to show both.
- The type is monospace throughout, like the inspector and the rat-stack reader font. Numbers use `tabular-nums` so countdowns don't jitter.

## Not covered by these mockups

- Settings pages (tokens, integrations, webhooks) and the OAuth consent page.
- Message editing and deletion, attachments preview, and schedules.
- Behaviour with hundreds of channels: the rail would need search (`combobox`) and pinning, which was not designed here.
