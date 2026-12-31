<script lang="ts">
	import { goto } from '$app/navigation';
	import { auth } from '$lib/stores/auth.svelte';

	let username = $state('');
	let password = $state('');
	let error = $state<string | null>(null);
	let busy = $state(false);

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		error = null;
		try {
			await auth.setup(username, password);
			await goto('/');
		} catch (err) {
			error = err instanceof Error ? err.message : 'could not complete setup';
		} finally {
			busy = false;
		}
	}
</script>

<form class="auth" onsubmit={submit}>
	<h1 class="page-title">Create your account</h1>
	<p class="muted small">
		This is a fresh instance. The first account you make is the administrator.
	</p>

	{#if error}<p class="error">{error}</p>{/if}

	<label>
		Username
		<input bind:value={username} autocomplete="username" required />
	</label>
	<label>
		Password
		<input type="password" bind:value={password} autocomplete="new-password" required />
	</label>

	<button type="submit" class="primary" disabled={busy}>
		{busy ? 'Creating…' : 'Create account'}
	</button>
</form>

<style>
	.auth {
		max-width: 20rem;
		margin: 3rem auto;
		display: flex;
		flex-direction: column;
		gap: 0.875rem;
	}

	label {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: 0.8125rem;
		color: var(--text-2);
	}

	p {
		margin: 0;
	}
</style>
