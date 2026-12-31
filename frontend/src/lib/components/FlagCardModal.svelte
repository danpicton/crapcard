<script lang="ts">
	import Modal from '$lib/components/Modal.svelte';

	/**
	 * The one dialog behind both "flag this card" and "suspend this card".
	 *
	 * The two actions are siblings: a flag can suspend in the same breath, a
	 * suspension can leave a flag explaining itself. One component keeps the
	 * pairing symmetrical, and keeps the reason box — the note to your future
	 * self, read back in the flagged-cards view — in a single place.
	 */
	interface Props {
		/** Which action the user reached for; the other rides along optionally. */
		mode: 'flag' | 'suspend';
		/** False when the card is already in the other state: doing it again
		 * could only overwrite the reason it carries. */
		offerOther?: boolean;
		onconfirm: (choice: { flag: boolean; reason: string; suspend: boolean }) => void;
		onclose: () => void;
	}

	let { mode, offerOther = true, onconfirm, onclose }: Props = $props();

	let reason = $state('');
	// In flag mode the extra is suspension; in suspend mode it is the flag.
	let alsoOther = $state(false);

	// The reason belongs to the action the dialog is for; the "also" action
	// rides along without one.
	function confirm(event: SubmitEvent) {
		event.preventDefault();
		onconfirm({
			flag: mode === 'flag' || alsoOther,
			reason: reason.trim(),
			suspend: mode === 'suspend' || alsoOther,
		});
	}
</script>

<Modal title={mode === 'flag' ? 'Flag card' : 'Suspend card'} {onclose}>
	<form onsubmit={confirm}>
		<label class="field">
			<span>Reason</span>
			<textarea
				data-autofocus
				bind:value={reason}
				rows="3"
				maxlength="2000"
				placeholder="optional"
			></textarea>
		</label>

		{#if offerOther}
			<label class="checkbox">
				<input type="checkbox" bind:checked={alsoOther} />
				{mode === 'flag' ? 'Also suspend' : 'Also flag'}
			</label>
		{/if}

		<div class="actions">
			<button type="submit" class="primary">
				{#if mode === 'flag'}
					{alsoOther ? 'Flag & suspend' : 'Flag'}
				{:else}
					{alsoOther ? 'Suspend & flag' : 'Suspend'}
				{/if}
			</button>
			<button type="button" class="link" onclick={onclose}>Cancel</button>
		</div>
	</form>
</Modal>

<style>
	textarea {
		resize: vertical;
	}

	.checkbox {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.875rem;
	}
</style>
