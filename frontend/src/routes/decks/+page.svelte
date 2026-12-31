<script lang="ts">
	import { onMount } from 'svelte';
	import { api, type Deck, type QueueCounts } from '$lib/api';
	import { auth } from '$lib/stores/auth.svelte';
	import ConfirmModal from '$lib/components/ConfirmModal.svelte';

	interface DeckRow {
		deck: Deck;
		counts: QueueCounts | null;
	}

	let rows = $state<DeckRow[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);

	let creating = $state(false);
	let newName = $state('');
	let dailyNewLimit = $state<number | undefined>(undefined);
	let newDescription = $state('');

	// The deck waiting on a delete confirmation, if any.
	let deleting = $state<Deck | null>(null);

	async function load() {
		error = null;
		try {
			const decks = await api.listDecks();
			// Counts come from a second call per deck; fetched together so the
			// list does not pop in one row at a time.
			rows = await Promise.all(
				decks.map(async (deck) => ({
					deck,
					counts: await api.deckCounts(deck.id).catch(() => null),
				})),
			);
		} catch (err) {
			error = err instanceof Error ? err.message : 'could not load your decks';
		} finally {
			loading = false;
		}
	}

	onMount(() => {
		if (auth.signedIn) void load();
	});

	async function createDeck(event: SubmitEvent) {
		event.preventDefault();
		const name = newName.trim();
		if (!name) return;

		error = null;
		try {
			await api.createDeck(name, newDescription.trim(), dailyNewLimit ?? -1);
			newName = '';
			newDescription = '';
			dailyNewLimit = undefined;
			creating = false;
			await load();
		} catch (err) {
			error = err instanceof Error ? err.message : 'could not create the deck';
		}
	}

	async function removeDeck(deck: Deck) {
		deleting = null;
		try {
			await api.deleteDeck(deck.id);
			await load();
		} catch (err) {
			error = err instanceof Error ? err.message : 'could not delete the deck';
		}
	}
</script>

<div class="head">
	<h1 class="page-title">Decks</h1>
	<button
		type="button"
		class={creating ? 'secondary' : 'primary'}
		onclick={() => (creating = !creating)}
	>
		{creating ? 'Cancel' : 'New deck'}
	</button>
</div>

{#if error}
	<p class="error">{error}</p>
{/if}

{#if creating}
	<form class="card new-deck" onsubmit={createDeck}>
		<label>
			Name
			<input bind:value={newName} placeholder="Italian" required />
		</label>
		<label>
			Description
			<input bind:value={newDescription} placeholder="verbs and vocab" />
		</label>
		<label>
			New cards / day
			<input
				type="number"
				min="0"
				max="100000"
				step="1"
				bind:value={dailyNewLimit}
				placeholder="Unlimited"
			/>
		</label>
		<button type="submit" class="primary">Create</button>
	</form>
{/if}

{#if loading}
	<p class="muted">Loading…</p>
{:else if rows.length === 0}
	<p class="muted">No decks yet. Create one to start making cards.</p>
{:else}
	<ul class="decks">
		{#each rows as row (row.deck.id)}
			<li class="card">
				<div class="deck-main">
					<a class="deck-name" href="/decks/{row.deck.id}">{row.deck.name}</a>
					{#if row.deck.description}
						<p class="muted small">{row.deck.description}</p>
					{/if}
					{#if row.counts}
						<p class="counts">
							<span class="pill new">{row.counts.new} new</span>
							<span class="pill learning">{row.counts.learning} learning</span>
							<span class="pill due">{row.counts.due} due</span>
						</p>
					{/if}
				</div>

				<div class="deck-actions">
					{#if row.counts}
						<a
							class={row.counts.total > 0 ? 'primary' : 'secondary'}
							href="/decks/{row.deck.id}/study">Study</a
						>
					{:else}
						<!-- The counts call failed; claiming "nothing due" would be a lie. -->
						<span class="muted small">Counts unavailable</span>
					{/if}
					<button type="button" class="link danger" onclick={() => (deleting = row.deck)}>
						Delete
					</button>
				</div>
			</li>
		{/each}
	</ul>
{/if}

{#if deleting}
	{@const deck = deleting}
	<ConfirmModal
		title="Delete deck"
		message="Delete “{deck.name}” and every card in it? This cannot be undone."
		action="Delete"
		onconfirm={() => removeDeck(deck)}
		onclose={() => (deleting = null)}
	/>
{/if}

<style>
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 1.25rem;
	}

	.decks {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}

	.card {
		background: var(--bg-alt);
		border: 1px solid var(--border);
		border-radius: var(--radius-card);
		padding: 1rem;
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 1rem;
	}

	.new-deck {
		flex-direction: column;
		align-items: stretch;
		margin-bottom: 1.25rem;
	}

	.new-deck label {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: 0.8125rem;
		color: var(--text-2);
	}

	.deck-name {
		font-family: var(--serif);
		font-size: 1.125rem;
		font-weight: 600;
		color: var(--text);
		text-decoration: none;
	}

	.deck-name:hover {
		color: var(--accent-tx);
	}

	.deck-main .small {
		margin: 0.25rem 0 0;
	}

	.counts {
		display: flex;
		gap: 0.375rem;
		margin: 0.5rem 0 0;
	}

	.deck-actions {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 0.5rem;
	}

	@media (max-width: 640px) {
		/* Deck cards stack: name and counts on top, actions in a row below,
		   with the Study button grown into a proper tap target. */
		.card {
			flex-direction: column;
			gap: 0.75rem;
		}

		.new-deck {
			gap: 0.75rem;
		}

		.deck-actions {
			flex-direction: row;
			align-items: center;
			justify-content: space-between;
			width: 100%;
		}

		.deck-actions .link {
			padding: 0.5rem;
			margin: -0.5rem;
		}

		.counts {
			flex-wrap: wrap;
		}
	}
</style>
