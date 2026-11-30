/**
 * Starting a linked vault when Obsidian opens, and what to say when that fails.
 *
 * An update unloads the running plugin while its start may still be under
 * way. Stopping it makes that start fail, and it used to say so: every update
 * on a phone ended in an error about the vault (seen 2026-11-30). A start
 * that ends because the plugin stopped is not a failure, so it says nothing.
 * A real failure is always sent as a fault, and only shown while the plugin
 * still runs.
 */

/** The message for a start that failed. Brand rules: what happened, then what to do. */
export const START_FAILED = "Sync could not start. Go to Settings → Pantalytics and choose Try again.";

export interface StartOnLoad {
	start(): Promise<void>;
	/** True once the plugin has been unloaded. */
	unloaded(): boolean;
	notify(message: string): void;
	fault(error: unknown): void;
}

export async function startOnLoad(run: StartOnLoad): Promise<void> {
	try {
		await run.start();
	} catch (error) {
		if (run.unloaded()) return;
		run.fault(error);
		run.notify(START_FAILED);
	}
}
