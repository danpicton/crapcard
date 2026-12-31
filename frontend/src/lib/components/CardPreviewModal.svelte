<script lang="ts">
	import { api, type CardPreview } from '$lib/api';
	import { templateLabel } from '$lib/cloze';
	import Modal from '$lib/components/Modal.svelte';
	import Editor from '$lib/components/Editor.svelte';
	import BidirectionalIcon from '$lib/components/BidirectionalIcon.svelte';
	import ClozeIcon from '$lib/components/ClozeIcon.svelte';

	/**
	 * Shows every card a note produces, exactly as review will ask them —
	 * images included, rendered by the same readonly editor the study screen
	 * uses.
	 *
	 * The markdown comes from the server's own generator rather than being
	 * re-derived here, so a preview cannot drift from the real thing.
	 */
	interface Props {
		noteId: number;
		onclose: () => void;
	}

	let { noteId, onclose }: Props = $props();

	let cards = $state<CardPreview[] | null>(null);
	let error = $state<string | null>(null);
	// A bidirectional note shows one card at a time; the other is a click
	// away rather than doubling the modal's height.
	let activeIndex = $state(0);

	$effect(() => {
		let cancelled = false;
		api
			.previewNote(noteId)
			.then((result) => {
				if (!cancelled) cards = result;
			})
			.catch((err) => {
				if (!cancelled) error = err instanceof Error ? err.message : 'could not build a preview';
			});
		return () => {
			cancelled = true;
		};
	});

	const label = templateLabel;

	// Which glyph explains why this note has several cards.
	const isCloze = $derived(
		(cards ?? []).some((c) => c.template.startsWith('cloze:') || c.template.startsWith('occ:')),
	);
</script>

<Modal title="Preview" width="36rem" {onclose}>
	{#if error}
		<p class="error">{error}</p>
	{:else if cards === null}
		<p class="muted">Building the preview…</p>
	{:else}
		{#if cards.length > 1}
			<div class="card-tabs" role="tablist" aria-label="Cards of this note">
				<span class="note-kind muted small">
					{#if isCloze}<ClozeIcon />{:else}<BidirectionalIcon />{/if}
				</span>
				{#each cards as card, i (card.template)}
					<button
						type="button"
						role="tab"
						class="tab"
						class:active={i === activeIndex}
						aria-selected={i === activeIndex}
						onclick={() => (activeIndex = i)}
					>
						{label(card.template)}
					</button>
				{/each}
			</div>
		{/if}

		{#if cards[activeIndex]}
			{#key cards[activeIndex].template}
				<section class="preview-card">
					{#if cards.length === 1}
						<h3>{label(cards[activeIndex].template)}</h3>
					{/if}

					<div class="face">
						<span class="face-label">Asks</span>
						<Editor value={cards[activeIndex].question} readonly />
					</div>
					<div class="face">
						<span class="face-label">Answer</span>
						<Editor value={cards[activeIndex].answer} readonly />
					</div>
				</section>
			{/key}
		{/if}
	{/if}
</Modal>

<style>
	h3 {
		font-size: 0.8125rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--text-3);
		margin: 0 0 0.5rem;
	}

	.note-kind {
		display: flex;
		align-items: center;
	}

	.card-tabs {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin: 0 0 1rem;
	}

	.tab {
		font: inherit;
		font-size: 0.8125rem;
		padding: 0.25rem 0.75rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-pill);
		background: var(--bg);
		color: var(--text-2);
		cursor: pointer;
	}

	.tab:hover {
		background: var(--bg-hover);
	}

	.tab.active {
		border-color: var(--accent);
		color: var(--text);
		font-weight: 600;
	}

	.preview-card {
		margin-bottom: 0;
	}

	.face {
		border: 1px solid var(--border);
		border-radius: var(--radius-control);
		background: var(--bg-alt);
		padding: 0.75rem;
		margin-bottom: 0.5rem;
	}

	.face-label {
		display: block;
		font-size: 0.6875rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--text-3);
		margin-bottom: 0.25rem;
	}

	.face:last-child {
		margin-bottom: 0;
	}

	@media (max-width: 640px) {
		.card-tabs {
			flex-wrap: wrap;
		}

		.tab {
			padding: 0.45rem 0.875rem;
		}
	}
</style>
