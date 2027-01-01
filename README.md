# CrapCard

A spaced-repetition flashcard app, in the shape of [crapnote](https://github.com/danpicton/crapnote).

| Layer | Technology |
|---|---|
| Frontend | Svelte 5 (SvelteKit), Milkdown, Vitest |
| Backend | Go 1.26, `net/http` stdlib router |
| CLI | Python 3 standard library; uses the HTTP API |
| Scheduling | [FSRS](https://github.com/open-spaced-repetition/go-fsrs) via `go-fsrs/v3` |
| Database | SQLite (images stored as blobs alongside everything else) |
| Deployment | Single Docker container; Go binary with the Svelte build embedded via `go:embed` |

Themes, layout conventions and project structure deliberately mirror crapnote —
same seven themes, same CSS custom properties, same `data-theme` mechanism — so
the two apps look and feel like siblings. Themes live in `frontend/src/app.html`;
the buttons, links, inputs and pills every screen shares are in
`frontend/src/app.css`, so screens only set layout.

---

## What it does today

- **Two-sided text/image cards.** Front and back are markdown, edited in
  Milkdown.
- **Bidirectional notes.** One note optionally produces a second card testing
  the other way, scheduled independently of the first.
- **Cloze deletion, invisibly.** Select text and press Alt+C (or the Cloze
  button) to blank it out with Anki's `{{c1::answer}}` / `{{c1::answer::hint}}`
  syntax — one card per deletion number, each scheduled independently. There is
  no note type to pick: a basic note that gains a deletion becomes a cloze
  note, and becomes basic again when the last one goes — the server re-detects
  the type from content on every save. The back is disabled while a note is a
  cloze (the deletions are the answers) and comes back when the last one goes.
- **Image cloze.** Select an image and press Alt+C to drag masks over the
  areas to test — one card per mask. Per note, choose whether a card covers
  only its own mask or every mask (for diagrams where neighbouring labels give
  the answer away).
- **Paste images straight in.** A screenshot on the clipboard uploads and embeds
  itself in the card. Drag the corner to resize it (double-click the handle to
  restore its natural size), and describe it in the alt-text box that appears
  on hover.
- **Preview.** See every card a note produces, exactly as review will ask them,
  images rendered and all. A bidirectional note previews one card at a time,
  the other a click away. In the note *list*, images flatten to
  `image: <alt text>` — or `image: no alt text` — so a missing description
  is easy to spot.
- **Autosave.** The card editor saves itself as you type — a new card is
  created the moment both sides have content, and every pause persists the
  latest wording, as does moving to another card or page. Done keeps the
  editor open while only one side is written; Discard throws it away.
- **Decks.** A note belongs to one deck; study sessions are per-deck, with a
  paginated card list. Set **New cards / day** when creating or editing a deck
  (blank means unlimited, zero means reviews only). The cap counts distinct
  cards first studied on your local day; scheduled reviews and learning retries
  stay available. After finishing, **Study more** adds a chosen number of new
  cards to today’s allowance without changing the deck’s daily setting.
  Fetch a capped queue before going offline; expanding it needs a connection.
- **Offline studying, without losing anything.** A study session fetches its
  whole due queue in one go and grades from a local copy, persisted across
  restarts — so reviewing keeps working with no network, including the
  learning loop ("Again" brings the card back minutes later, placed by its
  own FSRS preview) and undo. Learning cards stay in the queue across a
  reload. A service worker keeps the app shell openable
  offline and caches card images as they are seen. Everything that must
  reach the server — answers, autosaved edits, new cards — goes into a
  persistent outbox, replayed in order on reconnect; the top bar shows
  offline/syncing state.
- **FSRS scheduling.** Each answer feeds the algorithm; the four answer buttons
  are labelled with the interval each would produce. Review cards are due at
  day granularity in *your* timezone — a card due at 14:00 shows up in the
  09:00 session — while learning steps keep their exact intra-day timing.
  Due learning and review cards are always served before new cards, so a
  freshly authored batch cannot starve the reviews scheduled for today.
- **Suspend, bury, flag.** From the study screen or the deck's card list, a
  card can be suspended (out of the queue indefinitely, history intact),
  buried (hidden until tomorrow, or for a chosen number of days — it comes
  back on its own), or flagged. Flagging and suspending each carry their own
  optional free-text reason, and each offers the other in the same breath.
  Each deck has an attention view of its flagged and suspended cards — the
  only place the reasons appear — where flags, suspensions and burials can
  be lifted. All three actions work offline, parked in the outbox like
  answers.
- **Undo.** The most recent answer can be taken back — the card returns,
  revealed, ready to be graded properly. Repeat to step further back.
- **One review per showing.** An answer names the review it saw; if the card
  was graded in another tab or on another device since, the late one is
  refused and the session moves on.
- **Keyboard review.** Space reveals, 1–4 grade (space again for Good, with a
  beat of cooldown so a held key cannot grade unread cards), U undoes. On a
  focused button, Space and Enter press that button.
- **Signing in lands on a card.** The next thing due, from the deck you were
  last working through, then deck to deck until nothing is due.
- **Multi-user.** Sessions, per-user scoping on every query.
- **Command-line authoring.** The Python CLI can list and create decks, list
  note types, and add, list or preview cards through the same HTTP API.

---

## Project structure

```
/
├── backend/
│   ├── cmd/server/          # main entrypoint and HTTP mux
│   │   └── ui/build/        # go:embed target, populated from frontend build
│   ├── internal/
│   │   ├── auth/            # users, sessions, login, middleware
│   │   ├── cards/           # the scheduled items + FSRS state + review log
│   │   ├── db/              # Open(), embedded migration runner
│   │   │   └── migrations/  # versioned *.up.sql / *.down.sql
│   │   ├── decks/
│   │   ├── httpx/           # shared HTTP helpers
│   │   ├── images/          # clipboard image upload/serving
│   │   ├── notes/           # authored content + note types + card generation
│   │   ├── srs/             # the scheduler, wrapping go-fsrs
│   │   └── study/           # the review loop
│   └── Makefile
├── frontend/                # SvelteKit app
├── scripts/
│   ├── crapcard.py          # Python CLI
│   ├── test_crapcard.py     # CLI tests
│   └── smoke.sh            # end-to-end check against a built binary
└── Dockerfile               # multi-stage: node → go (CGO) → distroless/cc
```

---

## How the card model works

This is the part worth understanding, because it made cloze an additive change
rather than a rewrite.

A **note** is what you author. A **card** is what gets scheduled. One note
produces one or more cards, decided by its **note type**:

```
note (type: basic, fields: front/back, config: {reversed: true})
  ├── card (template: "forward")   ← independent FSRS state
  └── card (template: "reverse")   ← independent FSRS state
```

A note type answers exactly two questions — which cards does this note produce
(`Generate`), and what goes on each side of one of them (`Render`) — so the
review queue, the scheduler and the API never learn what a note type *is*. They
deal in cards and an opaque template string.

Text and image cloze use generators in `internal/notes/notetype.go`. Text
cloze produces `cloze:1`, `cloze:2`, … templates from deletions in the front
field. The `study`, `srs` and `cards` packages handle those cards through the
same interfaces as basic cards.

Image sizing rides in the image URL as `?w=<pixels>` rather than in markdown
syntax or an HTML tag. That keeps a card plain CommonMark — any other renderer
still shows the image, alt text stays real alt text, and no user-authored HTML
is ever rendered from our own origin. The server ignores the parameter.

These schema decisions keep note types extensible:

- **Fields are rows, not columns** (`note_fields`: `note_id, ord, name, value`).
  Basic and text cloze notes use `front`/`back`; image cloze uses image
  references in the front field and mask regions in the note config. No
  migration per type.
- **Per-note options are JSON** (`notes.config`). `reversed` lives there today;
  cloze options join it without a schema change.
- **Editing a note never resets scheduling.** On save, cards whose template
  survives are left completely alone; only templates that disappear take their
  history with them. Rewording a card keeps everything you have learned.

### On the scheduler

`internal/srs` wraps go-fsrs behind an interface. That boundary is deliberate:
go-fsrs implements FSRS *scheduling* but not *parameter optimisation* — training
weights from your own review history exists only in the Rust (`fsrs-rs`, which
Anki ships) and Python ports. The full review log is recorded, and `Params` are
stored as JSON, so an optimiser can later run out of process and hand back
weights without the review pipeline noticing.

---

## Prerequisites

- Go 1.26.12+ (`go version`)
- gcc / build-essential (required for `mattn/go-sqlite3` CGO)
- Node 22.17+ / npm

## Running it

```bash
# Backend (serves a placeholder page until the frontend is embedded)
cd backend
make run          # or: CGO_ENABLED=1 go run ./cmd/server

# Frontend dev server, proxying /api to the backend above
cd frontend
npm install
npm run dev
```

Then open the dev server and complete first-run setup — the first account you
create is the administrator.

### Production build

```bash
cd backend
make build-prod   # builds the frontend, embeds it, compiles ./server
./server
```

Or with Docker:

```bash
docker build -t crapcard .
docker run -p 8080:8080 -v crapcard-data:/data crapcard
```

### Command line

Use the [CLI](docs/cli.md) to list decks and note types, create decks, add cards,
and list or preview cards against a running server. It uses Python 3 and the
existing HTTP API.

```bash
python3 scripts/crapcard.py --help
python3 scripts/crapcard.py decks list
```

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `CRAPCARD_ADDR` | `:8080` | Listen address |
| `CRAPCARD_DB_PATH` | `crapcard.db` | SQLite file (`/data/crapcard.db` in Docker) |
| `CRAPCARD_PAGE_SIZE` | `50` | Default cards per page in a deck listing. Users can override it in Settings, and per deck from the list header. |
| `TRUST_PROXY` | unset | Honour `X-Forwarded-*`. Only enable behind a proxy you control that strips inbound copies — any client can otherwise forge them. |

## Tests

```bash
make test                            # backend, frontend, CLI, and smoke
cd backend  && make test && make lint
cd frontend && npm test && npm run check
python3 -m unittest discover -s scripts -p 'test_crapcard.py'
./scripts/smoke.sh /path/to/server     # whole stack, real binary
```

The whole thing was built test-first, red then green, one vertical slice at a
time. Follow [the testing workflow](docs/testing.md) for future changes.
See [the glossary](GLOSSARY.md) for domain terms and [the ADRs](docs/adr/)
for architectural decisions.

## Releases and updates

Push a `v1.2.3` tag to publish `ghcr.io/danpicton/crapcard:1.2.3` (also
`v1.2.3` and `latest`) and create the GitHub release. A published version is
never overwritten; release a new one instead.

Dependabot checks weekly for Go, npm, base image and GitHub Actions updates.
Trivy scans the image on every pull request, and the published `latest` weekly
or on demand (**Actions → Image scan**). It fails on HIGH or CRITICAL
vulnerabilities that have a fix. Its version is pinned in
[`.github/trivy/Dockerfile`](.github/trivy/Dockerfile).

---

## API

All routes need a session cookie except `/healthz` and the setup/login handshake.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/healthz` | Liveness |
| `GET` | `/api/auth/setup-status` | Does this instance need its first admin? |
| `POST` | `/api/auth/setup` | Create the first admin (409 once one exists) |
| `POST` | `/api/auth/login` / `logout` | Session cookie |
| `GET` | `/api/auth/me` | Current user |
| `GET`/`POST` | `/api/decks` | List / create decks |
| `GET`/`PUT`/`DELETE` | `/api/decks/{id}` | One deck |
| `GET` | `/api/note-types` | What note types exist, and their fields |
| `GET`/`POST` | `/api/notes` | List (`?deck_id=`, `?limit=`, `?offset=`) / create |
| `GET`/`PUT`/`DELETE` | `/api/notes/{id}` | One note, with its cards |
| `GET` | `/api/config` | Deployment settings the client needs (page size) |
| `GET` | `/api/notes/{id}/preview` | Every card the note produces, rendered |
| `GET` | `/api/study/next` | Next due card from any deck, or `204` if none |
| `GET` | `/api/study/queue` | Every due card in the deck you'd land on, rendered, or `204` |
| `GET` | `/api/decks/{id}/study/next` | Next due card in one deck, or `204` |
| `GET` | `/api/decks/{id}/study/queue` | Every due card in one deck, then those still in learning, rendered (empty list when none) |
| `GET` | `/api/decks/{id}/study/counts` | Queue counts, with new cards capped by today’s remaining allowance |
| `POST` | `/api/decks/{id}/study/more` | Add `{"count": 1..1000}` new cards to today’s allowance and return the queue |
| `POST` | `/api/cards/{id}/answer` | `{"rating": 1..4}`, optionally `"reps"` from the queued card: `409` if it has been reviewed since |
| `POST` | `/api/study/undo` | Revert the latest answer, or with `{"card_id"}` only if it was that card’s; returns the card, or `204` if nothing to undo |

Deck create/update accepts `daily_new_limit` (`-1` unlimited, `0` reviews only,
or a positive integer up to 100000). Omitting it on update preserves the setting.

The study endpoints accept `?tz_offset=<minutes east of UTC>` (what
JavaScript's `-getTimezoneOffset()` reports) so review cards can be gated on
the end of the client's calendar day. Without it, days roll over at UTC
midnight.
| `POST` | `/api/images` | Raw image bytes (what a paste produces) |
| `GET` | `/api/images/{id}` | Fetch an image |
