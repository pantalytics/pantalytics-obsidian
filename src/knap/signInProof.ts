/**
 * What ties a sign-in to the plugin that started it (PKCE, RFC 7636).
 *
 * The verifier stays here; only its SHA-256, the challenge, travels through
 * the browser. The server redeems the code for the verifier that fits it.
 */
export interface SignInProof {
	verifier: string;
	challenge: string;
}

function base64url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

export async function newSignInProof(): Promise<SignInProof> {
	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	return { verifier, challenge: base64url(new Uint8Array(digest)) };
}
