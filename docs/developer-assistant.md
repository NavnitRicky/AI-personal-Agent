# Developer Assistant (Phase 6)

Code assistance, a permission-gated project workspace, suggested
edits as diffs, approved command execution, and Git integration —
inside MyPersonalAI, on this machine only. No new dependencies
(Node built-ins: `fs`, `path`, `crypto`, `child_process`).

## What it does

- **Code assistance** (Developer → Code Assist, or chat/agent:
  "explain this error: …", "write a function to …", "review this
  code"): explain, generate, debug errors/stack traces, review,
  suggest improvements, explain architecture, generate
  documentation, create test cases, explain Git errors, deployment
  help, database query help. Goes through the provider architecture
  (`backend/src/providers/`). When no provider is configured or it
  fails, you get **structured deterministic guidance labelled as
  degraded** — stack traces are parsed and Git errors explained
  deterministically, but no code is fabricated and presented as
  verified. Code blocks are syntax-highlighted (built-in tokenizer,
  no dependency).
- **Project workspace** (sidebar → Developer): register project
  folders per account. File tree, read-only viewer, bounded code
  search, dependency/architecture analysis from real files
  (`package.json` scripts/deps, manifests, entry points, test
  folders).
- **Suggested edits**: AI ("Suggest edit") or manual edits are shown
  as a unified diff first. Applying requires approval bound to the
  exact project + path + new-content hash + base-content hash +
  diff hash (single-use token, 5-minute expiry). If the file
  changed since preview, applying is refused. Overwritten files are
  backed up under `backend/data/users/<account>/dev-backups/`, and
  every edit is recorded in the activity log. New files use the
  same flow.
- **Command execution**: detected test/build/lint commands (from
  `package.json`, package manager from the lockfile) or an exact
  command you type. Always previewed with the exact command line
  and approved before running, inside the registered root, with a
  scrubbed environment, no interactive input, a timeout
  (default 120 s, max 300 s) and capped output (200 KB/stream).
  Exit code, timeout and truncation are reported honestly; test
  pass/fail counts are parsed from real output (node:test, Jest,
  Vitest, Mocha) and never invented.
- **Git**: status/diff/log/branches (read-only; secret-file diff
  hunks hidden). Add+commit (exact files + message), branch-create
  and push (exact remote URL + branch) are approval-gated.
  **Force push is refused outright** — there is no flag to enable
  it. Git errors are explained in plain language from the real
  stderr.
- **Agent**: "run tests in MyApp", "show git status", "search the
  code for X in MyApp", "commit changes in MyApp with message:
  "…"" are parsed deterministically; the approval card shows the
  exact command/diff/files. Ambiguous project/file/message →
  clarification, never a guess. Model-proposed developer tools are
  rejected in plan repair.

## Safety model

### Allowlist
The assistant can only touch folders **you registered** on your
account. Every path is resolved inside the registered root:
absolute paths, `..` traversal and symlink escapes are refused
(and tested). Registering `/`, system folders, or your whole home
folder is refused — register the specific project. Unregistering
removes only the registration; files are untouched. Registrations
are per-account: another account sees an empty list and cannot
resolve your projects.

### Secret protection
Secret files are **never read, searched, edited, committed or sent
to the AI provider**: `.env*` (except `.env.example`/`.sample`/
`.template`), `*.pem`, `*.key`, `*.p12`, `credentials*`, `id_rsa*`
and friends, anything under `.ssh/`, `.aws/`, `.gnupg/`, token
files, `.npmrc`/`.netrc`, service-account JSON. Reads are refused
with an explanation; search/analysis skip them; the tree marks
them with a lock. As defence in depth, secret-looking values in
normal text/code are redacted before reaching the provider or
logs, command output is redacted, and commands referencing secret
files are refused.

### Command policy
- **Allowlist class** (`npm/pnpm/yarn test|run build|lint|…`,
  `node --test`, `git status|diff|log|branch` read forms): parsed
  to argv, run **without a shell**. Still approval-gated.
- **Arbitrary commands**: run in a shell only after explicit
  approval of the exact full text.
- **Destructive** (`rm -rf <path>`, `git reset --hard`,
  `git clean -f`, `DROP TABLE`, `chmod -R`, `kill -9`, dependency
  install/remove, git commit/push/merge…): shown with a clear
  warning; approval requires explicitly acknowledging it.
- **Refused outright** (no approval can run them): `sudo`/`su`,
  force push, `mkfs`/partitioning, `dd of=/dev/…`, shutdown/
  reboot, fork bombs, pipe-to-shell (`curl | sh`), `rm -rf` of
  `/`, `~`, home, `..`, `*` or the project root, environment
  dumping (`env`/`printenv`), and any command referencing secret
  files.
- Environment is an allowlist (`PATH`, `HOME`, `USER`, `LANG`, …)
  — backend API keys/tokens never reach child processes.
  `GIT_TERMINAL_PROMPT=0`, so git never hangs asking for
  credentials; this app never asks for or stores git credentials.

### Approval binding
Edits, commands and git writes use the same bound single-use
approval tokens as email/calendar/social (Phase 3): preview →
exact payload shown → token bound to its hash → execute must
present the token with an identical payload. Tampering with the
diff/command/files/message after preview invalidates approval.
The planner never self-approves; the permissions registry
(`backend/src/services/permissions.js`) is the authority.

## Limits (honest)

- File reads cap at 512 KB, edits at 1 MB, search scans at most
  2,000 files / 200 matches, tree at 2,000 entries. Dependency and
  build folders (`node_modules`, `.git`, `dist`, …) are excluded
  from tree/search/analysis.
- Approval tokens expire after 5 minutes; an expired approval must
  be previewed again (by design — the file/command may have
  changed).
- AI edits replace the whole file content (diff shown); very large
  files may exceed provider output limits — edit manually then.
- Commands are not sandboxed beyond root + scrubbed env + policy:
  an approved arbitrary command can do what your user account can
  do inside that folder. That is why exact-text approval exists.
- Git push uses your machine's existing git credentials (SSH key /
  credential helper); if they are missing, git's real error is
  shown and explained.

## API

All under `/api/dev`, authenticated, per-account. See
`backend/src/routes/devRoutes.js` for the full list
(projects/tree/file/search/analyse/commands, edit preview/apply,
suggest-edit, command preview/run, git status/diff/log/branches,
commit/branch/push preview+execute, assist).

## Tests

`backend/tests/phase6.test.js` (temp project dirs + a real temp git
repository; AI provider unconfigured so degraded paths are the ones
exercised — labelled in the test file) and
`frontend/tests/devHighlight.test.js`.
