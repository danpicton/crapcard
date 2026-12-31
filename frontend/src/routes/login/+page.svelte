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
			await auth.login(username, password);
			await goto('/');
		} catch (err) {
			error = err instanceof Error ? err.message : 'could not sign in';
		} finally {
			busy = false;
		}
	}
</script>

<form class="auth" onsubmit={submit}>
	<h1 class="page-title">Sign in</h1>

	{#if error}<p class="error">{error}</p>{/if}

	<label>
		Username
		<input bind:value={username} autocomplete="username" required />
	</label>
	<label>
		Password
		<input type="password" bind:value={password} autocomplete="current-password" required />
	</label>

	<button type="submit" class="primary" disabled={busy}>
		{busy ? 'Signing in…' : 'Sign in'}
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
