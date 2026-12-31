import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createSyncStore } from './sync.svelte';
import { ApiError } from '$lib/api';

function testDeps() {
	return {
		answerCard: vi.fn().mockResolvedValue({}),
		updateNote: vi.fn().mockResolvedValue({ id: 1 }),
		createNote: vi.fn().mockResolvedValue({ id: 42 }),
		suspendCard: vi.fn().mockResolvedValue({}),
		flagCard: vi.fn().mockResolvedValue({}),
		buryCard: vi.fn().mockResolvedValue({}),
		ping: vi.fn().mockResolvedValue(undefined),
	};
}

const networkDown = new ApiError(0, 'network error');

describe('sync store', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it('replays the outbox in the order things happened', async () => {
		const deps = testDeps();
		const calls: string[] = [];
		deps.answerCard.mockImplementation(async (id: number) => {
			calls.push(`answer:${id}`);
			return {};
		});
		deps.updateNote.mockImplementation(async (id: number) => {
			calls.push(`update:${id}`);
			return { id };
		});

		const s = createSyncStore(deps);
		s.queueAnswer(1, 3);
		s.queueNoteUpdate(7, { deck_id: 1, type: 'basic', reversed: false, fields: {} });
		s.queueAnswer(2, 4);
		await s.flush();

		expect(calls).toEqual(['answer:1', 'update:7', 'answer:2']);
		expect(s.pending).toBe(0);
	});

	it('coalesces repeated saves of the same note into one entry', () => {
		const s = createSyncStore(testDeps());
		s.queueNoteUpdate(7, { deck_id: 1, type: 'basic', reversed: false, fields: { front: 'a', back: 'b' } });
		s.queueNoteUpdate(7, { deck_id: 1, type: 'basic', reversed: false, fields: { front: 'ab', back: 'b' } });

		expect(s.pending).toBe(1);
	});

	it('stops flushing at a network failure and keeps the rest queued', async () => {
		const deps = testDeps();
		deps.answerCard.mockRejectedValue(networkDown);

		const s = createSyncStore(deps);
		s.queueAnswer(1, 3);
		s.queueAnswer(2, 3);
		await s.flush();

		expect(s.pending).toBe(2);
		expect(s.online).toBe(false);
		s.reset();
	});

	it('drops an entry the server rejects outright and keeps going', async () => {
		// A 409 (already answered) retried forever would wedge everything
		// queued behind it.
		const deps = testDeps();
		deps.answerCard
			.mockRejectedValueOnce(new ApiError(409, 'already answered'))
			.mockResolvedValue({});

		const s = createSyncStore(deps);
		s.queueAnswer(1, 3);
		s.queueAnswer(2, 3);
		await s.flush();

		expect(s.pending).toBe(0);
		expect(deps.answerCard).toHaveBeenCalledTimes(2);
	});

	it('records the real id of a note created from the queue', async () => {
		const deps = testDeps();
		const s = createSyncStore(deps);
		s.queueNoteCreate('ref-1', {
			deck_id: 1,
			type: 'basic',
			reversed: false,
			fields: { front: 'a', back: 'b' },
		});
		expect(s.createdIdFor('ref-1')).toBeNull();

		await s.flush();
		expect(s.createdIdFor('ref-1')).toBe(42);
	});

	it('persists the outbox so a closed tab loses nothing', async () => {
		const first = createSyncStore(testDeps());
		first.queueAnswer(1, 3);

		const deps = testDeps();
		const second = createSyncStore(deps);
		second.init(); // restores the outbox and starts flushing it
		await vi.waitFor(() => expect(deps.answerCard).toHaveBeenCalledWith(1, 3));
	});
});

describe('card action outbox entries', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it('replays suspends, flags and buries in order with the rest', async () => {
		const deps = testDeps();
		const calls: string[] = [];
		deps.answerCard.mockImplementation(async (id: number) => {
			calls.push(`answer:${id}`);
			return {};
		});
		deps.flagCard.mockImplementation(async (id: number, flagged: boolean, reason: string) => {
			calls.push(`flag:${id}:${flagged}:${reason}`);
			return {};
		});
		deps.suspendCard.mockImplementation(
			async (id: number, suspended: boolean, reason: string) => {
				calls.push(`suspend:${id}:${suspended}:${reason}`);
				return {};
			},
		);
		deps.buryCard.mockImplementation(async (id: number, days: number) => {
			calls.push(`bury:${id}:${days}`);
			return {};
		});

		const s = createSyncStore(deps);
		s.queueAnswer(1, 3);
		s.queueFlag(2, true, 'odd wording');
		s.queueSuspend(2, true, 'set aside');
		s.queueBury(3, 5);
		await s.flush();

		expect(calls).toEqual([
			'answer:1',
			'flag:2:true:odd wording',
			'suspend:2:true:set aside',
			'bury:3:5',
		]);
		expect(s.pending).toBe(0);
	});

	it('keeps card actions queued across a network failure', async () => {
		const deps = testDeps();
		deps.suspendCard.mockRejectedValue(networkDown);

		const s = createSyncStore(deps);
		s.queueSuspend(9, true, '');
		await s.flush();
		expect(s.pending).toBe(1);

		deps.suspendCard.mockResolvedValue({});
		await s.flush();
		expect(s.pending).toBe(0);
	});
});

describe('an outbox that changes while it is being replayed', () => {
	const input = (front: string) => ({
		deck_id: 1,
		type: 'basic',
		reversed: false,
		fields: { front, back: 'b' },
	});

	/** A server call held open until the test releases it. */
	function held<T>(mock: ReturnType<typeof vi.fn>, value: T) {
		let release = () => {};
		mock.mockImplementationOnce(() => new Promise<T>((r) => (release = () => r(value))));
		return () => release();
	}

	beforeEach(() => localStorage.clear());

	it('will not withdraw an answer that is already on its way', async () => {
		// Withdrawing it locally would leave the server holding an answer the
		// session believes was undone, and drop whatever is queued behind it.
		const deps = testDeps();
		const release = held(deps.answerCard, {});
		const s = createSyncStore(deps);
		const id = s.queueAnswer(1, 3);
		s.queueAnswer(2, 4);
		const flushed = s.flush();

		expect(s.removeAnswer(id)).toBe(false);
		release();
		await flushed;
		expect(deps.answerCard).toHaveBeenCalledTimes(2);
	});

	it('sends an edit made while the previous save of that note was in flight', async () => {
		const deps = testDeps();
		const release = held(deps.updateNote, { id: 7 });
		const s = createSyncStore(deps);
		s.queueNoteUpdate(7, input('old'));
		const flushed = s.flush();
		s.queueNoteUpdate(7, input('new'));
		release();
		await flushed;

		expect(deps.updateNote).toHaveBeenLastCalledWith(7, input('new'));
		expect(s.pending).toBe(0);
	});

	it('turns an edit made while its note was being created into an update', async () => {
		const deps = testDeps();
		const release = held(deps.createNote, { id: 42 });
		const s = createSyncStore(deps);
		s.queueNoteCreate('ref', input('old'));
		const flushed = s.flush();
		s.queueNoteCreate('ref', input('new'));
		release();
		await flushed;

		expect(deps.createNote).toHaveBeenCalledTimes(1);
		expect(deps.updateNote).toHaveBeenCalledWith(42, input('new'));
	});

	it('lets every caller of flush wait for the replay under way', async () => {
		const deps = testDeps();
		const release = held(deps.answerCard, {});
		const s = createSyncStore(deps);
		s.queueAnswer(1, 3);
		void s.flush();
		const second = s.flush().then(() => s.pending);
		release();
		expect(await second).toBe(0);
	});
});

describe('an outbox the server cannot take yet', () => {
	beforeEach(() => localStorage.clear());

	it('keeps everything when the session has expired, until the next sign-in', async () => {
		const deps = testDeps();
		deps.answerCard.mockRejectedValueOnce(new ApiError(401, 'authentication required'));
		const s = createSyncStore(deps);
		s.queueAnswer(1, 3);
		await s.flush();
		expect(s.pending).toBe(1);

		// Nothing retries behind the sign-in page.
		await s.flush();
		expect(deps.answerCard).toHaveBeenCalledTimes(1);

		s.init();
		await vi.waitFor(() => expect(s.pending).toBe(0));
	});

	it('tries again by itself after a server error', async () => {
		vi.useFakeTimers();
		try {
			const deps = testDeps();
			deps.answerCard.mockRejectedValueOnce(new ApiError(500, 'boom'));
			const s = createSyncStore(deps);
			s.queueAnswer(1, 3);
			await s.flush();
			expect(s.pending).toBe(1);

			await vi.advanceTimersByTimeAsync(15_000);
			expect(s.pending).toBe(0);
			s.reset();
		} finally {
			vi.useRealTimers();
		}
	});

	it('treats a gateway with no server behind it as offline', async () => {
		const deps = testDeps();
		deps.answerCard.mockRejectedValue(new ApiError(502, 'bad gateway'));
		const s = createSyncStore(deps);
		s.queueAnswer(1, 3);
		await s.flush();
		expect(s.online).toBe(false);
		expect(s.pending).toBe(1);
		s.reset();
	});

	it('replays an answer with the state of the card it was given to', async () => {
		const deps = testDeps();
		const s = createSyncStore(deps);
		s.queueAnswer(1, 3, 5);
		await s.flush();
		expect(deps.answerCard).toHaveBeenCalledWith(1, 3, 5);
	});
});
