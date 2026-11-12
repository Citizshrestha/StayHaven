# Wave 2 in Claude Code (runs alongside wave 1 in Kiro)

Kiro is running wave 1 (01 platform, 02 hotel admin, 03 reception, 04 waiter) on ports 3000–3003 / 5173–5176.
Wave 2 (05 kitchen, 06 super admin, 07 guest, 08 public) runs in Claude Code at the same time on ports 3004–3007 /
5177–5180, with its own worktrees and databases. The two sets don't collide. Kiro's workflow has been changed so it
no longer runs wave 2 itself: it waits for these four reports, then does the final platform pass and the summary.

## Before you start

- Load: 8 sessions at once means up to 8 backends, 8 Vite servers, 8 in-memory MongoDBs and several browsers. With
  less than ~32 GB RAM, start 2 Claude Code sessions now (06 super admin and 07 guest) and the other 2 when they finish.
- Base commit: `main` @ `67759ec`. Don't commit to `main` while the run is going.

## How to start each session

1. Open 4 Claude Code sessions in VS Code (a new Claude Code tab each, or 4 terminals running
   `cd d:\hotel-booking-order-management-system; claude`).
2. In each one, pick the model with `/model`: Opus for 06 and 07, Sonnet for 05 and 08.
3. Permissions: Claude Code asks before each command. `claude --permission-mode acceptEdits` auto-approves file edits
   but still asks for shell commands. Avoid `--dangerously-skip-permissions`: these sessions run git, npm, and
   process commands.
4. Paste the matching prompt below. If a session hits its context limit, run `/compact`, or start a new one with the
   same prompt. It resumes from its progress log.
5. When all four reports exist, tell Kiro "wave 2 done".

---

## Prompt: 05 kitchen (Sonnet)

```text
You are QA session 05 (kitchen) in a parallel QA + fix run of the StayHaven repo at d:\hotel-booking-order-management-system. You run in Claude Code. At the same time, Kiro is running wave 1: sessions 01 platform, 02 hotel admin, 03 reception and 04 waiter. Sessions 06, 07 and 08 run in other Claude Code sessions.

Read these in order before doing anything:
1. d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\00-common-rules.md (all rules apply)
2. d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\05-kitchen.md (your task: execute ALL of it: analyze, test in a real browser with Playwright, fix, re-test, report)
3. d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\reports\wave1-aborted-findings.md

Overrides for this run (they win over the files above):
- Base: main @ 67759ec. Create your worktree with: git -C d:\hotel-booking-order-management-system worktree add .worktrees/qa-kitchen -b qa/kitchen 67759ec. If .worktrees\qa-kitchen already exists with your progress log, continue in it.
- Your ports/DB: API 3004, web 5177 (--strictPort), DB stayhaven_qa_kitchen, mongodb-memory-server on 127.0.0.1:27105 (no local mongod exists). Harness: d:\hotel-booking-order-management-system\.qa-harness\kitchen\.
- Session 01 platform IS running (in Kiro) and reads every requests file hourly. File REQs for shared files in d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\requests\kitchen.md exactly as rules B describe. When one of your REQs shows "status: done in <sha>", you may run `git merge --no-edit qa/platform` on your branch (at most 3 times, record each sha in your report), then re-test the dependent checks.
- Never kill processes by name (no taskkill /IM node.exe, no Stop-Process -Name node or vite): that would kill the other 7 sessions. Stop only the PIDs you started. Never touch other .worktrees\qa-* folders, ports 3000-3003/3005-3007/5173-5176/5178-5180, other sessions' DBs, or other requests files.
- Never use the real .env files and never print secrets. Commit only on qa/kitchen; never push, never touch main.
- Keep d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\reports\kitchen-progress.md up to date after every phase (phase, checks done, bugs found/fixed with sha, open REQs, next step), so you can resume after /compact or a restart.
- You may use your own subagents for read-only analysis in parallel, but run only ONE backend + ONE frontend for this session.
- Finish with the report at reports\kitchen-report.md (rules J), stop your servers (rules K), and print a short summary.
```

## Prompt: 06 super admin (Opus)

```text
You are QA session 06 (superadmin) in a parallel QA + fix run of the StayHaven repo at d:\hotel-booking-order-management-system. You run in Claude Code. At the same time, Kiro is running wave 1: sessions 01 platform, 02 hotel admin, 03 reception and 04 waiter. Sessions 05, 07 and 08 run in other Claude Code sessions.

Read these in order before doing anything:
1. d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\00-common-rules.md (all rules apply)
2. d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\06-superadmin.md (your task: execute ALL of it: analyze, test in a real browser with Playwright, fix, re-test, report)
3. d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\reports\wave1-aborted-findings.md

Overrides for this run (they win over the files above):
- Base: main @ 67759ec. Create your worktree with: git -C d:\hotel-booking-order-management-system worktree add .worktrees/qa-superadmin -b qa/superadmin 67759ec. If .worktrees\qa-superadmin already exists with your progress log, continue in it.
- Your ports/DB: API 3005, web 5178 (--strictPort), DB stayhaven_qa_superadmin, mongodb-memory-server on 127.0.0.1:27106 (no local mongod exists). Harness: d:\hotel-booking-order-management-system\.qa-harness\superadmin\.
- No seed script creates a superadmin: create one in YOUR DB with your throwaway script (backend\scripts\_qa_tmp_superadmin.js, deleted at the end), plus the companies, hotels, users, bookings, payments, reviews and content your prompt lists. Security comes first: this is the highest-privilege surface.
- Session 01 platform IS running (in Kiro) and reads every requests file hourly. File REQs for shared files in d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\requests\superadmin.md exactly as rules B describe. When one of your REQs shows "status: done in <sha>", you may run `git merge --no-edit qa/platform` on your branch (at most 3 times, record each sha in your report), then re-test the dependent checks.
- Never kill processes by name (no taskkill /IM node.exe, no Stop-Process -Name node or vite): that would kill the other 7 sessions. Stop only the PIDs you started. Never touch other .worktrees\qa-* folders, ports 3000-3004/3006-3007/5173-5177/5179-5180, other sessions' DBs, or other requests files.
- Never use the real .env files and never print secrets. Commit only on qa/superadmin; never push, never touch main.
- Keep d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\reports\superadmin-progress.md up to date after every phase (phase, checks done, bugs found/fixed with sha, open REQs, next step), so you can resume after /compact or a restart.
- You may use your own subagents for read-only analysis in parallel, but run only ONE backend + ONE frontend for this session.
- Finish with the report at reports\superadmin-report.md (rules J), stop your servers (rules K), and print a short summary.
```

## Prompt: 07 guest (Opus)

```text
You are QA session 07 (guest) in a parallel QA + fix run of the StayHaven repo at d:\hotel-booking-order-management-system. You run in Claude Code. At the same time, Kiro is running wave 1: sessions 01 platform, 02 hotel admin, 03 reception and 04 waiter. Sessions 05, 06 and 08 run in other Claude Code sessions.

Read these in order before doing anything:
1. d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\00-common-rules.md (all rules apply)
2. d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\07-guest.md (your task: execute ALL of it: analyze, test in a real browser with Playwright (WebKit iPhone + Chromium Android first), fix, re-test, report)
3. d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\reports\wave1-aborted-findings.md
4. d:\hotel-booking-order-management-system\.claude\agent-memory\stayhaven-senior-engineer\socket_guest_support.md

Overrides for this run (they win over the files above):
- Base: main @ 67759ec. Create your worktree with: git -C d:\hotel-booking-order-management-system worktree add .worktrees/qa-guest -b qa/guest 67759ec. If .worktrees\qa-guest already exists with your progress log, continue in it.
- Your ports/DB: API 3006, web 5179 (--strictPort), DB stayhaven_qa_guest, mongodb-memory-server on 127.0.0.1:27107 (no local mongod exists). Harness: d:\hotel-booking-order-management-system\.qa-harness\guest\.
- Guest ordering also reaches the kitchen and waiter dashboards. For realtime checks, open /kitchen-dashboard and /waiter-dashboard in YOUR OWN app instance (ports 3006/5179) to confirm delivery, but don't edit their files: note issues as findings for sessions 04/05 in your report.
- Session 01 platform IS running (in Kiro) and reads every requests file hourly. File REQs for shared files in d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\requests\guest.md exactly as rules B describe. When one of your REQs shows "status: done in <sha>", you may run `git merge --no-edit qa/platform` on your branch (at most 3 times, record each sha in your report), then re-test the dependent checks.
- Never kill processes by name (no taskkill /IM node.exe, no Stop-Process -Name node or vite): that would kill the other 7 sessions. Stop only the PIDs you started. Never touch other .worktrees\qa-* folders, ports 3000-3005/3007/5173-5178/5180, other sessions' DBs, or other requests files.
- Never use the real .env files and never print secrets. Commit only on qa/guest; never push, never touch main.
- Keep d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\reports\guest-progress.md up to date after every phase (phase, checks done, bugs found/fixed with sha, open REQs, next step), so you can resume after /compact or a restart.
- You may use your own subagents for read-only analysis in parallel, but run only ONE backend + ONE frontend for this session.
- Finish with the report at reports\guest-report.md (rules J), stop your servers (rules K), and print a short summary.
```

## Prompt: 08 public site (Sonnet)

```text
You are QA session 08 (public) in a parallel QA + fix run of the StayHaven repo at d:\hotel-booking-order-management-system. You run in Claude Code. At the same time, Kiro is running wave 1: sessions 01 platform, 02 hotel admin, 03 reception and 04 waiter. Sessions 05, 06 and 07 run in other Claude Code sessions.

Read these in order before doing anything:
1. d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\00-common-rules.md (all rules apply)
2. d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\08-public-site.md (your task: execute ALL of it: analyze, test in a real browser with Playwright, fix, re-test, report)
3. d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\reports\wave1-aborted-findings.md

Overrides for this run (they win over the files above):
- Base: main @ 67759ec. Create your worktree with: git -C d:\hotel-booking-order-management-system worktree add .worktrees/qa-public -b qa/public 67759ec. If .worktrees\qa-public already exists with your progress log, continue in it.
- Your ports/DB: API 3007, web 5180 (--strictPort), DB stayhaven_qa_public, mongodb-memory-server on 127.0.0.1:27108 (no local mongod exists). Harness: d:\hotel-booking-order-management-system\.qa-harness\public\.
- Treat every payment, webhook and amount finding as P0. Payment gateways: sandbox/test mode only. If no test keys are configured in your worktree's env, use the backend's mocked tests (npm run test:gateway, test:wallet, test:card, test:banktransfer) and mark live-gateway browser checks BLOCKED. Never trigger a real charge.
- Session 01 platform IS running (in Kiro) and reads every requests file hourly. File REQs for shared files in d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\requests\public.md exactly as rules B describe. When one of your REQs shows "status: done in <sha>", you may run `git merge --no-edit qa/platform` on your branch (at most 3 times, record each sha in your report), then re-test the dependent checks.
- Never kill processes by name (no taskkill /IM node.exe, no Stop-Process -Name node or vite): that would kill the other 7 sessions. Stop only the PIDs you started. Never touch other .worktrees\qa-* folders, ports 3000-3006/5173-5179, other sessions' DBs, or other requests files.
- Never use the real .env files and never print secrets. Commit only on qa/public; never push, never touch main.
- Keep d:\hotel-booking-order-management-system\.agents\tasks\qa-parallel\reports\public-progress.md up to date after every phase (phase, checks done, bugs found/fixed with sha, open REQs, next step), so you can resume after /compact or a restart.
- You may use your own subagents for read-only analysis in parallel, but run only ONE backend + ONE frontend for this session.
- Finish with the report at reports\public-report.md (rules J), stop your servers (rules K), and print a short summary.
```
