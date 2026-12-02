# Smarter, self-improving bot: saved plan (Dec 1, 2026)

Status: **saved for later.** Needs its own in-depth planning session before anything is built. To-do #141.

## Where it is now
- Sonnet 5.5 answers Mark's messages; Haiku 5.5 does the scheduled check-ins (`fix_chat_model.js`).
- A nightly review runs at 10:05 PM as its own workflow (`build_nightly_review.js`). It reads the day's chats, /tweaks and errors and proposes lessons on Telegram. Mark approves them with "yes 1 3, no 2", and approved lessons go into every chat message (`lessons_sql.sql`).
- Errors are saved to `bot_errors`.
- `scripts/replay_bot.js` re-runs real past messages through the live prompt without saving anything.
- Podcast numbers are parsed in SQL (`learned_parse_sql.sql`).

## Problems found
- **The loop is stuck at approval.** The first review's 8 lessons are all still pending, so nothing has been learned yet.
- **One agent does everything.** It has a ~25,600-character prompt and 33 tools covering finance, health, schedule, notes, Learned, TikTok, Start Up Ops and check-ins. Every message carries every rule, rules from one area leak into another, and similar tools get mixed up. Each new feature makes this worse.
- The "API cost guard" was never built.

## The knobs (what makes an assistant good, ordered by impact here)

| Knob | What it means | Now |
|---|---|---|
| 1. Scope | How many jobs one agent juggles | One agent, 33 tools: the biggest problem |
| 2. Tests | Real messages with the right outcome, re-run after every change | Replay tool exists, no test set |
| 3. Code vs model | Exact work (numbers, dates, totals, parsing) done in SQL/code | Podcast parsing moved to SQL and it worked |
| 4. Context | What it sees per message: time, today's state, history, lessons | Good |
| 5. Instructions | Clear rules, each next to its example | Long, mixed across areas |
| 6. Learning | Mistakes become rules, and rules get tested | Built, stalled at approval |
| 7. Input design | Buttons, shortcuts, confirmations | Text only; one-tap buttons would cut mix-ups |
| 8. Model | The right model per job | Sonnet chat, Haiku check-ins |
| 9. Cost | Tokens per message, caching, limits | Caching on, no tracking |
| 10. Reliability | Errors caught, alerts, fallbacks | Error Watcher + error log |

The key idea is **tests before tuning**. With a test set, a model swap or a prompt cut becomes a measurement ("passes 46/50 at a fifth of the cost") instead of a guess.

## The pieces

### 1. Learning loop
- A separate reviewer bot (the nightly review) watches the assistant. Keeping it separate means it can run offline on a stronger model without ever slowing down chats.
- It **never** changes anything by itself. Mark approves every change.
- Lessons are reviewed in Start Up Ops at breakdown time: approve / reject / edit, plus a "why" box. Telegram approval stays as a backup.
- Approved rule → goes into that area's instructions. Code problem → becomes a to-do.

```
Every day   chats ─► errors, /tweaks, corrections saved
10:05 PM    reviewer ─► proposes lessons + code fixes
Breakdown   Mark approves / rejects / edits, says why
            approved lesson ─► that area's rules + a new test case
Weekly      replay all test cases ─► score + anything that broke
            reviewer proposes merging/pruning lessons into the prompt ─► Mark approves
Monthly     cost per message, failures per area, cheaper-model trial
```

### 2. Test set
- Every approved lesson's example becomes a test case: the message plus the expected result.
- Tests check the database result (did the right row change?), not only an AI judge's opinion.
- Keep some cases held back and never tune against them.
- A change ships only if it fixes things without breaking old cases.

### 3. Cost tracking
- Log tokens and cost per message.
- A weekly cost line in the report.
- An alert when a daily cap is reached.

### 4. Split the bot
- A small, cheap router sends each message to one specialist: Money, Health, Schedule, Notes, Learned, Start Up Ops, or plain chat. Messages that touch two areas go to both.
- Each specialist has only its own rules, tools and lessons.
- Measure with the test set before and after.

### 5. Cheaper models
- After the split, test cheaper or open-source models (e.g. via OpenRouter or Groq) on each specialist's tests.
- Small specialists with 4 to 6 tools are a fair test; 33 tools are not.
- **Needs Mark:** a paid account with a few dollars on it.

## Order inside this feature
1. Learning loop
2. Test set
3. Cost tracking
4. Split the bot
5. Cheaper models

## Research used
- OpenAI cookbook, self-evolving agents: https://developers.openai.com/cookbook/examples/partners/self_evolving_agents/autonomous_agent_retraining
- Fireworks, self-improving agents + eval protocol: https://fireworks.ai/blog/self-improving-agents-eval-protocol
- "LLM-as-a-Judge Is Not an Oracle" (deterministic guardrails): https://arxiv.org/pdf/2609.02246
- Datadog Bits Evals (humans pick what matters): https://www.datadoghq.com/blog/bits-evals.md
- Pydantic, agent optimization platforms 2026: https://pydantic.dev/articles/best-ai-agent-optimization-platforms-2026
