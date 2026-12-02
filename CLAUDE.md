# Personal agent + Start Up Ops: read this first

Mark is the operator: he decides what gets built and reviews the result. Claude writes the code.

## How we work
- New section or feature: plan first. Read the code, show the steps, wait for Mark's approval (Plan mode), then build. Small fixes: just do them.
- Give a short rundown of what you're doing and why. Go into detail only where Mark has to decide.
- Flag anything that needs Mark (an account, money, a decision). When one problem leads to others, raise them instead of quietly growing the job.
- One feature per session. Suggest a fresh session when one runs long.
- Two sessions can run in parallel (each gets its own worktree/branch), but only on features that don't touch the same file and don't both hit the same live system. `docs/index.html` is a single live copy (publishes on push), and SQL migrations / n8n workflow scripts (`build_*.js`, `fix_*.js`) write to the live Supabase DB and n8n API, not just local files — two sessions editing the same one of these at once will conflict for real, not just at merge time.
- Keep token cost low: don't re-read big files without need, and don't re-check the live page after every small change.

## The to-do list is in Start Up Ops
`node scripts/todo.js list | add "<project>" "<text>" now|next|later|today | done <id> ["proof"] | move <id> today|tomorrow|none`
- First step of every feature (before planning or building): run `list` and look for an item it belongs to. If none, add one to today. When the whole feature works, check it off yourself.
- Big items only: a section, a feature, a problem Mark hit, a business task. Never steps.
- Mark adds items. You add one too for anything he'd want to know or decide before it gets built: a new section or feature, or a follow-up or problem that came up and is bigger than a step. If we're actively talking about it or about to build it now, add it straight to today; otherwise add it as Later.
- Keep every item current, including the ones Mark added: check it off once the whole thing works. Steps live in the approved plan, the commits and the day's breakdown (Submit reads Claude's notes and commits).
- Moving an existing Later/Next item onto today's list (`move`) still needs Mark to ask. Don't start items he hasn't asked for.
- A cloud session without `.env`: say what to add or check off instead.

## Commits
- Commit after every step that works: one piece per commit, a clear message, then push. If a later step fails, the earlier ones are safe.
- The repo is public. Before committing, check the changed files against every `.env` value, and keep personal names and details out.
- Pushing `docs/` publishes the app within about a minute, so test on a local copy first.

## Where things live
- `docs/index.html`: the Start Up Ops app (GitHub Pages, markizoita.github.io/personal-agent). It's the only copy.
- `*_sql.sql`: database changes, applied with `node run_sql.js <file>`; read with `node query_sql.js "<sql>"`. Test in a rolled-back transaction first.
- `build_*.js`, `fix_*.js`: change n8n workflows through its API, never by hand in the editor. `build_dashboard_actions_api.js` rebuilds the app's backend (it replaces the whole workflow, so run `build_auto_wrapup.js` after it to put the 4 AM wrap-up back).
- `scripts/todo.js` (the to-do list) and `scripts/claude_session_hook.js` (sends Claude Code notes to Start Up Ops after each reply).
- Server: n8n at bot.marizo.site (DigitalOcean). Workflows: main bot `lULFqqQFMNb8byt2`, Dashboard Actions API `BC820PWXlDWsV9Jo`, Error Watcher `05G7JjklTqG52UyO`, Workflow Export to Git `gtZCccTr8cMs7aDC`, Bot Review (nightly) `2Wuf0RO8sbMIiEzC`.
- Bot models: Sonnet 5.5 for Mark's messages, Haiku 5.5 for scheduled check-ins (`fix_chat_model.js`). The bot learns through approved lessons (`lessons_sql.sql`).
- Database: Supabase Pro with daily backups, locked to the server; the public key can't read anything.
- Secrets: only in `.env` (see `.env.example`), never in a script or a URL.

## What's built
- Telegram bot (personal automations): Wake Proof, health, finance (Apple Pay taps and manual), schedule, notes, Learned, TikTok, conversation memory, /tweak, error alerts, nightly workflow backup to this repo.
- Start Up Ops app: Home (Start/Stop, to-dos, proof), Metrics (level, points log and rules), Projects, History, News (empty). Submit has Claude write the day's breakdown (an add-on if submitted again) and add points automatically.
- Work timer assistant (`timer_edit_sql.sql`, `timer_assistant_sql.sql`, `build_timer_assistant.js`): start/stop/edit/add/delete sessions with times in Eastern (points follow via `ref = 'session:<id>'`); the bot's 5-minute watcher `get_timer_watch()` flags problems (break over, long stretch, no start, evening unsubmitted, timer late, Claude activity with no timer, after-midnight "still there?") and Haiku texts a short check-in (log: `startup_checkins`); Mark replies and Sonnet fixes times with timer tools. Nothing starts or stops the timer by itself. Hourly 4-9 AM `build_auto_wrapup.js` (`addon_auto_sql.sql`) submits yesterday if never submitted, or adds an add-on for new work (never while a timer runs, never an Off day); the 7 AM check-in reports it. The day ends at midnight.
- Projects: Personal agent, start up ops, News agent, Automation agency. Archived (points kept, files deleted): Vibe animation, MyFlow. Archive one with `archive_projects_sql.sql`.

## Key build lessons (details in `BUILD_LESSONS.md`; read it before building in an area)
1. Code nodes: `$now.toFormat()`, not `.format()`.
2. At most 2 tool calls per agent turn; move fixed steps out of the agent.
3. `$fromAI` gives `"null"` or `""` for unset values: take text in SQL and clean it there.
4. Supabase refuses `DELETE`/`UPDATE` without `WHERE` (use `where true`).
5. Don't use `$('Node')` in an agent prompt; build `$json.context` in a Code node.
6. Functions feeding n8n flow return an object, never a bare array.
7. Every "today" is `America/New_York`, never UTC.
8. Agents judging timing need the current time, not just the date.
9. Edit lists by key; never delete everything and re-insert.
10. Put a prompt rule inside the example it changes.
11. No web pages from n8n webhooks; host them in `docs/`.
12. Secrets hide in URLs too; anything exported to this repo must be redacted.
13. New tables and functions: turn on row security and keep the public key locked out.

## Problems noticed (technical notes, kept short; anything Mark should know or decide goes on the to-do list)
- The timer's project is picked on Home, and Claude notes take the running timer's project. Past hours were split once by `fix_project_split_sql.sql` (Nov 26-27; Nov 28 still to split after its timer stops). Commits aren't tied to a project.
- Submit reads commits from this repo only; Claude notes come only from Claude Code on Mark's PC.
- Leftover cloud branch `claude/n8n-api-auth-setup-tv37cr` (has the Projects plan, now in `plans/`; never merge it: it holds old SQL).
- About 125 loose files in the repo root (on the list: "Organize files per project"; step 7 of `plans/projects-section.md`, for its own session).

## More detail
`archive/ROADMAP.md` explains how submit, add-ons, points and the database lockdown work, plus the build history. Open it only when needed.
