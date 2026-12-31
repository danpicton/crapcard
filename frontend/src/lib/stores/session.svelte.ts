import {
	api,
	ApiError,
	isNetworkFailure,
	RATING_KEYS,
	Rating,
	type StudyCard,
	type StudyQueue,
	type AnswerResult,
	type QueueCounts,
} from '$lib/api';
import { sync } from '$lib/stores/sync.svelte';

/**
 * The study loop, kept out of the component so the state machine can be
 * tested on its own.
 *
 * The whole due queue is fetched up front and studied locally, so grading
 * continues with no network: an answer posts to the server when it can and
 * parks in the outbox when it cannot, and either way the session moves to
 * the next card. The queue is persisted, so a PWA opened offline resumes the
 * cards it fetched last time.
 *
 * The rules enforced here are the ones that would corrupt a schedule if the
 * UI got them wrong: an answer is only accepted once the card has been
 * revealed, only one answer is in flight at a time, and every answer names
 * the state of the card it was given to.
 */

/** A card in the local queue, with client-side scheduling metadata. */
export interface QueuedCard extends StudyCard {
	/**
	 * When a learning step brings this card back, in epoch ms. Absent on
	 * cards that are due already.
	 */
	predicted_due_ms?: number;
	/**
	 * True once the card has been graded offline: its previews were computed
	 * from the state it no longer has, so the labels are hidden.
	 */
	stale_previews?: boolean;
}

/** An answer given this sitting, kept so it can be taken back. */
interface AnsweredCard {
	card: QueuedCard;
	/** The outbox entry when the answer never reached the server. */
	outboxId: string | null;
}

/**
 * Fallback for a missing offline preview: assume the card is due tomorrow.
 * Known previews returning today are kept in the local learning loop.
 */
const FALLBACK_INTERVAL_S = 24 * 60 * 60;

/**
 * The scheduler's steps for a card already in the learning loop: Again and
 * Hard keep it there, anything better graduates it. Used offline, when the
 * card's own previews describe the state it was in before.
 */
const LEARNING_STEP_S: Record<number, number> = { [Rating.Again]: 5 * 60, [Rating.Hard]: 10 * 60 };

interface SessionDeps {
	fetchQueue: (deckId: number | null) => Promise<StudyQueue | null>;
	studyMore?: (deckId: number, count: number) => Promise<StudyQueue>;
	answerCard: (cardId: number, rating: number, reps: number) => Promise<AnswerResult>;
	undoAnswer: (cardId: number) => Promise<StudyCard | null>;
	suspendCard: (cardId: number, suspended: boolean, reason: string) => Promise<unknown>;
	flagCard: (cardId: number, flagged: boolean, reason: string) => Promise<unknown>;
	buryCard: (cardId: number, days: number) => Promise<unknown>;
	/** Park an answer that could not reach the server; returns its id. */
	queueAnswer: (cardId: number, rating: number, reps: number) => string;
	/** Park a card action that could not reach the server. */
	queueSuspend: (cardId: number, suspended: boolean, reason: string) => void;
	queueFlag: (cardId: number, flagged: boolean, reason: string) => void;
	queueBury: (cardId: number, days: number) => void;
	/** Take a parked answer back; false if it already synced, or is syncing. */
	removeQueuedAnswer: (id: string) => boolean;
	/** Drain everything parked, in order. */
	flushOutbox: () => Promise<void>;
	/** Report whether a queue fetch found the server. */
	connection: (online: boolean) => void;
}

/**
 * Make a call now, unless something is parked ahead of it: the server has to
 * see events in the order they happened. Known to be offline, it fails at
 * once rather than leaving the user watching a request time out.
 */
async function inOrder<T>(call: () => Promise<T>): Promise<T> {
	if (sync.online && sync.pending > 0) await sync.flush();
	if (!sync.online || sync.pending > 0) throw new ApiError(0, 'offline');
	return call();
}

const defaultDeps: SessionDeps = {
	fetchQueue: (deckId) => api.studyQueue(deckId),
	studyMore: (deckId, count) => api.studyMore(deckId, count),
	answerCard: (cardId, rating, reps) => inOrder(() => api.answerCard(cardId, rating, reps)),
	undoAnswer: (cardId) => inOrder(() => api.undoAnswer(cardId)),
	suspendCard: (cardId, suspended, reason) =>
		inOrder(() => api.suspendCard(cardId, suspended, reason)),
	flagCard: (cardId, flagged, reason) => inOrder(() => api.flagCard(cardId, flagged, reason)),
	buryCard: (cardId, days) => inOrder(() => api.buryCard(cardId, days)),
	queueAnswer: (cardId, rating, reps) => {
		sync.markOffline();
		return sync.queueAnswer(cardId, rating, reps);
	},
	queueSuspend: (cardId, suspended, reason) => {
		sync.markOffline();
		sync.queueSuspend(cardId, suspended, reason);
	},
	queueFlag: (cardId, flagged, reason) => {
		sync.markOffline();
		sync.queueFlag(cardId, flagged, reason);
	},
	queueBury: (cardId, days) => {
		sync.markOffline();
		sync.queueBury(cardId, days);
	},
	removeQueuedAnswer: (id) => sync.removeAnswer(id),
	flushOutbox: () => sync.flush(),
	connection: (online) => (online ? sync.markOnline() : sync.markOffline()),
};

/**
 * Why a card has to leave the session, when the server's refusal is about the
 * card itself: it is gone, or another tab or device got to it. Retrying can
 * never succeed. Null for any other failure.
 */
function skipReason(err: unknown): string | null {
	if (!(err instanceof ApiError)) return null;
	if (err.status === 404) return 'Skipped a deleted card.';
	if (err.status === 409) return 'Skipped a card changed elsewhere.';
	return null;
}

function ratingKey(rating: number): (typeof RATING_KEYS)[number] {
	return RATING_KEYS[rating - 1] ?? 'good';
}

const STORAGE_PREFIX = 'crapcard-study-queue:';

function storageKey(deckId: number | null): string {
	return `${STORAGE_PREFIX}${deckId ?? 'anywhere'}`;
}

/** Forget every cached queue, so the next user of this device never sees them. */
export function clearCachedQueues() {
	for (const key of Object.keys(localStorage)) {
		if (key.startsWith(STORAGE_PREFIX)) localStorage.removeItem(key);
	}
}

/** Which of the queue's counts a card in this state belongs to. */
function bucketOf(state: string): 'new' | 'learning' | 'due' {
	if (state === 'new') return 'new';
	return state === 'review' ? 'due' : 'learning';
}

/**
 * Creates a study session. Pass a deck id to study one deck, or null to
 * study whatever is due next anywhere — the landing screen's mode.
 */
export function createSession(deckId: number | null, deps: SessionDeps = defaultDeps) {
	let queue = $state<QueuedCard[]>([]);
	let deckName = $state<string | null>(null);
	// The deck the queue was last fetched for. The card in hand can belong to
	// another: a landing session moves between decks, and undo can go back.
	let fetchedDeckId = $state<number | null>(deckId);
	let countsByDeck = $state<Record<number, QueueCounts>>({});
	let revealed = $state(false);
	let started = $state(false);
	let loading = $state(false);
	let submitting = $state(false);
	let reviewed = $state(0);
	let error = $state<string | null>(null);
	// True when offline with nothing usable: no fetched queue, no leftovers.
	let stalled = $state(false);
	// True when the server refused to hand over a queue at all.
	let failed = $state(false);
	// True when the queue ran out with no server to ask for the rest.
	let unverified = $state(false);
	// True when Study more found no new cards to add.
	let exhausted = $state(false);
	let history = $state<AnsweredCard[]>([]);

	const cardDeckId = $derived(queue[0]?.deck_id ?? fetchedDeckId);
	const counts = $derived(cardDeckId === null ? null : (countsByDeck[cardDeckId] ?? null));

	function setCounts(id: number, value: QueueCounts | null) {
		if (value) countsByDeck = { ...countsByDeck, [id]: value };
	}

	/** Move a card between counts the way the server will: out of its bucket,
	 * and into learning if it is coming back. */
	function recount(card: QueuedCard, returning: boolean) {
		const now = countsByDeck[card.deck_id];
		if (!now) return;
		const next = { ...now };
		const from = bucketOf(card.state);
		if (next[from] > 0) next[from] -= 1;
		if (returning) next.learning += 1;
		next.total = next.new + next.learning + next.due;
		setCounts(card.deck_id, next);
	}

	function persist() {
		try {
			localStorage.setItem(
				storageKey(deckId),
				JSON.stringify({ deck_id: fetchedDeckId, deck_name: deckName, counts, cards: queue }),
			);
		} catch {
			// Storage full: offline resume degrades, the live session works.
		}
	}

	function restore(): boolean {
		try {
			const raw = localStorage.getItem(storageKey(deckId));
			if (!raw) return false;
			const saved = JSON.parse(raw) as {
				deck_id: number | null;
				deck_name: string | null;
				counts: QueueCounts | null;
				cards: QueuedCard[];
			};
			if (!Array.isArray(saved.cards) || saved.cards.length === 0) return false;
			queue = saved.cards;
			deckName = saved.deck_name;
			fetchedDeckId = saved.deck_id;
			if (saved.cards[0].deck_id) setCounts(saved.cards[0].deck_id, saved.counts);
			return true;
		} catch {
			return false;
		}
	}

	/** Take on a freshly fetched queue; null means nothing due anywhere. */
	function adopt(fetched: StudyQueue | null) {
		exhausted = false;
		if (fetched === null) {
			queue = [];
			return;
		}
		const now = Date.now();
		queue = fetched.cards.map((card) => {
			const due = Date.parse(card.due);
			return bucketOf(card.state) === 'learning' && due > now
				? { ...card, predicted_due_ms: due }
				: card;
		});
		deckName = fetched.deck_name;
		fetchedDeckId = fetched.deck_id;
		setCounts(fetched.deck_id, fetched.counts);
	}

	/** Put a card graded moments ago back where its predicted due slots it:
	 * after everything already due, in predicted order among its kind. */
	function requeue(card: QueuedCard, predictedDueMs: number) {
		const entry: QueuedCard = { ...card, predicted_due_ms: predictedDueMs };
		let at = queue.length;
		for (let i = 0; i < queue.length; i++) {
			const other = queue[i].predicted_due_ms;
			if (other !== undefined && other > predictedDueMs) {
				at = i;
				break;
			}
		}
		queue = [...queue.slice(0, at), entry, ...queue.slice(at)];
	}

	/** Take the card out of the session without grading it. */
	function drop(card: QueuedCard) {
		queue = queue.filter((c) => c.card_id !== card.card_id);
		revealed = false;
		recount(card, false);
	}

	async function load() {
		loading = true;
		error = null;
		try {
			// Parked answers first, or the queue would come back with cards
			// that have already been graded.
			await deps.flushOutbox();
			const fetched = await deps.fetchQueue(deckId);
			deps.connection(true);
			stalled = failed = unverified = false;
			adopt(fetched);
			persist();
		} catch (err) {
			if (isNetworkFailure(err)) {
				deps.connection(false);
				failed = false;
				// Offline: yesterday's fetch is today's session. A session
				// that already ran out stays run out.
				if (!restore() && !unverified) stalled = true;
			} else {
				failed = true;
				error = err instanceof Error ? err.message : 'could not load the study queue';
			}
		} finally {
			started = true;
			loading = false;
		}
	}

	/**
	 * The local queue has run out: ask for what is left. For the landing
	 * session that is the next deck; for a single deck, usually nothing.
	 */
	async function refill(offline: boolean) {
		if (queue.length > 0) return;
		if (offline) {
			unverified = true;
			return;
		}
		loading = true;
		try {
			adopt(await deps.fetchQueue(deckId));
			persist();
		} catch (err) {
			if (isNetworkFailure(err)) {
				deps.connection(false);
				unverified = true;
			} else {
				failed = true;
				error = err instanceof Error ? err.message : 'could not load the study queue';
			}
		} finally {
			loading = false;
		}
	}

	/**
	 * Run one change to the card in front of the user: live if possible,
	 * parked in the outbox if there is no network. `apply` updates the local
	 * session, which moves on exactly the same way in both cases.
	 */
	async function change(
		live: (card: QueuedCard) => Promise<unknown>,
		park: (card: QueuedCard) => void,
		apply: (card: QueuedCard) => void,
		failure: string,
	) {
		const card = queue[0];
		if (!card || submitting) return;

		submitting = true;
		try {
			let offline = false;
			let skipped: string | null = null;
			try {
				await live(card);
			} catch (err) {
				skipped = skipReason(err);
				if (isNetworkFailure(err)) {
					park(card);
					offline = true;
				} else if (skipped === null) {
					error = err instanceof Error ? err.message : failure;
					return;
				}
			}
			error = skipped;
			if (skipped === null) apply(card);
			else drop(card);
			persist();
			await refill(offline);
		} finally {
			submitting = false;
		}
	}

	return {
		get card(): QueuedCard | null {
			return queue[0] ?? null;
		},
		get deckName() {
			return queue[0]?.deck_name ?? deckName;
		},
		get deckId() {
			return cardDeckId;
		},
		get remaining() {
			return queue.length;
		},
		get revealed() {
			return revealed;
		},
		get finished() {
			return started && !loading && !stalled && !failed && queue.length === 0;
		},
		get loading() {
			return loading;
		},
		get submitting() {
			return submitting;
		},
		get reviewed() {
			return reviewed;
		},
		get counts() {
			return counts;
		},
		get error() {
			return error;
		},
		get stalled() {
			return stalled;
		},
		get failed() {
			return failed;
		},
		get unverified() {
			return unverified;
		},
		get exhausted() {
			return exhausted;
		},
		/** True when there is an answer from this sitting to take back. */
		get canUndo() {
			return history.length > 0;
		},

		/** Fetch the queue (or restore the persisted one when offline). */
		start: load,

		/** Show the answer side. */
		reveal() {
			if (queue.length > 0) revealed = true;
		},

		/**
		 * Grade the current card and move on.
		 *
		 * Does nothing before the answer has been revealed — grading recall of
		 * something never recalled would feed the scheduler a meaningless
		 * signal — and nothing while a previous answer is still in flight, so
		 * a double tap cannot grade the same card twice.
		 *
		 * Offline the answer parks in the outbox and the session keeps going;
		 * a short predicted interval (from the card's own FSRS previews) puts
		 * the card back in the queue, so the learning loop works anywhere.
		 */
		async answer(rating: number) {
			if (!revealed) return;

			let result: AnswerResult | null = null;
			let outboxId: string | null = null;
			await change(
				async (card) => {
					result = await deps.answerCard(card.card_id, rating, card.reps);
				},
				(card) => {
					outboxId = deps.queueAnswer(card.card_id, rating, card.reps);
				},
				(card) => {
					const live = result as AnswerResult | null;
					let seconds: number;
					if (live) seconds = live.interval_seconds;
					else if (card.stale_previews) seconds = LEARNING_STEP_S[rating] ?? FALLBACK_INTERVAL_S;
					else seconds = card.previews[ratingKey(rating)]?.interval_seconds ?? FALLBACK_INTERVAL_S;

					const midnight = new Date();
					midnight.setHours(24, 0, 0, 0);
					const back = Date.now() + seconds * 1000;
					const returning = back < midnight.getTime();

					history = [...history, { card, outboxId }];
					reviewed += 1;
					queue = queue.slice(1);
					revealed = false;
					if (live) setCounts(card.deck_id, live.counts);
					else recount(card, returning);
					if (returning) {
						requeue(
							{
								...card,
								state: live?.state ?? 'learning',
								reps: live?.reps ?? card.reps + 1,
								previews: live?.previews ?? card.previews,
								stale_previews: !live?.previews,
							},
							back,
						);
					}
				},
				'could not save your answer',
			);
		},

		/**
		 * Flag or unflag the current card, optionally suspending it in the
		 * same breath. A flag alone keeps the card in the session — it is an
		 * annotation, not a removal — so only the icon changes; suspending
		 * takes it out of the queue on the spot.
		 *
		 * Offline the actions park in the outbox like answers do.
		 */
		setFlag: (flagged: boolean, reason: string, alsoSuspend = false) =>
			change(
				async (card) => {
					await deps.flagCard(card.card_id, flagged, reason);
					if (alsoSuspend) await deps.suspendCard(card.card_id, true, '');
				},
				(card) => {
					deps.queueFlag(card.card_id, flagged, reason);
					if (alsoSuspend) deps.queueSuspend(card.card_id, true, '');
				},
				(card) => {
					if (alsoSuspend) drop(card);
					else queue = queue.map((c) => (c.card_id === card.card_id ? { ...c, flagged } : c));
				},
				'could not flag the card',
			),

		/**
		 * Suspend the current card and move on without grading it. The reason
		 * belongs to the suspension itself, read back in the attention view;
		 * alsoFlag additionally flags the card, at the user's discretion.
		 */
		suspend: (reason = '', alsoFlag = false) =>
			change(
				async (card) => {
					await deps.suspendCard(card.card_id, true, reason);
					if (alsoFlag) await deps.flagCard(card.card_id, true, '');
				},
				(card) => {
					deps.queueSuspend(card.card_id, true, reason);
					if (alsoFlag) deps.queueFlag(card.card_id, true, '');
				},
				drop,
				'could not suspend the card',
			),

		/**
		 * Bury the current card — hide it until tomorrow (1) or for a longer
		 * stretch — and move on without grading it.
		 */
		async bury(days: number) {
			if (days < 1) return;
			await change(
				(card) => deps.buryCard(card.card_id, days),
				(card) => deps.queueBury(card.card_id, days),
				drop,
				'could not bury the card',
			);
		},

		/**
		 * Take back the most recent answer: the card returns, already
		 * revealed, so the right grade can be given instead. An answer still
		 * parked in the outbox is simply withdrawn; one the server has seen
		 * is reverted there.
		 */
		async undo() {
			const last = history[history.length - 1];
			if (!last || submitting) return;

			submitting = true;
			try {
				let restored: QueuedCard;
				if (last.outboxId !== null && deps.removeQueuedAnswer(last.outboxId)) {
					restored = last.card;
				} else {
					// It synced while we hesitated, or is syncing right now:
					// let that finish, then undo it server-side.
					if (last.outboxId !== null) await deps.flushOutbox();
					const fromServer = await deps.undoAnswer(last.card.card_id);
					if (fromServer === null) {
						history = history.slice(0, -1);
						return;
					}
					restored = fromServer;
					setCounts(fromServer.deck_id, fromServer.counts);
				}

				history = history.slice(0, -1);
				// Drop any short-interval copy waiting further down the queue.
				queue = [restored, ...queue.filter((c) => c.card_id !== restored.card_id)];
				revealed = true;
				stalled = unverified = false;
				reviewed = Math.max(0, reviewed - 1);
				error = null;
				persist();
			} catch (err) {
				if (isNetworkFailure(err)) {
					error = 'Cannot undo a synced answer while offline.';
				} else {
					error = err instanceof Error ? err.message : 'could not undo the answer';
				}
			} finally {
				submitting = false;
			}
		},

		/** Add explicitly requested new cards after replaying parked answers. */
		async studyMore(count: number) {
			if (submitting || cardDeckId === null || !deps.studyMore) return;
			submitting = true;
			try {
				await deps.flushOutbox();
				adopt(await deps.studyMore(cardDeckId, count));
				exhausted = queue.length === 0;
				revealed = false;
				error = null;
				persist();
			} catch (err) {
				error = err instanceof Error ? err.message : 'Could not load more cards';
			} finally {
				submitting = false;
			}
		},

		/** Pick the session back up once there may be a server again. */
		async resume() {
			if (submitting || loading) return;
			await load();
		},
	};
}

export type Session = ReturnType<typeof createSession>;
