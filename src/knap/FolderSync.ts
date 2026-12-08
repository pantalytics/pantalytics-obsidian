/**
 * Which restricted folders this device syncs (ADR-0118, ADR-0119 in the
 * admin repository).
 *
 * The open tree's `mounts` map says which restricted folders exist; only the
 * server says which of them this person may read, so this asks it
 * (`/api/vaults/{id}/folders`) and holds exactly those trees. It asks again
 * when the mounts change (a folder restricted or opened), when the server
 * takes a folder away (4404), and once a minute for the change nobody here
 * can see: somebody putting this person on a folder.
 *
 * While it asks, the tree reports nothing as gone: a folder that moved into
 * its own tree would otherwise look deleted for the length of one request.
 */

import type { FolderList, KnapServer, RestrictedFolder } from "./KnapServer";
import type { KnapVaultClient } from "./KnapVaultClient";
import { normalize } from "./TreeDoc";

/** How often to ask whether this person was put on a folder. */
export const FOLDER_REFRESH_MS = 60_000;
/** A burst of mounts changes is asked about once. */
const MOUNTS_DEBOUNCE_MS = 500;

export class FolderSync {
	private list: FolderList = { enabled: false, can_restrict: false, folders: [] };
	private stops: (() => void)[] = [];
	private timer: number | null = null;
	private debounce: number | null = null;
	private running: Promise<void> | null = null;
	/** A second ask, queued behind the running one: what a caller after a write waits for. */
	private queued: Promise<void> | null = null;
	private stopped = false;
	private listeners: (() => void)[] = [];

	constructor(
		private readonly server: KnapServer,
		private readonly client: KnapVaultClient,
		private readonly token: string,
		private readonly vaultId: string,
	) {}

	/** Ask once, hold what may be read, and keep asking. */
	async start(): Promise<void> {
		await this.refresh();
		if (this.stopped) return;
		const tree = this.client.tree();
		this.stops.push(tree.open.onMountsChange(() => this.soon()));
		this.stops.push(this.client.onFolderLost(() => this.soon()));
		this.timer = window.setInterval(() => void this.refresh(), FOLDER_REFRESH_MS);
	}

	stop(): void {
		this.stopped = true;
		for (const stop of this.stops) stop();
		this.stops = [];
		if (this.timer) window.clearInterval(this.timer);
		if (this.debounce) window.clearTimeout(this.debounce);
		this.timer = null;
		this.debounce = null;
	}

	/** The last answer: for the Share dialog and the lock in the file explorer. */
	current(): FolderList {
		return this.list;
	}

	/** The restricted folder a path is in, deepest first, if any. */
	folderAt(path: string): RestrictedFolder | undefined {
		const clean = normalize(path);
		let best: RestrictedFolder | undefined;
		for (const folder of this.list.folders) {
			if (clean === folder.path || clean.startsWith(`${folder.path}/`)) {
				if (!best || folder.path.length > best.path.length) best = folder;
			}
		}
		return best;
	}

	/** Told after every answer, so a screen showing folders can redraw. */
	onChange(listener: () => void): () => void {
		this.listeners.push(listener);
		return () => {
			this.listeners = this.listeners.filter((l) => l !== listener);
		};
	}

	private soon(): void {
		// Until it is asked, a folder that just appeared is not yet "one this
		// device may not change" (TreeSet.readOnly).
		this.client.tree().setRefreshing(true);
		if (this.debounce) window.clearTimeout(this.debounce);
		this.debounce = window.setTimeout(() => {
			this.debounce = null;
			void this.refresh();
		}, MOUNTS_DEBOUNCE_MS);
	}

	/**
	 * Ask the server, and hold exactly the trees it says may be read. While
	 * one ask is out, a second is queued behind it rather than answered by
	 * it: the caller may have just changed something the first cannot know.
	 */
	refresh(): Promise<void> {
		if (!this.running) {
			this.running = this.ask().finally(() => {
				this.running = null;
			});
			return this.running;
		}
		this.queued ??= this.running.then(() => {
			this.queued = null;
			return this.stopped ? undefined : this.refresh();
		});
		return this.queued;
	}

	private async ask(): Promise<void> {
		if (this.stopped) return;
		const tree = this.client.tree();
		tree.setRefreshing(true);
		try {
			let list: FolderList;
			try {
				list = await this.server.folders(this.token, this.vaultId);
			} catch {
				// Unanswered: keep what is held. The next minute asks again,
				// and nothing was reported gone while this one was out.
				return;
			}
			if (this.stopped) return;
			this.list = list;
			// Off, or a server that does not answer this yet (a deploy rolling
			// back): what is held stays held. Only a list that leaves a folder
			// out takes it off this device; the server's 4404 does the rest.
			if (!list.enabled) return;
			this.client.forgetRefusedNotes();
			const readable = new Map(
				list.folders
					.filter((f) => f.can_read && f.mine !== null)
					.map((f) => [f.id, f.mine as NonNullable<RestrictedFolder["mine"]>]),
			);
			for (const [id, level] of readable) this.client.mountFolder(id, level);
			for (const id of tree.held().keys()) {
				if (!readable.has(id)) this.client.unmountFolder(id);
			}
		} finally {
			tree.setRefreshing(false);
			for (const listener of [...this.listeners]) listener();
		}
	}
}
