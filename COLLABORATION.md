# Local collaboration

- Claude Code continues in the original checkout on `main`.
- Codex frontend work uses a separate worktree on `codex/frontend`.
- Frontend files live in `web/`; backend files live in `src/`.
- Assign each task a file scope. Coordinate backend API and shared file changes.
- Commit finished work before handing it to the other agent. Chat history and
  uncommitted files are not shared between worktrees.
- Keep credentials, runtime data, dependencies, and local environments out of Git.

## Setup and preview

Use Node.js >=22 and install dependencies with `npm ci` in each checkout.
The original service uses port 4400. In the Codex worktree, use:

```sh
PORT=4401 PLATFORM_DATA_DIR=./platform-data npm run platform
```

Each checkout must have its own data directory. Do not point the Codex service
at the original checkout's `platform-data`, copy its server lock, or share a
running data directory. A new data directory starts without the original
projects, schedules, model credentials, or login credentials. Configure test
settings separately when a task needs them. Check port availability first.

## Verification and merge

Run `npm run check` and the tests relevant to the task before handoff.
Review and commit changes on `codex/frontend`. In the original checkout, wait
until Claude is idle and its changes are committed, then review and merge:

```sh
git status
git diff main...codex/frontend
git merge codex/frontend
```

Resolve any conflicts and verify the integrated application. Do not switch,
reset, merge, or clean the other agent's checkout while it is working. Creating
worktrees does not automatically synchronize new commits or prevent merge
conflicts.
