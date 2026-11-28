# Start Up Ops: Projects section rebuild (handover for the laptop session)

Mark approved this to be built by the **laptop session** (it owns `docs/` and has `.env`). The cloud session only wrote this plan; it changed nothing.

## Context
Mark's open Start Up Ops to-dos all point at the Projects tab: today it's a flat list of cards, and its numbers are wrong.
- **#81 Fix project metrics.** Start Up Ops work is counted under "Personal agent" (the Telegram bot), but Mark sees them as 2 projects. The cause: `onTimerButton()` in `docs/index.html` always starts the timer with `{ project: 'Personal agent' }`, and Claude notes and commits from this repo are filed there too (CLAUDE.md "Problems noticed"). Live data: Personal agent 71.0h and 7 shipped; "start up ops" 0h.
- **#88 Settings for the project section.** Mark can't add a project by hand or change its status (Building / Parked / ...).
- **#89 + #90 (the same item twice).** Tap a project to open its own page: to-dos, notes (a notepad he can write in), files and metrics.
- **#91 Organize files per project.**

Mark's answers:
- **Files** = a list of links per project (Google Docs, Drive folders, claude.ai docs, GitHub folders). No uploads.
- **Notes** = app-only notepad per project. Keep them separate from Telegram notes.
- **Past hours:** a rough split is fine. Base it on when the personal-automation work and the Start Up Ops work happened.

## What exists (reuse, don't rebuild)
- **App:** `docs/index.html`. `loadProjects()` renders the cards (stats, to-do list via `todoRow()`, add form, recently done, archived section). `call(path, body)` posts to `https://bot.marizo.site/webhook/<path>` with the login token.
- **Backend:** Dashboard Actions API workflow `BC820PWXlDWsV9Jo`, rebuilt by `build_dashboard_actions_api.js`. Pattern: webhook, then a token-checked `dashboard_*(p_token, ...)` that calls a plain SQL function.
- **Already in place:**
  - `dashboard-projects` calls `get_dashboard_projects()`, which returns hours, week, last 7 days, shipped, to-dos, recent done, points and summary.
  - `dashboard-set-project` calls `set_startup_project(name, status)`, which upserts a project and its status. No UI uses it yet.
  - `startup_projects` has `summary`; `archive_projects_sql.sql` handles Archived.
  - `start_startup_session(project, kind)` already stops a running session (with its hours XP) before starting another.
- **Project columns already on the data:** `startup_sessions.project`, `game_task_log.project`, `startup_todos.project`, `claude_sessions.project`.
- **Rules:** new tables get row security on and the public key locked out (lesson 13). Functions feeding n8n return an object (lesson 6). Test SQL in a rolled-back transaction, then apply with `node run_sql.js`.

## Steps (one commit each, push after each works)

### 1. Project settings (#88)
- **SQL (`projects_sql.sql`):** `set_startup_project` gains optional rename and summary. Renaming updates `startup_projects`, then `project` in `startup_sessions`, `startup_todos`, `game_task_log`, `claude_sessions` and `startup_proof`, all in one function. Add a `dashboard_rename_project` token wrapper, or extend `dashboard_set_project`.
- **App:** a "+ New project" button on the Projects tab (name, status). On each project page, a small Settings section: status dropdown (Building / Testing / Parked / Archived), rename and summary. Archive uses the same status.

### 2. Project page (#89, #90)
- **SQL:** add `get_project_page(name)`, returning:
  - everything `get_dashboard_projects()` gives for that project
  - last 30 days of hours (daily)
  - points by power (Work / Shipping / Selling / Earning)
  - win days
  - shipped items with their notes
  - first and last worked
  - notes and links (steps 3 and 4)
- **Endpoint:** add a `dashboard-project` endpoint, with `dashboard_get_project(p_token, p_name)`.
- **App:**
  - Tapping a project card opens an in-app project view, with a back button and `#project=<name>` in the URL so it survives reload.
  - Sections: Metrics (stat row plus the 30-day bar chart, same style as the cards), To-dos (move the existing list, add form and recently done here), Notes, Links, Settings.
  - The Projects tab list stays as the overview: lighter cards, tap to open.

### 3. Project notes (app only)
- **New table** `project_notes(id, project, text, created_at, updated_at)`. Mark approved notes; this is the table for them. Row security on.
- **SQL functions:** `add_project_note`, `edit_project_note` and `delete_project_note`, plus token wrappers and 3 endpoints.
- **App:** a notepad box (multi-line, Save). Notes listed newest first with edit and delete (confirm before delete).

### 4. Project links ("files", and #91 "organize files per project")
- **New table** `project_links(id, project, title, url, kind, created_at)`. `kind` is detected from the URL: Google Doc, Drive folder, claude.ai, GitHub or other. Row security on.
- **SQL functions:** `add_project_link` and `delete_project_link`, with endpoints.
- **App:** a Links list with an icon by kind, opening in a new tab, plus an add form (title and URL).
- **Seed it with what's known:**
  - Personal agent: GitHub repo, the Vision & PRD doc, the Build Prompts doc
  - start up ops: the app URL, the Start Up Ops doc, the Levels/XP doc, the Start Up Ops Dashboard design
  - Automation agency: Automation vs. Agents notes
  Mark can add the rest.
- **The repo's own files:** the ~125 loose root files are the other half of #91. Mark now wants that done too, so it's step 7 below.

### 5. Right project going forward (#81)
- **App:** the Start button asks which project, using a dropdown of active projects that defaults to the last one used, instead of hardcoding `'Personal agent'`.
- **Claude notes hook:** `scripts/claude_session_hook.js` files notes under the project of the timer's open session (via `get_startup_open_session()`), falling back to Personal agent.

### 6. Fix the past numbers (#81), rough split, one-off
All Personal agent hours before Nov 26 are Telegram bot work. Nov 26–28 mixed in the Start Up Ops build, based on the day breakdowns (`startup_submissions`), the shipped notes (`game_task_log` 129–138) and the Claude notes.

| Day | Personal agent hours now | Move to start up ops | Why |
|---|---|---|---|
| Nov 2–25 | 46.4 | 0 | Telegram bot, finance, wake, schedule, notes, Learned, TikTok |
| Nov 26 | 13.2 | ~9.0 | Game (The Climb), Start Up Ops first version, dashboard login; error alerts and /tweak stay with the bot |
| Nov 27 | 7.6 | ~5.6 | Dashboard on GitHub Pages, home page, submit, points, history rebuild; server, token and backups stay with the bot |
| Nov 28 | 3.9 | ~2.9 | To-do list in Start Up Ops, archived projects; the Apple Pay fix stays with the bot |
| **Total** | **71.0** | **~17.5** | Result: Personal agent ~53.5h, start up ops ~17.5h |

Also move with the hours:
- **Shipped:** move #134 (Nov 26, "Start Up Ops first version...") and #138 (Nov 27, "Start Up Ops home page...") to start up ops. Result: Personal agent 5, start up ops 2.
- **Points:** for Nov 26–28, move the `hour_worked` XP in the same proportions, and move the `win_day` entries to start up ops. Total XP stays exactly the same, and history is never re-scored.

How to do it:
- Write a one-off `fix_project_split_sql.sql` that splits each of those days' sessions at a point in time, so the moved hours become their own session row on start up ops.
- Split the matching `hour_worked` rows the same way (xp × fraction).
- Run it first in a rolled-back transaction, and show Mark the before/after totals per project.
- Apply it only after his OK.

### 7. Organize the repo's files (#91, second half), done LAST
Decision (Mark asked, and agreed): **one repo, folders per project.** The bot and Start Up Ops share one database, one n8n server and one `.env`, so splitting them into two repos would let two sessions change the same function without seeing each other (this already happened with 4 functions). Future **client** work gets its own repo each, never in this public one; each client becomes a project in Start Up Ops with a link to their repo.

Proposed layout (the loose root files move by project):
```
docs/                      the app: stays (GitHub Pages serves it)
scripts/                   todo.js, claude_session_hook.js: stay (the hook points here)
workflow_exports/          stays (the nightly export workflow writes here)
env.js run_sql.js query_sql.js supabase_sql.js   stay at the root (every session runs these)
bot/                       Telegram bot
  sql/                     daily form, schedule, notes, learned, tiktok, wake proof, conversation, finance
  n8n/                     build_*.js / fix_*.js for the main bot workflow
startup-ops/               Start Up Ops
  sql/                     startup, homepage, addon, points, todos, archive_projects, dashboard_login, dashboard_reads, game, projects (new)
  n8n/                     build_dashboard_actions_api.js, set_dashboard_password.js
shared/                    security_lockdown.sql and anything both use
archive/                   already holds old docs; one-off scripts for work that is long finished go here
```
Rules for the move:
- **One mechanical commit, nothing else changed in it**, using `git mv` so history follows each file. Do it only when no other session has unpushed work (e.g. right after the Projects build is pushed), because it touches almost every file.
- **Old one-off `build_*.js` / `fix_*.js`** (already run, "kept as a record, not meant to be re-run") go to `archive/`, untouched. Scripts still re-run (`build_dashboard_actions_api.js`, `set_dashboard_password.js`) move with their project; fix their `require('./env')` to the new relative path.
- **Before moving, list what points at paths:** `git grep` for each filename in `CLAUDE.md`, `README.md`, `.claude/`, `scripts/`, `docs/` and the Workflow Export workflow. Update every hit.
- **Update `CLAUDE.md` "Where things live"** and `README.md` to the new layout (`node run_sql.js startup-ops/sql/<file>.sql`).
- **Add a short `README.md` in each folder** saying what lives there and which functions it owns.
- Check off #91 once the Projects links (step 4) and this move are both done.

Check after moving: `node scripts/todo.js list` works, `node run_sql.js` runs a harmless query, the session hook still sends a note, the app still loads from Pages, and `git grep` finds no leftover old paths.

## Hand-over to the laptop session
This plan file lives only in the cloud sandbox, so the laptop session can't see it. Nothing here is code yet, so there is nothing to merge.
1. After approval, the cloud session saves this plan into the repo as `plans/projects-section.md` and pushes it to its own branch `claude/n8n-api-auth-setup-tv37cr` (the only branch it may push to). The repo is public, so it contains no passwords or keys.
2. In the laptop session, Mark says: "Fetch branch `claude/n8n-api-auth-setup-tv37cr`, read `plans/projects-section.md` from it, then build it following CLAUDE.md." The laptop session re-confirms the plan with Mark as CLAUDE.md requires, then builds step by step.
3. **Do not merge that branch into `master`.** It also holds older copies of `game_sql.sql` / `dashboard_sql.sql` (including an older `get_dashboard_projects`) that would overwrite the laptop session's newer work. Take only the plan file: `git show origin/claude/n8n-api-auth-setup-tv37cr:plans/projects-section.md > plans/projects-section.md`.
4. Add a one-line to-do for the Projects build and the repo clean-up in Start Up Ops only if Mark wants it (existing items #81, #88, #89, #90, #91 already cover everything).

## Verification
- **SQL:** each file tested in a rolled-back transaction (like `game_test.sql`), checking per-project totals before and after. Overall XP and hours must be unchanged by step 6.
- **Endpoints:** curl with a real token. Also check that a wrong token gets "invalid session".
- **App:** test on a local copy of `docs/index.html` first, on phone width and desktop:
  - open a project
  - add, edit and delete a note
  - add and open a link
  - change status
  - add and rename a project
  - start the timer on start up ops, then stop
  Push `docs/` only after this.
- **To-do list:** check off #81, #88, #89, #90 and #91 with `node scripts/todo.js done <id>`, each only once it works on the live app. Mark adds `move`s himself.
