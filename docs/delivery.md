# Ataraxia delivery

Acceptance for each roadmap item, the test strategy, and decisions left for setup.
Status lives in the [roadmap](roadmap.md); the delivery loop in
[agent workflow](agent-workflow.md).

## Acceptance

### L01 Lessons-first plan

The product, lessons, architecture, deployment, and roadmap documents describe the
lesson loop, the activity record, SQLite storage, the Claude CLI worker, and the
security model. Superseded habit and discovery designs are removed from current docs
(Git history keeps them).

### L02 SQLite storage foundation

Redis is removed. The API and worker open one SQLite file on the `ataraxia-data`
volume with WAL mode, foreign keys, and a busy timeout. Numbered migrations run at
startup under a lock, and the app refuses a newer schema. Readiness checks a bounded
query; the worker heartbeat reflects database contact. The smoke check proves the
database survives container recreation and that only nginx publishes a port.

### L03 Owner identity, settings, lessons API, activity, worker loop

- `firebase` mode: missing/invalid/expired tokens get 401, a valid non-owner token 403,
  and missing configuration stops the API. Verified with locally signed test tokens
  and a fake key source; no network in unit tests.
- `local` mode works only when set explicitly; the runtime Compose file defaults to
  `firebase`. It refuses requests with a non-loopback `Host` or Tailscale identity
  headers.
- Settings validate the time zone (IANA), subjects (catalog IDs), length, and hour.
- Lesson requests and follow-ups create jobs and enforce the daily cap and waiting
  limit; the daily ensure is idempotent.
- Saved, rating, finished, flag, opened, and reading endpoints are idempotent, write
  exactly one event per real change, and bound their inputs.
- Library pagination is stable across lessons created in the same second; filters
  and search work.
- Progress returns correct streaks across time-zone day boundaries, totals, and the
  per-subject breakdown.
- Reading reports upsert sessions idempotently; repeated reports never double-count.
- Export contains every durable table; `python -m ataraxia.tools export`, `stats`, and
  `backup` work with `--help` and useful exit codes.
- The worker loop (recovery, morning scheduling, daily cap, attempts, usage-limit
  waiting, atomic publication, heartbeat) runs with the deterministic fake generator,
  so a requested lesson goes from queued to ready without Claude.

### L04 Claude CLI lesson generation

- The worker image installs a pinned Claude Code version; the API image does not
  contain it; only the worker mounts the login volume.
- The subprocess gets the documented flags, an empty working directory, an explicit
  environment without API-key variables, and a hard timeout.
- CLI results map to the error codes in [lessons](lessons.md#attempts-and-errors).
- The prompt includes the subject guidance, length target, recent titles, and taste
  hints; validation rejects out-of-range output.
- Illustrations keep only HTTPS images on `upload.wikimedia.org` or `thumb.wikimedia.org`
  and never block publication.
- Unit tests use a fake CLI runner and fake Wikipedia client. Real lessons are
  generated through the CLI with the owner's subscription and inspected before merge.

### L05 Reading-room frontend

- Sign-in (firebase mode), local-mode notice, sign-out.
- Today shows the daily lesson in each state (none yet, waiting, preparing, ready,
  failed with a reason) and polls only while work is waiting or running.
- The reader renders Markdown, math, code, tables, and illustrations; records open,
  reading time, and scroll; offers save, rating, finish, flag, and follow-ups.
- Library filters and search; Progress streaks, totals, subjects, recent weeks;
  Settings saves and reports errors.
- Works at 360 px wide, in light and dark themes, with keyboard use and reduced
  motion. Screenshots at phone width are part of the PR.
- The runtime frontend sends a Content Security Policy and basic security headers.

### L06 Private phone access and backups

The app runs on the owner's VM, reachable only over Tailscale with HTTPS; SSH accepts
keys only; Firebase sign-in works on the phone; the worker is logged in to Claude.
A daily SQLite backup leaves the host, and a restore into an empty volume shows the
same lessons and events. See [deployment](deployment.md).

### N01 Notes storage and API

- A note is stored on a passage or on a lesson, with or without a message. Repeating a
  request changes nothing; the same message ID with other words edits it, and an ID
  already used elsewhere is refused.
- Messages can be added, edited, and deleted; deleting a note removes its text from
  every table, and the activity record never holds any.
- `GET /notes` filters by kind, subject, and text, and pages without repeating or
  skipping notes that have not changed. Search ignores case, accents, and the
  difference between straight and typographic quotes.
- Every request body is bounded; making, writing in, and deleting a note write their
  events in the same transaction.
- The migration is additive and keeps every existing row; the export contains notes.

### N02 Answers from Claude

- A question is answered while a lesson is being written: the two never wait for each
  other, checked with real calls. One open question per note.
- The daily limit is separate from lessons and holds when notes are deleted. A question
  over it is stored, not refused. Repeating a request is recognized before any limit.
- Attempts, usage-limit waiting, login failures, and restarts behave as they do for
  lessons, with wording about the question. An answer to a question deleted meanwhile
  is dropped without an error.
- An answer stays with its question whatever is written around it, also after a retry;
  deleting a question deletes its answer.
- The CLI call has the lesson call's restrictions plus the configured model and effort,
  no `@` in a prompt can become a file mention, and logs contain no note text.
- Unit tests use a fake runner; real answers through the CLI are read before merge. The
  smoke check asks a question with the fake answerer.

### N03 Notes in the reader

- Selecting text with a mouse or by touch offers Highlight, Note, Ask, and Explain;
  a passage may cross paragraphs, formulas, lists, tables, and code.
- Marks reappear on the same words after a reload. With changed lesson text, tests show
  a note following moved words, choosing the right one of several repeats, and staying
  by its paragraph with the original passage when the words are gone.
- A note can be read, continued, edited, and deleted beside the text; an answer appears
  without a reload, and shows as a dot on the passage when the note is closed.
- Typed text survives a failed save, leaving the page, and a reload. Deleting written
  notes asks first.
- Answers are inert: no HTML, links, or images. Marks change nothing about reading
  time or progress.
- Works at 360 px wide and beside the text on a wide screen, in both themes, with a
  keyboard. The demo has notes, and `frontend/scripts/screenshots.sh` shows them.

### N04 Finding notes again

- The Notes page lists, filters, and searches; a row opens the lesson at the passage.
- The Notes tab shows a dot while a note is unread and clears it once read; polling
  runs only while a question is waiting.
- Today shows one note from an earlier day, the same one all day.

### B01 Daily copy and restore

- A copy is made while the app runs, checked (integrity, schema version, row counts), and
  named only when it is good. When Docker or the app is not running, the tool says so,
  exits 1, and leaves no file; an interrupted run leaves none either.
- Copies older than 30 days are removed, but never the newest good one, nor one that
  holds more lessons or events than it.
- A restore checks and upgrades the copy before anything stops, keeps the earlier database
  as a file, and compares row counts at the end. Its dry run changes nothing. Interrupted
  at any moment, it leaves the app running with the old database or the new one, whole.
- A real copy restored into an empty volume, under another project name and port, has the
  same lessons, notes, messages, answers, and events.
- The macOS schedule makes a copy every day, also when the Mac slept at that hour. It is
  installed only after the owner has chosen where the copies go.

## Test strategy

| Layer | What it covers |
| --- | --- |
| Domain unit tests | Subject weighting with a seeded random generator, streaks and statistics with fixed dates and time zones, lesson content validation |
| Application unit tests | Job and question limits, worker processing with a fake generator and answerer and a fixed clock, retries and recovery, publication, event recording |
| Adapter unit tests | SQLite repositories against a temporary file; token verification with test keys; CLI result classification from recorded JSON samples; Wikipedia response parsing |
| API tests | Auth policy, validation and error mapping, a full request → worker step → read flow with fakes |
| Frontend tests | Today states, reader actions, finding passages in changed text, notes, Library and Notes filters, settings form, with a fake API |
| Host tool tests | Backup and restore against a stand-in for Docker that runs the real in-container commands on temporary files; the macOS schedule's program in a temporary home folder |
| Smoke check | Real Compose stack with the fake generator: routing, private ports, persistence across recreation, a lesson prepared and a question answered end to end, a deleted note restored from a copy |

No unit test touches the network, Docker, Firebase, or Claude. CI runs `scripts/check`
and `scripts/smoke.py`; neither needs credentials.

## Decisions left for setup

| Decision | Default | Needed by |
| --- | --- | --- |
| Firebase project and owner account | Dedicated project, email/password only, sign-up disabled | Phone use (L06); local mode works without it |
| VM provider and size | Any small Linux VM with 1–2 GB RAM | L06 |
| Private network | Tailscale with HTTPS | L06 |
| Folder for the daily copies | One that is synced, such as iCloud Drive: it also covers losing the Mac | Installing the schedule (B01) |
| Where the VM's copies go | A private bucket or a second machine reachable over Tailscale | L06, before regular use |
| Claude model | `opus` for lessons; `claude-opus-5-5` with high effort for answers | Can change any time in `.env` |
