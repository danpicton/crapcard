<script lang="ts">
	import Modal from '$lib/components/Modal.svelte';

	/** Asks for a whole number between 1 and max: days to bury, cards to add. */
	interface Props {
		title: string;
		label: string;
		value: number;
		max: number;
		action: string;
		onconfirm: (count: number) => void;
		onclose: () => void;
	}

	let { title, label, value, max, action, onconfirm, onclose }: Props = $props();

	// svelte-ignore state_referenced_locally
	let count = $state<number | null>(value);

	const valid = $derived(
		count !== null && Number.isInteger(count) && count >= 1 && count <= max,
	);

	function confirm(event: SubmitEvent) {
		event.preventDefault();
		if (valid && count !== null) onconfirm(count);
	}

	/** Selected on focus, so typing replaces the suggestion. */
	function select(event: FocusEvent) {
		(event.currentTarget as HTMLInputElement).select();
	}
</script>

<Modal {title} width="20rem" {onclose}>
	<form onsubmit={confirm}>
		<label class="field">
			<span>{label}</span>
			<input
				type="number"
				min="1"
				{max}
				step="1"
				required
				inputmode="numeric"
				data-autofocus
				bind:value={count}
				onfocus={select}
			/>
		</label>
		<div class="actions">
			<button type="submit" class="primary">{action}</button>
			<button type="button" class="link" onclick={onclose}>Cancel</button>
		</div>
	</form>
</Modal>
