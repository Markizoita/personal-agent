# Plan: the day stays current (#154), asking about untimed work (#155)

## Context
- Submitting again already works as an add-on: it covers only work since the last submit and adds a new part. But it only happens when Mark presses Submit again, so later work (a build running while he's out, late-night fixes) never reaches the day.
- "Log a task" overlaps with Proof: Submit already reads proof and gives points for it automatically.
- Claude Code notes carry a time on every reply ("- 22:52 ..."), so the watcher can see Claude activity that no timer session covers. Commits are read from GitHub only at Submit, but nearly all come from Claude sessions, so the notes cover them.
- Every Start Up Ops "today" flips at midnight ET: `startup_today()` and `(x at time zone 'America/New_York')::date` in about 40 functions, plus the day the Claude notes hook writes. That stays: the day ends at midnight.

## Mark's decisions (Dec 1)
- The day ends at **midnight** ET, as today: anything after 12 AM is the new day (no 4 AM day; #158 dropped).
- At 4 AM the day that just ended gets wrapped up automatically: an add-on if it was already submitted and has new work, or **a submit for him if he never submitted it**, after a "still there?" check-in first.

## Step B: #154, the day stays current (`addon_auto_sql.sql`, `build_dashboard_actions_api.js`, `build_timer_assistant.js`, `docs/index.html`)
1. **New work counts Claude notes too**: `startup_has_new_work()` also sees Claude Code notes written after the last submit.
2. **"Still there?" check**: a new watcher reason `day_open`. After midnight, when the day has work, isn't submitted and nothing has happened for an hour, Haiku asks once, e.g. "Still going? If not, I'll wrap up Tuesday for you at 4 AM." Quiet hours move to 4–7 AM so this can reach him while he's up.
3. **4 AM wrap-up**: a schedule in the Dashboard Actions API runs the existing submit chain (facts, commits, Claude breakdown, points) for the day that just ended. It's a server-side entry, no dashboard login.
   - Already submitted with new work since → an add-on.
   - Never submitted and has work → submitted for him (same result rules as the button: proof = Win, 10+ min = Showed up).
   - No work at all → left alone.
   - The 7 AM watcher run tells him on Telegram: "I wrapped up Tuesday for you: 12h 20m, Win. Reply if anything's off."
4. **Drop the "Log a task" card** from Home. Points still come from proof at Submit; the Metrics points log and the Tomorrow card stay.
5. Test on a local copy of the app, then push. Test the 4 AM path by running it once by hand.

## Step C: #155, the assistant asks about untimed work (`timer_assistant_sql.sql`, `build_timer_assistant.js`)
1. **Watcher reason `untimed_work`**: today's Claude note times that no timer session covers (10 min slack), grouped into stretches (notes under 30 min apart). A stretch of 20+ min that ended 20+ min ago, with the timer off, gets asked about once.
2. **Haiku example**: "Saw Claude Code activity on Personal agent from about 8:10 to 9:40pm with the timer off. Want me to add that as work time?" Quiet if Mark already said he's away and Claude is running alone.
3. **Sonnet bot**: new `add_timer_session` tool (uses `add_startup_session`, same checks). The WORK TIMER line also lists untimed stretches, so "yes, add it" is one call; "no, Claude ran alone" adds nothing.
4. Test in a rolled-back transaction with fake notes, then a rolled-back replay of "yes add it" / "no", then apply and commit.

## Order and sessions
B then C, one after the other: both change `get_timer_watch()` and the watcher prompt. Build on Sonnet.
