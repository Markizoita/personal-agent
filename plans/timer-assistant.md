# Plan: a Telegram assistant that keeps your work hours right

## Context
Mark's logged hours go wrong when life interrupts: a break that turns into errands, or a timer he forgets to stop or start. Today only Claude can fix times, by hand in SQL. Mark wants the Telegram bot to act like an assistant with its own judgment. It notices what's going on ("you left at 3:30 and haven't started again", "it's late and you haven't submitted") and checks in like a person would. It never does anything automatically: no cutting the timer at 8h, no silent restarts. He replies in plain words and it fixes things. Manual editing in the app comes after.

What I found in the code:
- **Breaks restart the timer by themselves.** `check_startup_break_due()` (every 5 min, bot node "Check Startup Break") starts a new session when the break ends, without asking. That's happening today: the 3:48 PM one-hour break restarted the timer at 4:50 PM while Mark was out, and it's still counting (5h+ at 9:54 PM). This goes against "ask, don't act", so it's removed.
- The bot can't touch the timer anymore. Its timer tools were taken out earlier, and only the app has Start/Stop/Break. Check-ins (8am/2pm/5pm/10pm) run through the main agent on Haiku, and Mark's own messages run on Sonnet with conversation memory. That's the right place for this.
- Hours in Home/History/Submit are worked out live from `startup_sessions`, so fixing a session fixes the hours everywhere. Hour points are not live: `stop_startup_session()` writes one `hour_worked` row in `game_task_log` with no link to the session (`ref` is empty). Fixing times has to fix that row too.
- Claude Code activity covers only part of Mark's work: today's 7h Automation agency stretch had Claude activity only until 10:58 AM. So it's a hint the assistant can weigh, never proof he stopped.

## Steps (one commit + push per step)

**0. To-do + rule (first, right after approval)**
- `node scripts/todo.js add "start up ops" "Work timer assistant: Telegram check-ins + fix times by reply, then edit times in the app" today`
- Add Mark's new rule to CLAUDE.md under "The to-do list": *First step of every feature: run `list` and look for an item it belongs to. If none, add one to today. When the whole feature works, check it off yourself.*

**1. Database: fixing times** (`timer_edit_sql.sql`, tested in a rolled-back transaction first). Both the bot and the app use this.
- `start_startup_session(project, at)` / `stop_startup_session(at)`: optional "started/stopped at" time in Eastern (not in the future, no overlap). The stop row's points get tagged `ref = 'session:<id>'`.
- `edit_startup_session(id, start, stop)`, `add_startup_session(project, start, stop)` (time you forgot to log), `delete_startup_session(id)`. Checked: stop after start, nothing in the future, no overlap.
- Points follow the session: the old points row is marked undone and a fresh one is logged through `log_game_task` (same rules and caps). Changes are made by key, never delete-all. A one-time backfill tags existing timer point rows (same day + project + hours).
- A day that was already submitted: minutes, result and XP get recalculated (Off and Win stay). The breakdown text stays. Submitting again rewrites the last part if needed (this already works).
- Breaks: `check_startup_break_due()` no longer starts the timer. The break just ends, and the assistant asks.
- New functions locked to the server role (lesson 13). `dashboard_*` token wrappers are added for the app (step 3).

**2. The Telegram assistant** (`timer_assistant_sql.sql` + `build_timer_assistant.js`, patching the main bot through the API)
- *Watching (cheap, no AI):* `get_timer_watch()` runs on the existing 5-minute Schedule Poll. It gathers the facts: timer on/off and since when, today's sessions, break started/ended, last Claude Code activity, submitted or not, today's schedule items, the current Eastern date and time, and the last check-ins it sent and when. It only says "worth a look" when something might be off:
  - a break ended and the timer is still off
  - the timer has run a long stretch (3h+) since it started or since the last check-in
  - the timer is on but there's been no Claude Code activity for a while (a hint only)
  - it's past Mark's usual start and no timer today
  - evening with work logged but not submitted, or the timer still on late
  
  It never checks in twice within ~45 min, and stays quiet roughly 1–7 AM.
- *Thinking (AI, only when the watcher flags something):* a Code node builds the context (lesson 5) with the current date and time (lesson 8) and sends it to the agent on Haiku, the same model as the other check-ins. The prompt asks: is it worth saying something right now? If yes, write a short, casual human check-in ("Hey, break ended about 40 min ago, you back or still out?"). If not, stay quiet. Each rule sits inside its example (lesson 10). It returns `{send, text}`, a wrapped object (lesson 6). Likely 3–8 Haiku calls a day, pennies.
- *Sending:* the message goes to Telegram and is saved to the bot's conversation memory and a `startup_checkins` log (row security on). So the assistant doesn't repeat itself, and when Mark replies the bot knows what it asked.
- *Replying fixes things:* the main bot (Sonnet) gets timer tools back. Start (optionally "started at 5"), stop (optionally "stopped at 3:30"), fix a session's times, and "what's my timer at". So "I left at 3:30, back now" becomes one or two tool calls (lesson 2: at most 2 per turn). The bot confirms what it changed: "Done: stopped at 3:30, started again now. Today: 6h 10m."
- The silent "Check Startup Break" node is replaced by this. Before saving, check the bot token stays out of the nightly Git export (lesson 12).

**3. Editing times in the app** (`build_dashboard_actions_api.js` endpoints + `docs/index.html`, tested on a local copy before pushing)
- Home: "Working on X since 4:50 PM · *change*" while the timer runs, and today's sessions with Edit.
- Stop popup: "Stop now" or "I stopped at [time]".
- History day: session list with Edit / Delete / "+ Add time I forgot to log".
- Break popup wording: "The timer stays off until you start it again, and I'll check in when your break is up."

**4. Wrap-up**: short notes in CLAUDE.md "What's built" and `archive/ROADMAP.md`. Check off the to-do.

## Unchanged
Break button, Stop + Submit then Start later, add-on submits, the "plan tomorrow" step, manual "anything done outside Claude" rows, points rules, the existing 8am/2pm/5pm/10pm check-ins.

## Verification
- SQL: a rolled-back test: start/stop with times, edit / add / delete. Hours, `hour_worked` rows and a submitted day's result all match. Overlap, future and stop-before-start are refused.
- Assistant: in rolled-back test data, set up each situation (break over, long stretch, evening not submitted) and check that `get_timer_watch()` flags only those. Then let one real poll run and get a real Telegram check-in. Reply "I stopped at 3:30" and confirm the session, hours and points changed. Check that a second check-in doesn't come within 45 min.
- App: a local copy in the preview browser: edit a session, then check Home hours, History and the Metrics points log. Then push.

## Sessions / model
Step 1 + 2 (assistant) in one fresh session, step 3 (app editing) in the next. Switch to Sonnet in the model picker for building.
