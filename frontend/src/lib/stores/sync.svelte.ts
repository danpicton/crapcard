import { api, ApiError, isNetworkFailure, type NoteInput, type Note, type AnswerResult } from '$lib/api';

/**
 * Offline awareness and the outbox.
 *
 * Anything the user does that must reach the server — an answer, an autosaved
 * edit, a new card — goes through here when the network is away. Entries are
 * persisted (a closed tab must not lose work) and replayed in order the
 * moment the connection returns, so the server sees the same sequence of
 * events it would have seen online.
 */

const OUTBOX_KEY = 'crapcard-outbox';

/** How often to probe for the server while offline. */
const RECONNECT_PROBE_MS = 10_000;

export type OutboxEntry =
	| { id: string; kind: 'answer'; cardId: number; rating: number; reps?: number }
	| { id: string; kind: 'note-update'; noteId: number; input: NoteInput }
	| { id: string; kind: 'note-create'; ref: string; input: NoteInput }
	| { id: string; kind: 'card-suspend'; cardId: number; suspended: boolean; reason: string }
	| { id: string; kind: 'card-flag'; cardId: number; flagged: boolean; reason: string }
	| { id: string; kind: 'card-bury'; cardId: number; days: number };

interface SyncDeps {
	answerCard: (cardId: number, rating: number, reps?: number) => Promise<AnswerResult>;
	updateNote: (id: number, input: NoteInput) => Promise<Note>;
	createNote: (input: NoteInput) => Promise<Note>;
	suspendCard: (cardId: number, suspended: boolean, reason: string) => Promise<unknown>;
	flagCard: (cardId: number, flagged: boolean, reason: string) => Promise<unknown>;
	buryCard: (cardId: number, days: number) => Promise<unknown>;
	/** A cheap reachability check — anything that resolves means online. */
	ping: () => Promise<void>;
}

const defaultDeps: SyncDeps = {
	answerCard: (cardId, rating, reps) => api.answerCard(cardId, rating, reps),
	updateNote: (id, input) => api.updateNote(id, input),
	createNote: (input) => api.createNote(input),
	suspendCard: (cardId, suspended, reason) => api.suspendCard(cardId, suspended, reason),
	flagCard: (cardId, flagged, reason) => api.flagCard(cardId, flagged, reason),
	buryCard: (cardId, days) => api.buryCard(cardId, days),
	ping: async () => {
		const res = await fetch('/healthz', { cache: 'no-store' });
		if (!res.ok) throw new Error('unreachable');
	},
};

function newId(): string {
	return crypto.randomUUID();
}

export function createSyncStore(deps: SyncDeps = defaultDeps) {
	let online = $state(true);
	let flushing = $state(false);
	let outbox = $state<OutboxEntry[]>([]);
	// Real note ids for creates that were queued offline, keyed by their ref,
	// so a composer still holding the ref can adopt the created note.
	let created = $state<Record<string, number>>({});
	let probeTimer: ReturnType<typeof setInterval> | null = null;
	let listenersBound = false;
	// The entry a request is carrying right now. It can no longer be edited or
	// withdrawn: the server may already have acted on it.
	let sending: string | null = null;
	let replay: Promise<void> | null = null;
	// Set when the session has expired: nothing can sync until init() runs
	// again after signing in, and trying would only bounce off the login page.
	let paused = false;

	function persist() {
		try {
			localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox));
		} catch {
			// Storage full or unavailable: the queue still works in memory.
		}
	}

	function restore() {
		try {
			const raw = localStorage.getItem(OUTBOX_KEY);
			if (!raw) return;
			const parsed = JSON.parse(raw);
			if (Array.isArray(parsed)) outbox = parsed as OutboxEntry[];
		} catch {
			// A corrupt outbox must not brick the app.
			localStorage.removeItem(OUTBOX_KEY);
		}
	}

	function stopProbe() {
		if (probeTimer !== null) {
			clearInterval(probeTimer);
			probeTimer = null;
		}
	}

	/** Periodically look for the server until it answers, then flush. */
	function startProbe() {
		if (probeTimer !== null) return;
		probeTimer = setInterval(() => {
			void deps
				.ping()
				.then(() => markOnline())
				.catch(() => {});
		}, RECONNECT_PROBE_MS);
	}

	function markOffline() {
		if (!online) return;
		online = false;
		startProbe();
	}

	function markOnline() {
		stopProbe();
		if (!online) {
			online = true;
		}
		void flush();
	}

	/** Apply one entry to the server. */
	async function send(entry: OutboxEntry): Promise<void> {
		switch (entry.kind) {
			case 'answer':
				if (entry.reps === undefined) await deps.answerCard(entry.cardId, entry.rating);
				else await deps.answerCard(entry.cardId, entry.rating, entry.reps);
				return;
			case 'note-update':
				await deps.updateNote(entry.noteId, entry.input);
				return;
			case 'note-create': {
				const note = await deps.createNote(entry.input);
				created = { ...created, [entry.ref]: note.id };
				// Typing carried on meanwhile: that is now an edit of this note.
				outbox = outbox.map((e) =>
					e.kind === 'note-create' && e.ref === entry.ref && e.id !== entry.id
						? { id: e.id, kind: 'note-update', noteId: note.id, input: e.input }
						: e,
				);
				return;
			}
			case 'card-suspend':
				await deps.suspendCard(entry.cardId, entry.suspended, entry.reason);
				return;
			case 'card-flag':
				await deps.flagCard(entry.cardId, entry.flagged, entry.reason);
				return;
			case 'card-bury':
				await deps.buryCard(entry.cardId, entry.days);
				return;
		}
	}

	/**
	 * Replay the outbox in order. Stops at the first network failure (still
	 * offline); an entry the server rejects outright — already-answered,
	 * validation — is dropped, because retrying it forever would wedge
	 * everything queued behind it.
	 *
	 * Everyone who asks while a replay is under way waits for that one.
	 */
	function flush(): Promise<void> {
		if (paused || outbox.length === 0) return Promise.resolve();
		replay ??= drain().finally(() => {
			replay = null;
		});
		return replay;
	}

	async function drain(): Promise<void> {
		flushing = true;
		try {
			while (outbox.length > 0) {
				const entry = outbox[0];
				sending = entry.id;
				try {
					await send(entry);
				} catch (err) {
					if (isNetworkFailure(err)) {
						markOffline();
						return;
					}
					if (err instanceof ApiError && err.status >= 500) {
						// The server is there but unwell; try again later.
						startProbe();
						return;
					}
					if (err instanceof ApiError && err.unauthorized) {
						// The work is fine, the session is not: hold on to it.
						paused = true;
						stopProbe();
						return;
					}
					// Rejected on its merits (409 double answer, 404 deleted
					// note): drop it and keep going.
				}
				outbox = outbox.filter((e) => e.id !== entry.id);
				persist();
			}
		} finally {
			sending = null;
			flushing = false;
		}
	}

	return {
		get online() {
			return online;
		},
		get flushing() {
			return flushing;
		},
		get pending() {
			return outbox.length;
		},
		get pendingAnswers() {
			return outbox.filter((e) => e.kind === 'answer').length;
		},
		/** The created note's id for a queued-offline create, once it exists. */
		createdIdFor(ref: string): number | null {
			return created[ref] ?? null;
		},

		/** Restore the outbox and start watching connectivity. */
		init() {
			paused = false;
			// What is in memory is at least as new as what is stored.
			if (outbox.length === 0) restore();
			if (!listenersBound && typeof window !== 'undefined') {
				listenersBound = true;
				window.addEventListener('online', () => markOnline());
				window.addEventListener('offline', () => markOffline());
				if (!navigator.onLine) markOffline();
			}
			if (online && outbox.length > 0) void flush();
		},

		/** Callers report a network-shaped failure here. */
		markOffline,
		/** And a sign of life here (a probe or any successful call). */
		markOnline,
		flush,

		/** Hold the outbox until init() runs again — nobody is signed in. */
		pause() {
			paused = true;
			stopProbe();
		},

		/** Returns the entry's id so the caller can take the answer back
		 * before it ever reaches the server. */
		queueAnswer(cardId: number, rating: number, reps?: number): string {
			const id = newId();
			outbox = [...outbox, { id, kind: 'answer', cardId, rating, reps }];
			persist();
			return id;
		},

		/** Remove a queued answer that was undone before syncing. False when
		 * it already left the queue, or is leaving it right now. */
		removeAnswer(id: string): boolean {
			if (id === sending) return false;
			const before = outbox.length;
			outbox = outbox.filter((e) => !(e.kind === 'answer' && e.id === id));
			if (outbox.length === before) return false;
			persist();
			return true;
		},

		/** Queue a suspend/resume that could not reach the server. */
		queueSuspend(cardId: number, suspended: boolean, reason: string) {
			outbox = [...outbox, { id: newId(), kind: 'card-suspend', cardId, suspended, reason }];
			persist();
		},

		/** Queue a flag/unflag that could not reach the server. */
		queueFlag(cardId: number, flagged: boolean, reason: string) {
			outbox = [...outbox, { id: newId(), kind: 'card-flag', cardId, flagged, reason }];
			persist();
		},

		/** Queue a bury (or unbury, days 0) that could not reach the server. */
		queueBury(cardId: number, days: number) {
			outbox = [...outbox, { id: newId(), kind: 'card-bury', cardId, days }];
			persist();
		},

		/** Queue a note save, replacing any earlier queued save of the same
		 * note — only the newest content matters. */
		queueNoteUpdate(noteId: number, input: NoteInput) {
			const existing = outbox.findIndex(
				(e) => e.kind === 'note-update' && e.noteId === noteId && e.id !== sending,
			);
			const entry: OutboxEntry = { id: newId(), kind: 'note-update', noteId, input };
			if (existing >= 0) {
				const next = [...outbox];
				next[existing] = { ...entry, id: outbox[existing].id };
				outbox = next;
			} else {
				outbox = [...outbox, entry];
			}
			persist();
		},

		/** Queue a note creation (or refresh a queued one's content), keyed by
		 * the caller's ref so more typing keeps updating the same entry. */
		queueNoteCreate(ref: string, input: NoteInput) {
			if (created[ref] !== undefined) {
				this.queueNoteUpdate(created[ref], input);
				return;
			}
			const existing = outbox.findIndex(
				(e) => e.kind === 'note-create' && e.ref === ref && e.id !== sending,
			);
			const entry: OutboxEntry = { id: newId(), kind: 'note-create', ref, input };
			if (existing >= 0) {
				const next = [...outbox];
				next[existing] = { ...entry, id: outbox[existing].id };
				outbox = next;
			} else {
				outbox = [...outbox, entry];
			}
			persist();
		},

		/** Test seam. */
		reset() {
			stopProbe();
			online = true;
			flushing = false;
			paused = false;
			outbox = [];
			created = {};
			localStorage.removeItem(OUTBOX_KEY);
		},
	};
}

export const sync = createSyncStore();
export type SyncStore = ReturnType<typeof createSyncStore>;
