<script lang="ts">
	import Modal from '$lib/components/Modal.svelte';

	/** Asks before something that cannot be undone. */
	interface Props {
		title: string;
		message: string;
		action: string;
		onconfirm: () => void;
		onclose: () => void;
	}

	let { title, message, action, onconfirm, onclose }: Props = $props();
</script>

<Modal {title} {onclose}>
	<p>{message}</p>
	<div class="actions">
		<button type="button" class="primary destructive" onclick={onconfirm}>{action}</button>
		<!-- Focus starts on the way out, so a stray Enter destroys nothing. -->
		<button type="button" class="link" data-autofocus onclick={onclose}>Cancel</button>
	</div>
</Modal>

<style>
	p {
		margin: 0 0 1rem;
		color: var(--text-2);
	}

	.destructive,
	.destructive:hover:not(:disabled) {
		background: var(--danger);
		border-color: var(--danger);
		color: var(--on-danger);
	}
</style>
