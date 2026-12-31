<script lang="ts">
	import { page } from '$app/state';
	import StudySession from '$lib/components/StudySession.svelte';

	const deckId = Number(page.params.id);
</script>

<a class="back" href="/decks/{deckId}">← Back to deck</a>

<div class="session">
	<StudySession {deckId} />
</div>

<style>
	.session {
		margin-top: 0.75rem;
	}

	@media (max-width: 640px) {
		.back {
			flex-shrink: 0;
		}

		/* Pass the layout's fixed-height column through to the session so its
		   bottom controls can pin to the viewport. */
		.session {
			flex: 1;
			min-height: 0;
			display: flex;
			flex-direction: column;
			margin-top: 0.5rem;
		}
	}
</style>
