<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import {
		Editor,
		rootCtx,
		defaultValueCtx,
		editorViewCtx,
		editorViewOptionsCtx,
	} from '@milkdown/kit/core';
	import { commonmark } from '@milkdown/kit/preset/commonmark';
	import { getMarkdown } from '@milkdown/kit/utils';
	import { gfm } from '@milkdown/kit/preset/gfm';
	import { history } from '@milkdown/kit/plugin/history';
	import { listener, listenerCtx } from '@milkdown/kit/plugin/listener';
	import { createImagePastePlugin } from '$lib/milkdown/imagePlugin';
	import { imageView } from '$lib/milkdown/imageView';
	import { createClozePlugin, performCloze } from '$lib/milkdown/clozeCommand';

	interface Props {
		/** Markdown content. Bindable so the parent can read what was typed. */
		value?: string;
		placeholder?: string;
		readonly?: boolean;
		/** Reported when a pasted image fails to upload. */
		onerror?: (message: string) => void;
		/**
		 * Called when the cloze command lands on a selected image — clozing an
		 * image means masking areas of it, which is the parent's modal to open.
		 */
		onmaskrequest?: (src: string) => void;
		/** Called once the content is on screen; creation is asynchronous. */
		onready?: () => void;
	}

	let {
		value = $bindable(''),
		placeholder = '',
		readonly = false,
		onerror = () => {},
		onmaskrequest,
		onready,
	}: Props = $props();

	/**
	 * Runs the cloze command — same routine Alt+C triggers — so a toolbar
	 * button outside this component behaves identically to the shortcut.
	 */
	export function cloze() {
		editor?.action((ctx) => {
			performCloze(ctx.get(editorViewCtx), onmaskrequest);
		});
	}

	/**
	 * Bring `value` up to date now. Milkdown reports edits a moment after they
	 * are made; whoever is about to read `value` for the last time cannot wait.
	 */
	export function flush() {
		if (editor) report(editor.action(getMarkdown()));
	}

	function report(markdown: string) {
		// A late report from an editor already gone would land in whichever
		// card its parent has moved on to.
		if (destroyed || markdown === lastEmitted) return;
		lastEmitted = markdown;
		value = markdown;
	}

	let host = $state<HTMLDivElement | null>(null);
	let editor: Editor | null = null;
	let destroyed = false;

	// The markdown Milkdown last reported, to tell an edit from Milkdown's own
	// spelling of the markdown it was given.
	let lastEmitted = '';

	onMount(async () => {
		if (!host) return;

		const made = await Editor.make()
			.config((ctx) => {
				ctx.set(rootCtx, host);
				ctx.set(defaultValueCtx, value);
				ctx.update(editorViewOptionsCtx, (prev) => ({
					...prev,
					editable: () => !readonly,
					attributes: {
						class: 'crapcard-prose',
						'data-placeholder': placeholder,
					},
				}));
				ctx.get(listenerCtx).markdownUpdated((_ctx, markdown) => report(markdown));
			})
			.use(commonmark)
			.use(gfm)
			.use(history)
			.use(listener)
			.use(createImagePastePlugin(undefined, onerror))
			.use(createClozePlugin(onmaskrequest))
			.use(imageView)
			.create();

		// Quick grading can move past a card before its editor exists.
		if (destroyed) {
			void made.destroy();
			return;
		}
		editor = made;
		lastEmitted = made.action(getMarkdown());
		onready?.();
	});

	onDestroy(() => {
		destroyed = true;
		editor?.destroy();
		editor = null;
	});
</script>

<div class="editor" class:readonly bind:this={host}></div>

<style>
	.editor {
		width: 100%;
	}

	/* The typographic rules live in app.html alongside the themes, so an
	   editor and a rendered card look identical. Only layout is set here. */
	.editor :global(.crapcard-prose) {
		outline: none;
		min-height: 4.5rem;
		padding: 0.625rem 0.75rem;
	}

	.editor.readonly :global(.crapcard-prose) {
		padding: 0;
		min-height: 0;
	}

	.editor :global(.crapcard-prose p:first-child) {
		margin-top: 0;
	}

	.editor :global(.crapcard-prose p:last-child) {
		margin-bottom: 0;
	}

	/* Pasted images must not blow out the card. */
	.editor :global(.crapcard-prose img) {
		max-width: 100%;
		height: auto;
		border-radius: 4px;
	}

	/* ── Image node view: resize handle and alt text ──────────────────── */

	.editor :global(.crapcard-img) {
		position: relative;
		display: inline-block;
		line-height: 0;
		max-width: 100%;
	}

	/* The grab corner. Shown on hover so it does not clutter a card that is
	   simply being read back. */
	.editor :global(.crapcard-img-handle) {
		position: absolute;
		right: -5px;
		bottom: -5px;
		width: 14px;
		height: 14px;
		border: 2px solid var(--bg);
		border-radius: 3px;
		background: var(--accent);
		cursor: nwse-resize;
		opacity: 0;
		transition: opacity 0.12s ease;
	}

	.editor :global(.crapcard-img:hover .crapcard-img-handle),
	.editor :global(.crapcard-img:focus-within .crapcard-img-handle) {
		opacity: 1;
	}

	/* Alt text box, over the foot of the image. It stays visible while
	   focused so it can actually be typed into.
	
	   min-width rather than matching the image: a small image would otherwise
	   clip the box down to a few unusable characters, and describing a small
	   image matters just as much as describing a large one. */
	.editor :global(.crapcard-img-toolbar) {
		position: absolute;
		left: 0;
		bottom: 0;
		min-width: 15rem;
		max-width: 100vw;
		padding: 4px;
		background: color-mix(in srgb, var(--bg) 82%, transparent);
		border-bottom-left-radius: 4px;
		border-bottom-right-radius: 4px;
		opacity: 0;
		transition: opacity 0.12s ease;
		line-height: normal;
	}

	.editor :global(.crapcard-img:hover .crapcard-img-toolbar),
	.editor :global(.crapcard-img:focus-within .crapcard-img-toolbar) {
		opacity: 1;
	}

	.editor :global(.crapcard-img-alt) {
		width: 100%;
		font: inherit;
		font-size: 0.75rem;
		font-family: var(--sans);
		padding: 3px 6px;
		border: 1px solid var(--border);
		border-radius: 3px;
		background: var(--bg);
		color: var(--text);
	}

	/* An image nobody has described: the placeholder is the warning. */
	.editor :global(.crapcard-img-alt:placeholder-shown) {
		border-color: var(--accent);
	}

	.editor.readonly :global(.crapcard-img-toolbar),
	.editor.readonly :global(.crapcard-img-handle) {
		display: none;
	}

	/* ── Image cloze masks ────────────────────────────────────────────── */
	/* Percent-positioned over the image, from the rectangles the server
	   carries in the URL's #occ= fragment. */

	.editor :global(.crapcard-occ-mask) {
		position: absolute;
		box-sizing: border-box;
		border-radius: 3px;
		pointer-events: none;
	}

	/* A covered area: opaque, so it genuinely hides what is under it. */
	.editor :global(.crapcard-occ-covered),
	.editor :global(.crapcard-occ-covered-tested) {
		background: var(--accent);
	}

	/* The mask being asked about, when others are covered too. */
	.editor :global(.crapcard-occ-covered-tested) {
		border: 2px dashed color-mix(in srgb, var(--bg) 85%, transparent);
	}

	/* On the answer the tested area is revealed, just pointed at. */
	.editor :global(.crapcard-occ-outline) {
		border: 2px solid var(--accent);
		background: color-mix(in srgb, var(--accent) 18%, transparent);
	}

	/* Placeholder for an empty first paragraph. */
	.editor :global(.crapcard-prose[data-placeholder] p.is-empty:first-child::before) {
		content: attr(data-placeholder);
		color: var(--text-3);
		float: left;
		height: 0;
		pointer-events: none;
	}
</style>
