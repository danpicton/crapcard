import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/svelte';
import { api, type StudyCard, type StudyQueue } from '$lib/api';
import { sync } from '$lib/stores/sync.svelte';
import StudySession from './StudySession.svelte';

/**
 * What the keyboard and the dialogs do to a real session. The state machine
 * has its own tests; these cover what a key press ends up meaning.
 */

const preview = { interval_seconds: 86400 * 3, label: '3d', due: '' };

function card(id: number): StudyCard {
	return {
		card_id: id,
		note_id: id,
		deck_id: 1,
		deck_name: 'Italian',
		template: 'forward',
		question: `q${id}`,
		answer: `a${id}`,
		state: 'new',
		reps: 0,
		due: '0001-01-01T00:00:00Z',
		flagged: false,
		counts: { new: 1, learning: 0, due: 0, total: 1 },
		previews: { again: preview, hard: preview, good: preview, easy: preview },
	};
}

function queue(...ids: number[]): StudyQueue {
	return {
		deck_id: 1,
		deck_name: 'Italian',
		counts: { new: ids.length, learning: 0, due: 0, total: ids.length },
		cards: ids.map(card),
	};
}

const press = (key: string, options: KeyboardEventInit = {}, on: Element = document.body) =>
	fireEvent.keyDown(on, { key, ...options });

describe('StudySession', () => {
	const answer = vi.spyOn(api, 'answerCard');
	const fetchQueue = vi.spyOn(api, 'studyQueue');

	beforeEach(() => {
		sync.reset();
		answer.mockReset().mockResolvedValue({
			card_id: 1,
			interval_seconds: 86400 * 3,
			interval_label: '3d',
			due: '',
			state: 'review',
			counts: { new: 0, learning: 0, due: 0, total: 0 },
		});
		fetchQueue.mockReset().mockResolvedValueOnce(queue(1, 2)).mockResolvedValue(queue());
	});
	afterEach(cleanup);

	async function revealed() {
		render(StudySession, { deckId: 1 });
		await screen.findByText('Show answer');
		await press(' ');
		return screen.findByTitle(/^Again/);
	}

	it('grades with the number keys', async () => {
		await revealed();
		await press('2');
		await waitFor(() => expect(answer).toHaveBeenCalledWith(1, 2, 0));
	});

	it('leaves browser shortcuts alone', async () => {
		await revealed();
		await press('1', { ctrlKey: true });
		await press('2', { metaKey: true });
		await press('3', { altKey: true });
		expect(answer).not.toHaveBeenCalled();
	});

	it('lets Enter press the focused button rather than grading Good', async () => {
		const again = await revealed();
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1000);
		again.focus();
		// Not prevented: the browser goes on to click the focused button.
		expect(await press('Enter', {}, again)).toBe(true);
		expect(answer).not.toHaveBeenCalled();
		vi.mocked(Date.now).mockRestore();
	});

	it('asks for the days to bury in a dialog, and Escape means no', async () => {
		const bury = vi.spyOn(api, 'buryCard').mockResolvedValue({ card_id: 1, buried_until: null });
		await revealed();
		await fireEvent.click(screen.getByText('Bury…'));
		const days = await screen.findByLabelText('Days');
		expect(document.activeElement).toBe(days);

		await press('Escape', {}, days);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(bury).not.toHaveBeenCalled();

		await fireEvent.click(screen.getByText('Bury…'));
		await fireEvent.input(await screen.findByLabelText('Days'), { target: { value: '5' } });
		await fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
		await waitFor(() => expect(bury).toHaveBeenCalledWith(1, 5));
	});

	it('does not submit a count outside the range', async () => {
		const more = vi.spyOn(api, 'studyMore').mockResolvedValue(queue(3));
		fetchQueue.mockReset().mockResolvedValue(queue());
		render(StudySession, { deckId: 1 });
		await fireEvent.click(await screen.findByText('Study more'));
		const input = await screen.findByLabelText('New cards');
		const form = screen.getByRole('dialog').querySelector('form')!;
		for (const value of ['0', '1001', '1.5', '']) {
			await fireEvent.input(input, { target: { value } });
			await fireEvent.submit(form);
		}
		expect(more).not.toHaveBeenCalled();

		await fireEvent.input(input, { target: { value: '4' } });
		await fireEvent.submit(form);
		await waitFor(() => expect(more).toHaveBeenCalledWith(1, 4));
	});
});
