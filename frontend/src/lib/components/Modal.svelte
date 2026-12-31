<script lang="ts">
	import { onMount, type Snippet } from 'svelte';

	/**
	 * The one dialog frame: backdrop, title bar, focus and dismissal. Escape,
	 * the ✕ and a click on the backdrop all close it; Tab stays inside.
	 */
	interface Props {
		title: string;
		width?: string;
		onclose: () => void;
		children: Snippet;
	}

	let { title, width = '28rem', onclose, children }: Props = $props();

	let modalEl = $state<HTMLElement | null>(null);

	// A text selection dragged out of the dialog ends in a click on the
	// backdrop; only a press that started there means "close".
	let pressedBackdrop = false;

	const FOCUSABLE = 'a[href], button, input, select, textarea';

	function focusable(): HTMLElement[] {
		return [...(modalEl?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter(
			(el) => !(el as HTMLButtonElement).disabled,
		);
	}

	onMount(() => {
		const before = document.activeElement as HTMLElement | null;
		(modalEl?.querySelector<HTMLElement>('[data-autofocus]') ?? modalEl)?.focus();
		return () => before?.focus?.();
	});

	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			onclose();
			return;
		}
		if (event.key !== 'Tab') return;
		const items = focusable();
		if (items.length === 0) return;
		const first = items[0];
		const last = items[items.length - 1];
		const at = document.activeElement;
		if (event.shiftKey && (at === first || at === modalEl)) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && at === last) {
			event.preventDefault();
			first.focus();
		}
	}
</script>

<svelte:window onkeydown={onKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div
	class="backdrop"
	onpointerdown={(e) => (pressedBackdrop = e.target === e.currentTarget)}
	onclick={(e) => {
		if (pressedBackdrop && e.target === e.currentTarget) onclose();
	}}
>
	<div
		class="modal"
		role="dialog"
		tabindex="-1"
		aria-modal="true"
		aria-label={title}
		style:max-width={width}
		bind:this={modalEl}
	>
		<header>
			<h2>{title}</h2>
			<button type="button" class="link close" onclick={onclose} aria-label="Close">✕</button>
		</header>
		{@render children()}
	</div>
</div>

<style>
	.backdrop {
		position: fixed;
		inset: 0;
		background: rgba(0, 0, 0, 0.45);
		display: flex;
		align-items: flex-start;
		justify-content: center;
		padding: 3rem 1rem;
		z-index: 50;
		overflow-y: auto;
	}

	.modal {
		background: var(--bg);
		border: 1px solid var(--border-md);
		border-radius: var(--radius-card);
		box-shadow: var(--shadow);
		width: 100%;
		padding: 1.25rem;
	}

	.modal:focus {
		outline: none;
	}

	header {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		margin-bottom: 0.75rem;
	}

	h2 {
		font-family: var(--serif);
		font-size: 1.25rem;
		margin: 0;
	}

	/* Rows every dialog lays out the same way. */
	.modal :global(form) {
		display: flex;
		flex-direction: column;
		gap: 0.875rem;
	}

	.modal :global(.field) {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: 0.8125rem;
		color: var(--text-2);
	}

	.modal :global(.actions) {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		margin-top: 0.25rem;
	}

	@media (max-width: 640px) {
		.backdrop {
			padding: 1rem 0.75rem;
		}

		.modal {
			padding: 1rem;
		}

		.close {
			padding: 0.5rem 0.625rem;
			margin: -0.5rem -0.625rem;
		}

		.modal :global(.actions .link) {
			padding: 0.5rem;
		}
	}
</style>
