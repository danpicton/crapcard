import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		sveltekit({
			preprocess: vitePreprocess(),
			alias: { $lib: 'src/lib' },
			// The whole app is served by the Go binary from an embedded copy of
			// this build, so it is prerendered to static files with a SPA
			// fallback for client-side routes.
			adapter: adapter({ fallback: 'index.html', strict: false }),
		}),
	],
	server: {
		// The dev server proxies the API to the Go backend so cookies and
		// fetches behave exactly as they do in the built app.
		proxy: {
			'/api': 'http://localhost:8080',
		},
	},
});
