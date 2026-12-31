<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { slide } from 'svelte/transition';
	import { page } from '$app/state';
	import { beforeNavigate, goto } from '$app/navigation';
	import {
		api,
		isNetworkFailure,
		type CardSummary,
		type Deck,
		type Note,
		type Occlusion,
		type QueueCounts,
	} from '$lib/api';
	import { prefs } from '$lib/stores/prefs.svelte';
	import { sync } from '$lib/stores/sync.svelte';
	import { summariseMarkdown, pageSizeOptionsFor } from '$lib/noteSummary';
	import { detectNoteType, srcWithoutOcclusion, templateLabel } from '$lib/cloze';
	import Editor from '$lib/components/Editor.svelte';
	import BidirectionalIcon from '$lib/components/BidirectionalIcon.svelte';
	import ClozeIcon from '$lib/components/ClozeIcon.svelte';
	import FlagIcon from '$lib/components/FlagIcon.svelte';
	import PauseIcon from '$lib/components/PauseIcon.svelte';
	import SpadeIcon from '$lib/components/SpadeIcon.svelte';
	import FlagCardModal from '$lib/components/FlagCardModal.svelte';
	import CountModal from '$lib/components/CountModal.svelte';
	import ConfirmModal from '$lib/components/ConfirmModal.svelte';
	import CardPreviewModal from '$lib/components/CardPreviewModal.svelte';
	import MaskEditorModal from '$lib/components/MaskEditorModal.svelte';

	const deckId = Number(page.params.id);

	// Where "Done" goes when the composer was opened from elsewhere (the study
	// screen's Edit). Same-origin paths only.
	const returnTo = (() => {
		const raw = page.url.searchParams.get('return');
		return raw !== null && raw.startsWith('/') && !raw.startsWith('//') ? raw : null;
	})();

	let deck = $state<Deck | null>(null);
	let notes = $state<Note[]>([]);
	let total = $state(0);
	let offset = $state(0);
	let counts = $state<QueueCounts | null>(null);
	let loading = $state(true);
	let error = $state<string | null>(null);

	// Which note the preview modal is showing, if any.
	let previewNoteId = $state<number | null>(null);

	// How many cards in the deck are flagged or suspended, for the head's link.
	let attentionCount = $state(0);
	// Which note's per-card manager is unfolded, if any.
	let manageNoteId = $state<number | null>(null);
	// The flag/suspend dialog, when open, and the card it is about.
	let cardModal = $state<{ card: CardSummary; mode: 'flag' | 'suspend' } | null>(null);
	// The card the bury dialog is about, if it is open.
	let buryingId = $state<number | null>(null);
	// What is waiting on a confirmation, if anything.
	let confirming = $state<{
		title: string;
		message: string;
		action: string;
		run: () => void;
	} | null>(null);

	// The page size in force: the deck header's selector overrides the user's
	// setting, which overrides the deployment default.
	let pageSizeOverride = $state<number | null>(null);
	const pageSize = $derived(pageSizeOverride ?? prefs.pageSize);
	const pageCount = $derived(Math.max(1, Math.ceil(total / pageSize)));
	const currentPage = $derived(Math.floor(offset / pageSize) + 1);
	const pageSizeOptions = $derived(pageSizeOptionsFor(pageSize));

	// Composer state. `editingId` is null when authoring a new note.
	let composing = $state(false);
	let editingId = $state<number | null>(null);
	let front = $state('');
	let back = $state('');
	let reversed = $state(false);
	// Masks over the front's image, when the note is an image cloze.
	let occlusion = $state<Occlusion | null>(null);
	// The image the mask editor is open on, or null when it is closed.
	let maskSrc = $state<string | null>(null);
	// The front editor, so the Cloze button can run the same command as Alt+C.
	let frontEditor = $state<ReturnType<typeof Editor> | null>(null);
	let backEditor = $state<ReturnType<typeof Editor> | null>(null);

	// The note's type is never picked: it follows from what the note contains,
	// re-detected on every save. Adding a {{c1::…}} or masking an image
	// converts the note; removing them converts it back.
	const noteType = $derived(detectNoteType(front, occlusion));
	// What the note's reversed flag was at the last save, so switching it
	// off can warn about the review history it would delete.
	let wasReversed = $state(false);
	let composerEl = $state<HTMLElement | null>(null);
	// Editors are keyed on this, not on editingId: an autosave that creates
	// the note mid-typing must not remount them and eat the cursor.
	let composerKey = $state(0);

	// ── Autosave ────────────────────────────────────────────────────────
	// The composer saves itself: a pause in typing is the save button.
	type SaveStatus = 'idle' | 'saving' | 'saved' | 'queued' | 'incomplete' | 'failed';
	let saveStatus = $state<SaveStatus>('idle');
	let saveTimer: ReturnType<typeof setTimeout> | null = null;
	// Content as of the last successful (or queued) save, to tell a real
	// edit from the composer merely being populated. Occlusion is compared as
	// JSON: the mask editor hands back a fresh object every save.
	let lastSaved = { front: '', back: '', reversed: false, occlusion: 'null' };
	// Outbox ref for a note first created while offline, until its real id
	// arrives from a flush.
	let pendingCreateRef = $state<string | null>(null);
	// Whether this composer session started from "Add card" — closing then
	// jumps to page one, where the new card lands.
	let startedNew = $state(false);

	const AUTOSAVE_DEBOUNCE_MS = 1200;

	const saveLabel: Record<SaveStatus, string> = {
		idle: '',
		saving: 'Saving…',
		saved: 'Saved',
		queued: 'Saved offline — will sync',
		incomplete: 'Waiting for both sides',
		failed: 'Could not save',
	};

	$effect(() => {
		// Read the fields so the effect re-runs on every edit.
		const snapshot = { front, back, reversed, occlusion: JSON.stringify(occlusion) };
		if (!composing) return;
		if (
			snapshot.front === lastSaved.front &&
			snapshot.back === lastSaved.back &&
			snapshot.reversed === lastSaved.reversed &&
			snapshot.occlusion === lastSaved.occlusion
		) {
			return;
		}
		if (saveTimer !== null) clearTimeout(saveTimer);
		saveTimer = setTimeout(() => void autosave(), AUTOSAVE_DEBOUNCE_MS);
	});

	// A note created while offline gets its real id when the outbox flushes;
	// adopt it so further edits become ordinary updates.
	$effect(() => {
		if (pendingCreateRef === null) return;
		const id = sync.createdIdFor(pendingCreateRef);
		if (id !== null) {
			editingId = id;
			pendingCreateRef = null;
		}
	});

	// One save at a time: a second one starting before the first has come back
	// with the new note's id would create the note twice.
	let saving: Promise<void> = Promise.resolve();

	function autosave(): Promise<void> {
		saving = saving.then(saveNow);
		return saving;
	}

	/** Whether the composer holds anything the last save did not. */
	function unsaved(): boolean {
		return (
			front !== lastSaved.front ||
			back !== lastSaved.back ||
			reversed !== lastSaved.reversed ||
			JSON.stringify(occlusion) !== lastSaved.occlusion
		);
	}

	async function saveNow() {
		if (!composing || !unsaved()) return;
		// A cloze note is complete with just its front — the deletions (or
		// masks) are the answers, and the back is optional extra context.
		const complete =
			noteType === 'basic' ? !!front.trim() && !!back.trim() : !!front.trim();
		if (!complete) {
			saveStatus = 'incomplete';
			return;
		}

		const snapshot = { front, back, reversed, occlusion: JSON.stringify(occlusion) };
		const input = {
			deck_id: deckId,
			type: noteType,
			reversed: reversed,
			// Omitted while null so an edit that never opened the mask editor
			// cannot touch the note's masks; present — even empty — replaces
			// them.
			...(occlusion !== null ? { occlusion } : {}),
			fields: { front: snapshot.front, back: snapshot.back },
		};
		saveStatus = 'saving';
		try {
			if (pendingCreateRef !== null) {
				// Still waiting offline for the create to flush: refresh it.
				sync.queueNoteCreate(pendingCreateRef, input);
				saveStatus = 'queued';
			} else if (editingId === null) {
				const note = await api.createNote(input);
				editingId = note.id;
				saveStatus = 'saved';
			} else {
				await api.updateNote(editingId, input);
				saveStatus = 'saved';
			}
			lastSaved = snapshot;
			wasReversed = snapshot.reversed;
		} catch (err) {
			if (isNetworkFailure(err)) {
				// Offline: park the save and keep typing.
				sync.markOffline();
				if (editingId !== null) {
					sync.queueNoteUpdate(editingId, input);
				} else {
					pendingCreateRef = crypto.randomUUID();
					sync.queueNoteCreate(pendingCreateRef, input);
				}
				lastSaved = snapshot;
				wasReversed = snapshot.reversed;
				saveStatus = 'queued';
			} else {
				saveStatus = 'failed';
				error = err instanceof Error ? err.message : 'could not save the card';
			}
		}
	}

	/** Turning bidirectional off deletes the reverse card outright —
	 * including every review it has ever been given. Not a silent change. */
	function onReversedToggle(event: Event) {
		const box = event.target as HTMLInputElement;
		if (wasReversed && !box.checked && editingId !== null) {
			box.checked = true;
			confirming = {
				title: 'Delete reverse card',
				message: 'Delete the reverse card and its review history?',
				action: 'Delete',
				run: () => (reversed = false),
			};
			return;
		}
		reversed = box.checked;
	}

	// Deck header editing.
	let editingDeck = $state(false);
	let deckName = $state('');
	let dailyNewLimit = $state<number | undefined>(undefined);
	let deckDescription = $state('');
	let savingDeck = $state(false);

	// The page stays up while it refreshes: an action on one row must not
	// blank the list, fold it up and lose the reader's place — or remount an
	// open composer under the cursor.
	async function load() {
		error = null;
		try {
			const [loadedDeck, page, loadedCounts, attention] = await Promise.all([
				api.getDeck(deckId),
				api.listNotes({ deckId, limit: pageSize, offset }),
				api.deckCounts(deckId).catch(() => null),
				api.attentionCards(deckId).catch(() => null),
			]);
			deck = loadedDeck;
			notes = page.items;
			total = page.total;
			counts = loadedCounts;
			attentionCount = attention?.cards.length ?? 0;

			// A deletion can empty the last page; step back rather than
			// showing an empty list under a pager that says there is more.
			if (notes.length === 0 && offset > 0) {
				offset = Math.max(0, offset - pageSize);
				await load();
			}
		} catch (err) {
			error = err instanceof Error ? err.message : 'could not load the deck';
		} finally {
			loading = false;
		}
	}

	onMount(async () => {
		await load();
		// ?edit= deep-links straight into the composer — the study screen's
		// Edit lands here. Fetched by id: the note may be on any list page.
		const editParam = page.url.searchParams.get('edit');
		if (editParam !== null) {
			try {
				await startEdit(await api.getNote(Number(editParam)));
			} catch (err) {
				error = err instanceof Error ? err.message : 'could not open the card';
			}
		}
	});

	function goToPage(next: number) {
		const bounded = Math.min(Math.max(next, 1), pageCount);
		offset = (bounded - 1) * pageSize;
		void load();
	}

	function setPageSize(size: number) {
		pageSizeOverride = size;
		offset = 0;
		void load();
	}

	/** "3 days ago", or null when the note has never been answered. */
	function lastStudiedLabel(value: string | null): string | null {
		if (!value) return null;
		const then = new Date(value);
		if (Number.isNaN(then.getTime())) return null;

		const seconds = Math.max(0, (Date.now() - then.getTime()) / 1000);
		if (seconds < 60) return 'just now';
		if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
		if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
		const days = Math.floor(seconds / 86400);
		if (days < 30) return `${days}d ago`;
		if (days < 365) return `${Math.floor(days / 30)}mo ago`;
		return `${Math.floor(days / 365)}y ago`;
	}

	/** Bring the composer into view — "Edit" far down the list opens it at
	 * the top of the page, out of sight otherwise. */
	async function revealComposer() {
		await tick();
		composerEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
	}

	async function startNew() {
		if (!(await settle())) return;
		editingId = null;
		pendingCreateRef = null;
		front = '';
		back = '';
		reversed = false;
		wasReversed = false;
		occlusion = null;
		maskSrc = null;
		lastSaved = { front: '', back: '', reversed: false, occlusion: 'null' };
		saveStatus = 'idle';
		startedNew = true;
		composerKey += 1;
		composing = true;
		void revealComposer();
	}

	async function startEdit(note: Note) {
		if (composing) {
			if (note.id === editingId) return void revealComposer();
			if (!(await settle())) return;
			// Saving may have changed what the list row was showing.
			void load();
		}
		editingId = note.id;
		pendingCreateRef = null;
		front = note.fields.front ?? '';
		back = note.fields.back ?? '';
		reversed = note.reversed;
		wasReversed = note.reversed;
		occlusion = note.occlusion;
		maskSrc = null;
		lastSaved = { front, back, reversed, occlusion: JSON.stringify(occlusion) };
		saveStatus = 'idle';
		startedNew = false;
		composerKey += 1;
		composing = true;
		void revealComposer();
	}

	/** True for a note the list should mark with the cloze glyph. */
	function isClozeNote(note: Note): boolean {
		return note.type === 'cloze' || note.type === 'image-cloze';
	}

	/** Save now rather than after the pause in typing. */
	function saveAtOnce(): Promise<void> {
		if (saveTimer !== null) {
			clearTimeout(saveTimer);
			saveTimer = null;
		}
		frontEditor?.flush();
		backEditor?.flush();
		return autosave();
	}

	/** Save what the open composer holds. False when it must stay open: the
	 * save failed, or half a card is written and closing would lose it. */
	async function settle(): Promise<boolean> {
		if (!composing) return true;
		await saveAtOnce();
		const halfWritten = unsaved() && !!(front.trim() || back.trim());
		if (saveStatus === 'failed' || (saveStatus === 'incomplete' && halfWritten)) {
			void revealComposer();
			return false;
		}
		return true;
	}

	// Following a link out of the page closes the composer too.
	beforeNavigate(() => {
		if (composing) void saveAtOnce();
	});

	/** Close the composer: flush any pending edit, then refresh the list. */
	async function done() {
		if (!(await settle())) return;
		const created = startedNew && (editingId !== null || pendingCreateRef !== null);
		composing = false;
		editingId = null;
		pendingCreateRef = null;
		if (returnTo !== null) {
			// Opened from the study screen: hand the session back.
			await goto(returnTo);
			return;
		}
		if (created) {
			// The list is newest first, so a new card lands on page one.
			offset = 0;
		}
		await load();
	}

	/** Abandon whatever has not been saved. */
	async function discard() {
		if (saveTimer !== null) {
			clearTimeout(saveTimer);
			saveTimer = null;
		}
		composing = false;
		editingId = null;
		pendingCreateRef = null;
		if (returnTo !== null) await goto(returnTo);
	}

	function startDeckEdit() {
		if (!deck) return;
		deckName = deck.name;
		deckDescription = deck.description;
		dailyNewLimit = (deck.daily_new_limit ?? -1) < 0 ? undefined : deck.daily_new_limit;
		editingDeck = true;
	}

	async function saveDeck(event: SubmitEvent) {
		event.preventDefault();
		const name = deckName.trim();
		if (!name) return;

		savingDeck = true;
		error = null;
		try {
			deck = await api.updateDeck(deckId, name, deckDescription.trim(), dailyNewLimit ?? -1);
			editingDeck = false;
			// A changed daily limit changes how many cards are waiting.
			counts = await api.deckCounts(deckId).catch(() => counts);
		} catch (err) {
			error = err instanceof Error ? err.message : 'could not save the deck';
		} finally {
			savingDeck = false;
		}
	}

	function onConfirmed() {
		const run = confirming?.run;
		confirming = null;
		run?.();
	}

	function confirmRemove(note: Note) {
		const several = (note.cards?.length ?? 1) > 1;
		confirming = {
			title: several ? 'Delete note' : 'Delete card',
			message: several
				? 'Delete this note, all of its cards and their review history?'
				: 'Delete this card and its review history?',
			action: 'Delete',
			run: () => void remove(note),
		};
	}

	async function remove(note: Note) {
		try {
			await api.deleteNote(note.id);
			await load();
		} catch (err) {
			error = err instanceof Error ? err.message : 'could not delete the card';
		}
	}

	// ── Per-card state: suspend, flag, bury ─────────────────────────────

	function buriedNow(c: CardSummary): boolean {
		return c.buried_until !== null && new Date(c.buried_until).getTime() > Date.now();
	}

	function anySuspended(note: Note): boolean {
		return (note.cards ?? []).some((c) => c.suspended);
	}

	function anyFlagged(note: Note): boolean {
		return (note.cards ?? []).some((c) => c.flagged);
	}

	/** "back 21 Aug" — when a buried card returns. */
	function buriedLabel(until: string): string {
		return `back ${new Date(until).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
	}

	/** Run one card action against the server and refresh the list. */
	async function cardAction(fn: () => Promise<unknown>, failure: string) {
		try {
			await fn();
			await load();
		} catch (err) {
			error = err instanceof Error ? err.message : failure;
		}
	}

	// The reason goes to the action the dialog was opened for; the "also"
	// action rides along without one.
	function onCardModalConfirm(choice: { flag: boolean; reason: string; suspend: boolean }) {
		const target = cardModal;
		cardModal = null;
		if (!target) return;
		void cardAction(async () => {
			if (choice.flag) {
				await api.flagCard(target.card.id, true, target.mode === 'flag' ? choice.reason : '');
			}
			if (choice.suspend) {
				await api.suspendCard(target.card.id, true, target.mode === 'suspend' ? choice.reason : '');
			}
		}, 'could not update the card');
	}

	function onBury(days: number) {
		const cardId = buryingId;
		buryingId = null;
		if (cardId === null) return;
		void cardAction(() => api.buryCard(cardId, days), 'could not bury the card');
	}
</script>

<a class="back" href="/decks">← All decks</a>

{#if loading}
	<p class="muted">Loading…</p>
{:else if deck}
	{#if editingDeck}
		<form class="deck-edit" onsubmit={saveDeck}>
			<label>
				Name
				<input bind:value={deckName} required />
			</label>
			<label>
				Description
				<input bind:value={deckDescription} placeholder="optional" />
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
			<div class="composer-actions">
				<button type="submit" class="primary" disabled={savingDeck}>
					{savingDeck ? 'Saving…' : 'Save'}
				</button>
				<button type="button" class="link" onclick={() => (editingDeck = false)}>Cancel</button>
			</div>
		</form>
	{:else}
		<div class="head">
			<div>
				<div class="title-row">
					<h1 class="page-title">{deck.name}</h1>
					<button
						type="button"
						class="link"
						onclick={startDeckEdit}
						aria-label="Edit this deck"
					>
						Edit
					</button>
				</div>
				{#if deck.description}<p class="muted small">{deck.description}</p>{/if}
			</div>
			<div class="head-actions">
				{#if attentionCount > 0}
					<a class="secondary" href="/decks/{deckId}/attention" title="Attention">
						<FlagIcon title="" />
						{attentionCount}
					</a>
				{/if}
				{#if counts && counts.total > 0}
					<a class="primary" href="/decks/{deckId}/study">Study {counts.total}</a>
				{:else if counts && total > 0}
					<a class="secondary" href="/decks/{deckId}/study">Study</a>
				{/if}
				<button type="button" class="secondary" onclick={startNew}>Add card</button>
			</div>
		</div>
	{/if}

	{#if error}
		<p class="error">{error}</p>
	{/if}

	{#if composing}
		<section class="composer" bind:this={composerEl}>
			<h2>{startedNew ? 'New card' : 'Edit card'}</h2>

			<div class="field">
				<span class="field-head">
					<span id="front-label">Front</span>
					<span class="field-tools">
						{#if noteType === 'image-cloze'}
							<button
								type="button"
								class="link tool"
								onclick={() => {
									const m = front.match(/!\[[^\]]*\]\(([^)]*)\)/);
									if (m) maskSrc = srcWithoutOcclusion(m[1]);
								}}
							>
								Masks · {occlusion?.rects.length ?? 0}
							</button>
						{/if}
						<button type="button" class="link tool" onclick={() => frontEditor?.cloze()}>
							<ClozeIcon title="" /> Cloze
							<kbd>Alt+C</kbd>
						</button>
					</span>
				</span>
				<div class="editor-shell" aria-labelledby="front-label">
					{#key composerKey}
						<Editor
							bind:this={frontEditor}
							bind:value={front}
							placeholder="Front"
							onerror={(m) => (error = m)}
							onmaskrequest={(src) => (maskSrc = srcWithoutOcclusion(src))}
						/>
					{/key}
				</div>
			</div>

			<!-- A cloze note has no back: the deletions are the answers. The
			     field slides away when a deletion or mask appears, and comes
			     back — content intact — when the last one is removed. -->
			{#if noteType === 'basic'}
				<label class="field" transition:slide={{ duration: 150 }}>
					<span>Back</span>
					<div class="editor-shell">
						{#key composerKey}
							<Editor
								bind:this={backEditor}
								bind:value={back}
								placeholder="Back"
								onerror={(m) => (error = m)}
							/>
						{/key}
					</div>
				</label>
			{/if}

			{#if noteType === 'basic'}
				<label class="checkbox" title="Adds a second card asking the other way">
					<input type="checkbox" checked={reversed} onchange={onReversedToggle} />
					<span class="checkbox-label">
						<BidirectionalIcon title="" />
						Bidirectional
					</span>
				</label>
			{/if}

			<div class="composer-actions">
				<button type="button" class="primary" onclick={done}>Done</button>
				{#if editingId !== null}
					<button type="button" class="secondary" onclick={() => (previewNoteId = editingId)}>
						Preview
					</button>
				{/if}
				{#if (editingId === null && pendingCreateRef === null) || saveStatus === 'incomplete'}
					<button type="button" class="link" onclick={discard}>Discard</button>
				{/if}
				<span class="save-status muted small" role="status">{saveLabel[saveStatus]}</span>
			</div>
		</section>
	{/if}

	<div class="list-head">
		<h2 class="list-heading">
			{total}
			{total === 1 ? 'card' : 'cards'}
			{#if total > pageSize}
				<span class="muted small">
					· showing {offset + 1}–{Math.min(offset + notes.length, total)}
				</span>
			{/if}
		</h2>

		<label class="page-size muted small">
			Per page
			<select
				value={pageSize}
				onchange={(e) => setPageSize(Number((e.target as HTMLSelectElement).value))}
			>
				{#each pageSizeOptions as size (size)}
					<option value={size}>{size}</option>
				{/each}
			</select>
		</label>
	</div>

	{#if notes.length === 0}
		<p class="muted">No cards yet.</p>
	{:else}
		<ul class="notes">
			{#each notes as note (note.id)}
				{@const hasGlyphs =
					anyFlagged(note) ||
					anySuspended(note) ||
					(note.cards ?? []).some(buriedNow) ||
					isClozeNote(note) ||
					note.reversed}
				<li class="note">
					{#if hasGlyphs}
						<span class="note-glyphs">
							{#if anyFlagged(note)}<FlagIcon />{/if}
							{#if anySuspended(note)}<PauseIcon />{/if}
							{#if (note.cards ?? []).some(buriedNow)}<SpadeIcon />{/if}
							{#if isClozeNote(note)}<ClozeIcon />{/if}
							{#if note.reversed && !isClozeNote(note)}<BidirectionalIcon />{/if}
						</span>
					{/if}
					<div class="note-text">
						<p class="note-front">{summariseMarkdown(note.fields.front ?? '')}</p>
						<p class="note-back muted small">{summariseMarkdown(note.fields.back ?? '')}</p>
					</div>
					<div class="note-foot">
						<p class="note-meta muted">
							{#if lastStudiedLabel(note.last_studied)}
								Studied {lastStudiedLabel(note.last_studied)}
							{:else}
								Never studied
							{/if}
						</p>
						<div class="note-actions">
							<button
								type="button"
								class="link"
								onclick={() => (manageNoteId = manageNoteId === note.id ? null : note.id)}
							>
								Cards
							</button>
							<button type="button" class="link" onclick={() => (previewNoteId = note.id)}>
								Preview
							</button>
							<button type="button" class="link" onclick={() => startEdit(note)}>Edit</button>
							<button type="button" class="link danger" onclick={() => confirmRemove(note)}>
								Delete
							</button>
						</div>
					</div>
					{#if manageNoteId === note.id}
						<ul class="cards-manager" transition:slide={{ duration: 150 }}>
							{#each note.cards ?? [] as c (c.id)}
								<li class="card-row">
									<span class="card-name">
										{templateLabel(c.template)}
										{#if c.flagged}<FlagIcon />{/if}
										{#if c.suspended}<PauseIcon />{/if}
										{#if buriedNow(c)}
											<SpadeIcon title="Buried · {buriedLabel(c.buried_until ?? '')}" />
										{/if}
									</span>
									<span class="card-row-actions">
										{#if c.flagged}
											<button
												type="button"
												class="link"
												onclick={() =>
													cardAction(
														() => api.flagCard(c.id, false),
														'could not unflag the card',
													)}
											>
												Unflag
											</button>
										{:else}
											<button
												type="button"
												class="link"
												onclick={() => (cardModal = { card: c, mode: 'flag' })}
											>
												Flag
											</button>
										{/if}
										{#if c.suspended}
											<button
												type="button"
												class="link"
												onclick={() =>
													cardAction(
														() => api.suspendCard(c.id, false),
														'could not resume the card',
													)}
											>
												Resume
											</button>
										{:else}
											<button
												type="button"
												class="link"
												onclick={() => (cardModal = { card: c, mode: 'suspend' })}
											>
												Suspend
											</button>
										{/if}
										{#if buriedNow(c)}
											<button
												type="button"
												class="link"
												onclick={() =>
													cardAction(
														() => api.buryCard(c.id, 0),
														'could not unbury the card',
													)}
											>
												Unbury
											</button>
										{:else}
											<button
												type="button"
												class="link"
												title="Hide this card until tomorrow"
												onclick={() =>
													cardAction(
														() => api.buryCard(c.id, 1),
														'could not bury the card',
													)}
											>
												Bury
											</button>
											<button
												type="button"
												class="link"
												title="Hide this card for a number of days"
												onclick={() => (buryingId = c.id)}
											>
												Bury…
											</button>
										{/if}
									</span>
								</li>
							{/each}
						</ul>
					{/if}
				</li>
			{/each}
		</ul>

		{#if pageCount > 1}
			<nav class="pager" aria-label="Card list pages">
				<button
					type="button"
					class="secondary"
					disabled={currentPage <= 1}
					onclick={() => goToPage(currentPage - 1)}
				>
					← Previous
				</button>
				<span class="muted small">Page {currentPage} of {pageCount}</span>
				<button
					type="button"
					class="secondary"
					disabled={currentPage >= pageCount}
					onclick={() => goToPage(currentPage + 1)}
				>
					Next →
				</button>
			</nav>
		{/if}
	{/if}
{/if}

{#if previewNoteId !== null}
	<CardPreviewModal noteId={previewNoteId} onclose={() => (previewNoteId = null)} />
{/if}

{#if cardModal !== null}
	<FlagCardModal
		mode={cardModal.mode}
		offerOther={cardModal.mode === 'flag' ? !cardModal.card.suspended : !cardModal.card.flagged}
		onconfirm={onCardModalConfirm}
		onclose={() => (cardModal = null)}
	/>
{/if}

{#if buryingId !== null}
	<CountModal
		title="Bury card"
		label="Days"
		value={3}
		max={365}
		action="Bury"
		onconfirm={onBury}
		onclose={() => (buryingId = null)}
	/>
{/if}

{#if confirming !== null}
	<ConfirmModal
		title={confirming.title}
		message={confirming.message}
		action={confirming.action}
		onconfirm={onConfirmed}
		onclose={() => (confirming = null)}
	/>
{/if}

{#if maskSrc !== null}
	<MaskEditorModal
		src={maskSrc}
		{occlusion}
		onsave={(occ) => {
			occlusion = occ;
			maskSrc = null;
		}}
		onclose={() => (maskSrc = null)}
	/>
{/if}

<style>
	.head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 1rem;
		margin: 0.75rem 0 1.5rem;
	}

	h2 {
		font-family: var(--serif);
		font-size: 1.125rem;
		margin: 0 0 0.75rem;
	}

	.list-heading {
		color: var(--text-2);
		margin: 0;
	}

	.head-actions {
		display: flex;
		gap: 0.5rem;
	}

	.composer {
		background: var(--bg-alt);
		border: 1px solid var(--border);
		border-radius: var(--radius-card);
		padding: 1rem;
	}

	.title-row {
		display: flex;
		align-items: baseline;
		gap: 0.625rem;
	}

	.deck-edit {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		background: var(--bg-alt);
		border: 1px solid var(--border);
		border-radius: var(--radius-card);
		padding: 1rem;
		margin: 0.75rem 0 1.5rem;
	}

	.deck-edit label {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: 0.8125rem;
		color: var(--text-2);
	}

	.field {
		display: block;
		margin-bottom: 1rem;
	}

	.field > span {
		display: block;
		font-size: 0.8125rem;
		color: var(--text-2);
		margin-bottom: 0.25rem;
	}

	/* Child selector to outweigh `.field > span`, which would otherwise keep
	   this block-level and let the tools fall in line with the label. */
	.field > .field-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
	}

	.field-tools {
		display: inline-flex;
		align-items: baseline;
		gap: 0.875rem;
	}

	.tool {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
	}

	.tool kbd {
		font-family: var(--mono);
		font-size: 0.6875rem;
		color: var(--text-3);
		border: 1px solid var(--border);
		border-radius: 3px;
		padding: 0 0.25rem;
	}

	.editor-shell {
		border: 1px solid var(--border);
		border-radius: var(--radius-control);
		background: var(--bg);
	}

	.checkbox {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.875rem;
		margin-bottom: 1rem;
	}

	.composer-actions {
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}

	.save-status {
		margin-left: auto;
	}

	.notes {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.note {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		padding: 0.75rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-control);
		background: var(--bg-alt);
	}

	/* State glyphs live in the card's top-right corner, clear of the
	   action buttons. */
	.note-glyphs {
		position: absolute;
		top: 0.75rem;
		right: 0.75rem;
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
	}

	/* Keep the first text line out from under the glyph corner. */
	.note:has(.note-glyphs) .note-text {
		padding-right: 5rem;
	}

	/* The card's bottom line: studied-stamp on the left, actions on the
	   right. */
	.note-foot {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 1rem;
	}

	.list-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 1rem;
		margin: 2rem 0 0.875rem;
	}

	.page-size {
		display: flex;
		align-items: center;
		gap: 0.375rem;
	}

	.page-size select {
		font-size: 0.8125rem;
		padding: 0.2rem 0.4rem;
	}

	.pager {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 1rem;
		margin-top: 1.25rem;
	}

	.checkbox-label {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.375rem;
	}

	.note-meta {
		margin: 0;
		font-size: 0.6875rem;
	}

	.note-text {
		min-width: 0;
		overflow-wrap: break-word;
	}

	.note-front {
		margin: 0;
		font-weight: 500;
	}

	.note-back {
		margin: 0.125rem 0 0;
	}

	.note-actions {
		display: flex;
		align-items: center;
		gap: 0.625rem;
		flex-shrink: 0;
	}

	/* The per-note card manager unfolds full-width under the note row. */
	.cards-manager {
		list-style: none;
		margin: 0;
		padding: 0.375rem 0 0;
		border-top: 1px solid var(--border);
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
	}

	.card-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		font-size: 0.8125rem;
	}

	.card-name {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		color: var(--text-2);
	}

	.card-row-actions {
		display: inline-flex;
		align-items: center;
		gap: 0.625rem;
	}

	@media (max-width: 640px) {
		.head {
			flex-direction: column;
			gap: 0.75rem;
			margin: 0.75rem 0 1.25rem;
		}

		.head-actions {
			flex-wrap: wrap;
			align-items: center;
			justify-content: flex-end;
			width: 100%;
		}

		.list-head {
			flex-wrap: wrap;
			gap: 0.375rem 1rem;
		}

		/* The bottom row's links carry 0.5rem of invisible tap padding, so
		   the card's own bottom padding shrinks by the same amount to keep
		   the visible gap equal to the top. */
		.note {
			padding-bottom: 0.25rem;
		}

		/* The studied-stamp sits above the buttons; the action links become
		   tap targets spanning the bottom row so neighbours are not grazed
		   by accident. */
		.note-foot {
			flex-direction: column;
			align-items: stretch;
			gap: 0;
		}

		.note-meta {
			font-size: 0.75rem;
		}

		.note-actions {
			flex-wrap: wrap;
			justify-content: space-between;
			gap: 0.25rem;
			/* Pull the links' side padding out, so their text meets the edges. */
			margin-inline: -0.375rem;
		}

		.note-actions .link {
			padding: 0.5rem 0.375rem;
			font-size: 0.875rem;
		}

		.card-row {
			flex-wrap: wrap;
			gap: 0.25rem 1rem;
		}

		.card-row-actions {
			flex-wrap: wrap;
			gap: 0.25rem;
		}

		.card-row-actions .link {
			padding: 0.5rem 0.375rem;
			font-size: 0.875rem;
		}

		.composer-actions {
			flex-wrap: wrap;
		}
	}
</style>
