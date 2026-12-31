import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/svelte';
import { api, type Note } from '$lib/api';
import DeckPage from '../../routes/decks/[id]/+page.svelte';

/** The deck page's destructive actions: asked about first, then carried out. */

const note = {
	id: 7,
	deck_id: 1,
	type: 'basic',
	reversed: false,
	fields: { front: 'ciao', back: 'hello' },
	occlusion: null,
	last_reviewed: null,
	cards: [],
} as unknown as Note;

describe('deck page', () => {
	const remove = vi.spyOn(api, 'deleteNote');

	beforeEach(() => {
		remove.mockReset().mockResolvedValue(undefined as never);
		vi.spyOn(api, 'getDeck').mockResolvedValue({ id: 1, name: 'Italian', description: '' } as never);
		vi.spyOn(api, 'listNotes').mockResolvedValue({ items: [note], total: 1 } as never);
		vi.spyOn(api, 'deckCounts').mockResolvedValue({ new: 1, learning: 0, due: 0, total: 1 });
		vi.spyOn(api, 'attentionCards').mockResolvedValue({ cards: [] } as never);
	});
	afterEach(cleanup);

	it('deletes a card only once the dialog is confirmed', async () => {
		render(DeckPage);
		await fireEvent.click(await screen.findByText('Delete'));
		await fireEvent.click(await screen.findByText('Cancel'));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(remove).not.toHaveBeenCalled();

		await fireEvent.click(screen.getByText('Delete'));
		const dialog = await screen.findByRole('dialog');
		await fireEvent.click(dialog.querySelector('.primary')!);
		await waitFor(() => expect(remove).toHaveBeenCalledWith(7));
	});
});
