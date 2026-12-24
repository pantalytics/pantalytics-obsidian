/**
 * The sign-in, from the plugin's side: open a browser, catch a deep link,
 * trade the code, hold a token.
 *
 * The server does the OAuth (it is the client at the issuer); what comes
 * back through `obsidian://pantalytics/signin` is a one-time handoff
 * code, never a credential, because a deep-link URL survives in browser
 * history. The exchange for the real token happens over TLS, exactly once.
 *
 * The code only works for the plugin that started the sign-in: it keeps a
 * verifier and sends its hash along (`signInProof.ts`).
 *
 * The action carries the plugin's id, and the server sends the deep link
 * back to the id the sign-in started from (ADR-0103).
 */

import { PLUGIN_ID } from "../pluginId";
import type { KnapServer } from "./KnapServer";
import { newSignInProof, type SignInProof } from "./signInProof";

/** Registered with registerObsidianProtocolHandler at plugin load. */
export const SIGNIN_ACTION = `${PLUGIN_ID}/signin`;

/** How long a person gets to finish signing in before the flow gives up. */
const SIGNIN_TIMEOUT_MS = 10 * 60 * 1000;

type OpenUrl = (url: string) => void;

interface Pending {
	resolve: (token: string) => void;
	reject: (error: Error) => void;
	timer: number;
	verifier: string;
}

export class SignInFlow {
	private pending: Pending | null = null;
	private attempt = 0;
	/**
	 * Made ahead of the click. Hashing is asynchronous, and a phone may
	 * refuse to open a browser that is not opened in the click itself.
	 */
	private ready: SignInProof | null = null;

	constructor(
		private readonly server: KnapServer,
		private readonly deviceName: string,
	) {
		this.prepare();
	}

	private prepare(): void {
		newSignInProof().then(
			(proof) => {
				this.ready = proof;
			},
			() => {
				// begin() makes one itself, and says so when that fails too.
			},
		);
	}

	/**
	 * Start the flow: open the browser, and settle when the deep link comes
	 * back and the exchange lands. One flow at a time; a second click
	 * restarts rather than stacking.
	 */
	begin(openUrl: OpenUrl): Promise<string> {
		this.cancel(new Error("A newer sign-in replaced this one."));
		const attempt = this.attempt;
		const proof = this.ready;
		if (proof) {
			this.ready = null;
			this.prepare();
			return this.open(openUrl, proof);
		}
		return newSignInProof().then((made) => {
			if (attempt !== this.attempt) {
				throw new Error("This sign-in was stopped. Try again.");
			}
			return this.open(openUrl, made);
		});
	}

	private open(openUrl: OpenUrl, proof: SignInProof): Promise<string> {
		openUrl(this.server.signInUrl(proof.challenge));
		return new Promise<string>((resolve, reject) => {
			const timer = window.setTimeout(() => {
				this.pending = null;
				reject(new Error("The sign-in took too long. Try again."));
			}, SIGNIN_TIMEOUT_MS);
			this.pending = { resolve, reject, timer, verifier: proof.verifier };
		});
	}

	/**
	 * The protocol handler's half. Returns true when the callback fed a
	 * waiting flow, so a stray link is telling from a real one.
	 */
	handleDeepLink(params: Record<string, string>): boolean {
		const pending = this.pending;
		if (!pending) return false;
		this.pending = null;
		window.clearTimeout(pending.timer);

		const code = params.code ?? "";
		if (!code) {
			pending.reject(new Error("Sign-in failed. Try again."));
			return true;
		}
		this.server
			.exchange(code, this.deviceName, pending.verifier)
			.then((token) => pending.resolve(token))
			.catch((error: Error) => pending.reject(error));
		return true;
	}

	cancel(reason: Error): void {
		this.attempt += 1;
		const pending = this.pending;
		if (!pending) return;
		this.pending = null;
		window.clearTimeout(pending.timer);
		pending.reject(reason);
	}
}
