import { api, ApiError, isNetworkFailure, type User } from '$lib/api';

// Who was signed in on this device last, so the app opens offline as them
// rather than on a sign-in form that cannot work.
const USER_KEY = 'crapcard-user';

function remember(user: User | null) {
	try {
		if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
		else localStorage.removeItem(USER_KEY);
	} catch {
		// Storage unavailable: offline starts degrade, nothing else does.
	}
}

function remembered(): User | null {
	try {
		const user = JSON.parse(localStorage.getItem(USER_KEY) ?? 'null') as User | null;
		return user && typeof user.username === 'string' ? user : null;
	} catch {
		return null;
	}
}

/**
 * Who is signed in.
 *
 * `ready` distinguishes "we have not asked yet" from "asked, nobody is signed
 * in" — without it the app flashes the login screen on every reload before
 * the session check comes back.
 */
function createAuthStore() {
	let user = $state<User | null>(null);
	let ready = $state(false);
	let error = $state<string | null>(null);

	return {
		get user() {
			return user;
		},
		get ready() {
			return ready;
		},
		get error() {
			return error;
		},
		get signedIn() {
			return user !== null;
		},

		/** Ask the server who we are. A 401 simply means nobody; no server at
		 * all means whoever it was last time — the cookie is still theirs. */
		async refresh() {
			error = null;
			try {
				user = await api.me();
				remember(user);
			} catch (err) {
				user = isNetworkFailure(err) ? remembered() : null;
				if (err instanceof ApiError && err.unauthorized) remember(null);
				// Not being logged in is the normal first visit, not a failure
				// worth showing the user.
				if (!(err instanceof ApiError && err.unauthorized)) {
					error = err instanceof Error ? err.message : 'could not check your session';
				}
			} finally {
				ready = true;
			}
		},

		async login(username: string, password: string) {
			await api.login(username, password);
			user = await api.me();
			remember(user);
			ready = true;
		},

		async setup(username: string, password: string) {
			await api.setup(username, password);
			await api.login(username, password);
			user = await api.me();
			remember(user);
			ready = true;
		},

		async logout() {
			try {
				await api.logout();
			} catch {
				// The cookie may already be gone, or the network may be down.
				// Either way the user asked to sign out, so honour it locally
				// rather than leaving a stale user on screen.
			}
			user = null;
			remember(null);
			ready = true;
		},

		/** Test seam: forget everything. */
		reset() {
			remember(null);
			user = null;
			ready = false;
			error = null;
		},
	};
}

export const auth = createAuthStore();
