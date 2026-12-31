<script lang="ts">
	import { onMount } from 'svelte';
	import { createSession } from '$lib/stores/session.svelte';
	import { sync } from '$lib/stores/sync.svelte';
	import { Rating } from '$lib/api';
	import Editor from '$lib/components/Editor.svelte';
	import FlagIcon from '$lib/components/FlagIcon.svelte';
	import FlagCardModal from '$lib/components/FlagCardModal.svelte';
	import CountModal from '$lib/components/CountModal.svelte';

	/**
	 * The whole review loop as one component, shared by the landing screen
	 * (deckId null: next card from anywhere) and the per-deck study screen.
	 * One implementation means the two cannot drift apart.
	 */
	interface Props {
		/** Deck to study, or null for "whatever is due next anywhere". */
		deckId: number | null;
	}

	let { deckId }: Props = $props();

	// The session deliberately captures deckId at mount: a different deck is
	// a different session, and the routes remount this component per deck.
	// svelte-ignore state_referenced_locally
	const session = createSession(deckId);

	// Answer buttons in rating order, with the key their preview arrives under.
	const answers = [
		{ key: 'again', label: 'Again', rating: Rating.Again },
		{ key: 'hard', label: 'Hard', rating: Rating.Hard },
		{ key: 'good', label: 'Good', rating: Rating.Good },
		{ key: 'easy', label: 'Easy', rating: Rating.Easy },
	] as const;

	// When the answer was revealed. Space doubles as "grade Good", and
	// without a beat between reveal and grade, a held key or nervous double
	// tap grades a card the user never actually read.
	let revealedAt = 0;
	const GRADE_COOLDOWN_MS = 300;

	function reveal() {
		session.reveal();
		revealedAt = Date.now();
	}

	async function undo() {
		await session.undo();
		revealedAt = Date.now();
	}

	// Which dialog is open, if any. Null while studying.
	let modal = $state<'flag' | 'suspend' | 'bury' | 'more' | null>(null);

	let answerEl = $state<HTMLElement | null>(null);

	// The reason goes to the action the dialog was opened for; the "also"
	// action rides along without one.
	function onCardAction(choice: { flag: boolean; reason: string; suspend: boolean }) {
		const mode = modal;
		modal = null;
		if (mode === 'flag') {
			void session.setFlag(true, choice.reason, choice.suspend);
		} else if (mode === 'suspend') {
			void session.suspend(choice.reason, choice.flag);
		}
	}

	function onCount(count: number) {
		const mode = modal;
		modal = null;
		if (mode === 'bury') void session.bury(count);
		else if (mode === 'more') void session.studyMore(count);
	}

	onMount(() => {
		void session.start();
	});

	// The moment the connection returns, replay the queued answers and pick
	// the session back up without the user having to do anything — including
	// one that ran out offline, where the server may know of more.
	$effect(() => {
		if (sync.online && (session.stalled || session.unverified)) void session.resume();
	});

	/**
	 * A clicked button keeps focus, and would then swallow the next Space.
	 * Clicks from the keyboard (detail 0) keep theirs: whoever tabbed here
	 * expects to stay, and to have Space and Enter press what is focused.
	 */
	function onClick(event: MouseEvent) {
		if (event.detail === 0) return;
		(event.target as HTMLElement | null)?.closest<HTMLElement>('button, a')?.blur();
	}

	/**
	 * Keyboard review: space reveals, then 1–4 grade (or space again for
	 * Good), and U takes the last answer back. This is how the app is
	 * actually usable for a long session — reaching for the mouse on every
	 * card is what makes reviewing feel like work.
	 */
	function onKeydown(event: KeyboardEvent) {
		// A dialog owns the keyboard while it is open.
		if (modal !== null) return;
		// Ctrl+1 switches browser tab, Cmd+U views source: not ours.
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		const target = event.target as HTMLElement | null;
		if (target?.isContentEditable || target?.closest?.('input, textarea, select')) return;
		// A held key auto-repeats; each press must be deliberate.
		if (event.repeat) return;
		// Space and Enter press a focused control; only with nothing focused
		// are they the reveal-and-grade shortcut.
		if ((event.key === ' ' || event.key === 'Enter') && target?.closest?.('button, a')) return;

		if (event.key === 'u' || event.key === 'U') {
			event.preventDefault();
			void undo();
			return;
		}
		if (!session.card) return;

		if (!session.revealed) {
			if (event.key === ' ' || event.key === 'Enter') {
				event.preventDefault();
				reveal();
			}
			return;
		}

		if (['1', '2', '3', '4'].includes(event.key)) {
			event.preventDefault();
			void session.answer(Number(event.key));
		} else if (event.key === ' ' || event.key === 'Enter') {
			// Space does double duty: reveal, then accept the common answer —
			// but not so fast that the reveal press and the grade press blur
			// into one.
			event.preventDefault();
			if (Date.now() - revealedAt >= GRADE_COOLDOWN_MS) {
				void session.answer(Rating.Good);
			}
		}
	}
</script>

<svelte:window onkeydown={onKeydown} />

{#snippet undoGlyph()}
	<svg
		width="18"
		height="18"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d="M9 14 4 9l5-5" />
		<path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
	</svg>
{/snippet}

<!-- On mobile this is a fixed-height column: the card zone scrolls when it
     must, and the controls stay under the thumb. On desktop it is an
     ordinary block. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="study-screen" onclick={onClick}>
{#if !session.finished && (session.counts || session.remaining > 0)}
	<div class="session-head">
		{#if deckId === null && session.deckName !== null}
			<p class="context muted small">
				Studying <a href="/decks/{session.deckId}">{session.deckName}</a>
			</p>
		{/if}
		<p class="counts">
			{#if sync.online && session.counts}
				<span class="pill new">{session.counts.new} new</span>
				<span class="pill">{session.counts.learning} learning</span>
				<span class="pill">{session.counts.due} due</span>
			{:else}
				<!-- Server counts go stale offline; the local queue does not. -->
				<span class="pill">{session.remaining} left</span>
			{/if}
			{#if session.reviewed > 0}
				<span class="muted small">{session.reviewed} reviewed</span>
			{/if}
		</p>
	</div>
{/if}

{#if session.error}
	<p class="error">{session.error}</p>
{/if}

{#if session.stalled}
	<div class="offline-note">
		<p>
			<strong>You're offline</strong> and no cards are cached for this session yet. Studying
			resumes as soon as the connection returns.
		</p>
		<button
			type="button"
			class="secondary"
			disabled={session.loading}
			onclick={() => session.resume()}
		>
			Try now
		</button>
	</div>
{:else if session.failed}
	<button type="button" class="secondary" disabled={session.loading} onclick={() => session.resume()}>
		Try again
	</button>
{:else if session.loading && !session.card}
	<p class="muted">Loading…</p>
{:else if session.finished}
	<div class="done">
		<h1 class="page-title">
			{deckId === null && !session.unverified ? 'Nothing due' : 'All done'}
		</h1>
		<p class="muted">
			{#if session.unverified}
				No more cards offline.
			{:else if deckId === null}
				You are up to date across every deck.
			{:else}
				Nothing else is due in this deck right now.
			{/if}
			{#if session.reviewed > 0}
				You reviewed {session.reviewed}
				{session.reviewed === 1 ? 'card' : 'cards'}.
			{/if}
		</p>
		{#if sync.pendingAnswers > 0}
			<p class="muted small">
				{sync.pendingAnswers}
				{sync.pendingAnswers === 1 ? 'answer' : 'answers'} will sync when the connection returns.
			</p>
		{/if}
		{#if session.exhausted}
			<p class="muted small" role="status">No new cards left.</p>
		{/if}
		<div class="done-actions">
			{#if session.deckId !== null}
				<button
					type="button"
					class="primary"
					disabled={!sync.online || session.submitting}
					onclick={() => (modal = 'more')}
				>
					Study more
				</button>
			{/if}
			<a class="secondary" href="/decks">Go to your decks</a>
			{#if session.canUndo}
				<button type="button" class="link" disabled={session.submitting} onclick={undo}>
					Undo last answer
				</button>
			{/if}
		</div>
	</div>
{:else if session.card}
	<!-- Keyed on the card so the editor remounts with new content: Milkdown
	     takes its value at creation time and does not track prop changes. The
	     zone is inside the key so each card starts scrolled to its top. -->
	{#key session.card.card_id}
		<div class="card-zone">
			<article class="card-face">
				<Editor value={session.card.question} readonly />
			</article>

			{#if session.revealed}
				<hr />
				<article class="card-face answer" bind:this={answerEl}>
					<Editor
						value={session.card.answer}
						readonly
						onready={() => answerEl?.scrollIntoView?.({ block: 'nearest' })}
					/>
				</article>
			{/if}
		</div>
	{/key}

	{#if session.revealed}
		<div class="answers-row">
			{#if session.canUndo}
				<button
					type="button"
					class="undo-button"
					disabled={session.submitting}
					onclick={undo}
					title="Undo (U)"
					aria-label="Undo"
				>
					{@render undoGlyph()}
				</button>
			{/if}
			<div class="answers">
				{#each answers as answer (answer.key)}
					<button
						type="button"
						class="answer-button {answer.key}"
						disabled={session.submitting}
						onclick={() => session.answer(answer.rating)}
						title="{answer.label} ({answer.rating}{answer.key === 'good' ? ' or space' : ''})"
					>
						<span class="answer-label">{answer.label}</span>
						<span class="answer-interval">
							<!-- A regraded card's previews were computed from state it
							     no longer has; better no label than a wrong one. -->
							{session.card?.stale_previews ? '' : (session.card?.previews[answer.key]?.label ?? '')}
						</span>
					</button>
				{/each}
			</div>
		</div>
	{:else}
		<div class="reveal-row">
			{#if session.canUndo}
				<button
					type="button"
					class="undo-button"
					disabled={session.submitting}
					onclick={undo}
					title="Undo (U)"
					aria-label="Undo"
				>
					{@render undoGlyph()}
				</button>
			{/if}
			<button type="button" class="primary reveal" onclick={reveal} title="Show answer (space)">
				Show answer
			</button>
		</div>
	{/if}

	<!-- Housekeeping actions for the card in front of you: annotate it or set
	     it aside without grading it. Below the grading controls — those are
	     the job, these are the exceptions. -->
	<div class="card-tools">
		<!-- Editing happens on the note, in the deck page's composer; the
		     return param brings the session back afterwards. -->
		<a
			class="link"
			href="/decks/{session.card.deck_id}?edit={session.card
				.note_id}&return={encodeURIComponent(deckId === null ? '/' : `/decks/${deckId}/study`)}"
		>
			Edit
		</a>
		{#if session.card.flagged}
			<FlagIcon />
			<button
				type="button"
				class="link"
				disabled={session.submitting}
				onclick={() => session.setFlag(false, '')}
			>
				Unflag
			</button>
		{:else}
			<button
				type="button"
				class="link"
				disabled={session.submitting}
				onclick={() => (modal = 'flag')}
			>
				Flag
			</button>
		{/if}
		<button
			type="button"
			class="link"
			disabled={session.submitting}
			onclick={() => (modal = 'suspend')}
		>
			Suspend
		</button>
		<button
			type="button"
			class="link"
			disabled={session.submitting}
			onclick={() => session.bury(1)}
			title="Hide this card until tomorrow"
		>
			Bury
		</button>
		<button
			type="button"
			class="link"
			disabled={session.submitting}
			onclick={() => (modal = 'bury')}
			title="Hide this card for a number of days"
		>
			Bury…
		</button>
	</div>
{/if}
</div>

{#if modal === 'flag' || modal === 'suspend'}
	<FlagCardModal
		mode={modal}
		offerOther={!session.card?.flagged}
		onconfirm={onCardAction}
		onclose={() => (modal = null)}
	/>
{:else if modal === 'bury'}
	<CountModal
		title="Bury card"
		label="Days"
		value={3}
		max={365}
		action="Bury"
		onconfirm={onCount}
		onclose={() => (modal = null)}
	/>
{:else if modal === 'more'}
	<CountModal
		title="Study more"
		label="New cards"
		value={10}
		max={1000}
		action="Study"
		onconfirm={onCount}
		onclose={() => (modal = null)}
	/>
{/if}

<style>
	.card-tools {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 0.75rem;
		margin-top: 0.75rem;
	}

	.session-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 1rem;
		margin-bottom: 1.5rem;
	}

	.context {
		margin: 0;
	}

	.context a {
		color: var(--text-2);
		font-weight: 600;
	}

	.counts {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		margin: 0;
	}

	.card-face {
		background: var(--bg-alt);
		border: 1px solid var(--border);
		border-radius: var(--radius-card);
		padding: 1.5rem;
		font-size: 1.125rem;
		/* A long unbroken token (a URL, a chemical name) wraps rather than
		   forcing the card wider than the screen. */
		overflow-wrap: break-word;
	}

	.card-face.answer {
		background: var(--bg);
	}

	hr {
		border: none;
		border-top: 1px solid var(--border);
		margin: 1rem 0;
	}

	/* Undo sits beside the grades exactly as it sits beside Show answer, so
	   the control keeps its place across the reveal. */
	.answers-row {
		display: flex;
		align-items: stretch;
		gap: 0.5rem;
		margin-top: 1.5rem;
	}

	.answers {
		flex: 1;
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: 0.5rem;
	}

	/* Grade colours tell the four buttons apart at a glance mid-session; each
	   theme picks shades that read on its own surfaces. */
	.answer-button {
		--grade: var(--text-2);
		font: inherit;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.125rem;
		padding: 0.625rem 0.5rem;
		border: 1px solid var(--border-md);
		border-bottom: 2px solid var(--grade);
		border-radius: var(--radius-control);
		background: var(--bg-alt);
		color: var(--text);
		cursor: pointer;
	}

	.answer-button.again {
		--grade: var(--grade-again);
	}

	.answer-button.hard {
		--grade: var(--grade-hard);
	}

	.answer-button.good {
		--grade: var(--grade-good);
	}

	.answer-button.easy {
		--grade: var(--grade-easy);
	}

	.answer-button:hover:not(:disabled) {
		background: var(--bg-hover);
		border-color: var(--grade);
	}

	.answer-button:disabled {
		opacity: 0.5;
		cursor: default;
	}

	.answer-label {
		font-size: 0.875rem;
		font-weight: 600;
		color: var(--grade);
	}

	.answer-interval {
		font-family: var(--mono);
		font-size: 0.75rem;
		color: var(--text-3);
	}

	.reveal-row {
		display: flex;
		align-items: stretch;
		gap: 0.5rem;
		margin-top: 1.5rem;
	}

	.reveal-row .reveal {
		flex: 1;
		padding: 0.75rem;
		font-size: 1rem;
	}

	.undo-button {
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0.75rem 1rem;
		border: 1px solid var(--border-md);
		border-radius: var(--radius-control);
		background: var(--bg-alt);
		color: var(--text-2);
		cursor: pointer;
	}

	.undo-button:hover:not(:disabled) {
		background: var(--bg-hover);
		color: var(--accent-tx);
		border-color: var(--accent);
	}

	.undo-button:disabled {
		opacity: 0.5;
		cursor: default;
	}

	.done {
		text-align: center;
		padding: 3rem 0;
	}

	.done h1 {
		margin-bottom: 0.5rem;
	}

	.done-actions {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.75rem;
	}

	.offline-note {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		border: 1px solid var(--border-md);
		border-radius: var(--radius-card);
		background: var(--bg-alt);
		padding: 1rem;
		margin: 1.5rem 0;
	}

	.offline-note p {
		margin: 0;
		color: var(--text-2);
	}

	@media (max-width: 640px) {
		/* The screen is a column pinned to the viewport (the layout provides
		   the height): the card zone flexes and scrolls when the content is
		   too tall, and the controls hold the bottom, thumb-reachable. */
		.study-screen {
			flex: 1;
			min-height: 0;
			display: flex;
			flex-direction: column;
		}

		.card-zone {
			flex: 1 1 auto;
			min-height: 0;
			overflow-y: auto;
		}

		.answers {
			grid-template-columns: repeat(2, 1fr);
		}

		/* Grading happens by thumb: taller buttons, no hover to lean on. */
		.answer-button {
			padding: 0.875rem 0.5rem;
			gap: 0.25rem;
		}

		.answer-label {
			font-size: 1rem;
		}

		.reveal-row .reveal,
		.undo-button {
			padding: 0.875rem 1rem;
			font-size: 1rem;
		}

		.answers-row,
		.reveal-row {
			margin-top: 0.75rem;
		}

		.session-head {
			flex-wrap: wrap;
			gap: 0.375rem 1rem;
			margin-bottom: 1rem;
		}

		.counts {
			flex-wrap: wrap;
		}

		.card-face {
			padding: 1rem;
		}

		/* The housekeeping links become real tap targets on the very bottom
		   row, spread across the full width so neighbours are not grazed by
		   accident. */
		.card-tools {
			justify-content: space-between;
			gap: 0.25rem;
			margin-top: 0.375rem;
		}

		.card-tools .link {
			padding: 0.625rem 0.5rem;
			font-size: 0.875rem;
		}

		.offline-note {
			flex-direction: column;
			align-items: stretch;
			text-align: center;
		}
	}
</style>
