/**
 * The sign-in orchestration: browser out, deep link in, token settled.
 * The server half is a fake; the whole chain runs for real in
 * knap-mcp-admin's cross-repo spike.
 */

import { createHash } from "crypto";

import { KnapServer } from "../../src/knap/KnapServer";
import { SIGNIN_ACTION, SignInFlow } from "../../src/knap/SignInFlow";

function serverWhereCode(valid: string): KnapServer {
	return new KnapServer("https://knap.test", async (url, init) => {
		if (url.includes("/auth/plugin/exchange")) {
			const body = JSON.parse(String(init?.body));
			return body.code === valid
				? new Response(JSON.stringify({ token: "knap_tok" }), { status: 200 })
				: new Response("{}", { status: 400 });
		}
		return new Response("", { status: 404 });
	});
}

/** Long enough for the proof the flow makes ahead of the click. */
const settled = () => new Promise((done) => setTimeout(done, 20));

describe("SignInFlow", () => {
	it("comes back on the plugin's own id", () => {
		expect(SIGNIN_ACTION).toBe("pantalytics/signin");
	});

	it("opens the browser, takes the deep link, and lands the token", async () => {
		const flow = new SignInFlow(serverWhereCode("c-1"), "Laptop");
		await settled();
		const opened: string[] = [];

		const tokenPromise = flow.begin((url) => opened.push(url));
		expect(opened).toHaveLength(1);
		expect(opened[0]).toMatch(
			/^https:\/\/knap\.test\/auth\/plugin\/start\?plugin=pantalytics&challenge=[A-Za-z0-9_-]{43}$/,
		);

		expect(flow.handleDeepLink({ code: "c-1" })).toBe(true);
		expect(await tokenPromise).toBe("knap_tok");
	});

	it("a stray deep link with nobody waiting is refused, not crashed on", () => {
		const flow = new SignInFlow(serverWhereCode("c-1"), "Laptop");
		expect(flow.handleDeepLink({ code: "c-1" })).toBe(false);
	});

	it("a rejected code fails the flow with the server's words", async () => {
		const flow = new SignInFlow(serverWhereCode("goed"), "Laptop");
		await settled();
		const promise = flow.begin(() => undefined);
		flow.handleDeepLink({ code: "opnieuw-gebruikt" });
		await expect(promise).rejects.toThrow(/already used or has expired/);
	});

	it("a second sign-in replaces the first instead of stacking", async () => {
		const flow = new SignInFlow(serverWhereCode("c-2"), "Laptop");
		await settled();
		const first = expect(flow.begin(() => undefined)).rejects.toThrow(/newer sign-in/);
		const second = flow.begin(() => undefined);
		await settled();

		await first;
		flow.handleDeepLink({ code: "c-2" });
		expect(await second).toBe("knap_tok");
	});

	it("a deep link without a code fails cleanly", async () => {
		const flow = new SignInFlow(serverWhereCode("c-3"), "Laptop");
		await settled();
		const promise = flow.begin(() => undefined);
		flow.handleDeepLink({});
		await expect(promise).rejects.toThrow(/Sign-in failed/);
	});
});

describe("a deep link nobody is waiting for", () => {
	it("says so rather than dropping the code in silence", () => {
		const flow = new SignInFlow(serverWhereCode("c-1"), "Laptop");
		// Nothing started here: no begin(), so nothing is pending.
		expect(flow.handleDeepLink({ code: "c-1" })).toBe(false);
	});

	it("feeds a flow that did start here", async () => {
		const flow = new SignInFlow(serverWhereCode("c-1"), "Laptop");
		await settled();
		const waiting = flow.begin(() => {});
		expect(flow.handleDeepLink({ code: "c-1" })).toBe(true);
		await expect(waiting).resolves.toBe("knap_tok");
	});
});

describe("the code only works for the plugin that started", () => {
	function recording() {
		const verifiers: string[] = [];
		const server = new KnapServer("https://knap.test", async (_url, init) => {
			verifiers.push(JSON.parse(String(init?.body)).verifier);
			return new Response(JSON.stringify({ token: "knap_tok" }), { status: 200 });
		});
		return { server, verifiers };
	}
	const challengeOf = (url: string) => new URL(url).searchParams.get("challenge");
	const s256 = (text: string) => createHash("sha256").update(text).digest("base64url");

	it("redeems with the verifier behind the challenge it opened with", async () => {
		const { server, verifiers } = recording();
		const flow = new SignInFlow(server, "Laptop");
		await settled();
		const opened: string[] = [];
		for (const code of ["c-1", "c-2"]) {
			const token = flow.begin((url) => opened.push(url));
			flow.handleDeepLink({ code });
			await token;
			await settled();
		}
		expect(verifiers.map(s256)).toEqual(opened.map(challengeOf));
		expect(verifiers[0]).not.toBe(verifiers[1]);
		expect(opened[0]).not.toContain(verifiers[0]);
	});

	it("still opens when pressed before the proof was ready", async () => {
		const { server, verifiers } = recording();
		const flow = new SignInFlow(server, "Laptop");
		const opened: string[] = [];
		const token = flow.begin((url) => opened.push(url));
		expect(opened).toEqual([]);
		await settled();
		flow.handleDeepLink({ code: "c-1" });
		await expect(token).resolves.toBe("knap_tok");
		expect(s256(verifiers[0])).toBe(challengeOf(opened[0]));
	});

	it("opens nothing when it was cancelled before the proof was ready", async () => {
		const flow = new SignInFlow(recording().server, "Laptop");
		const opened: string[] = [];
		const token = flow.begin((url) => opened.push(url));
		flow.cancel(new Error("signed out"));
		await expect(token).rejects.toThrow(/stopped/);
		expect(opened).toEqual([]);
	});
});
