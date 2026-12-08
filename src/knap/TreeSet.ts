/**
 * A vault as one tree, made of several (ADR-0119 in the admin repository).
 *
 * The open tree (`tree`) holds everything that is not in a restricted
 * folder. Each restricted folder is a tree document of its own (`tree-…`),
 * and a device syncs only the ones its person may read. The bindings should
 * not have to know any of that, so this class answers exactly what a single
 * TreeDoc answers, over all of them:
 *
 * - reads are the union of every tree held here;
 * - a write goes to the tree whose folder holds the path: the deepest entry
 *   of the open tree's `mounts` map that this device holds, else the open
 *   tree (the server moves a stray note where it belongs);
 * - a path that leaves one tree is not reported gone straight away.
 *
 * The last one is the reason this class exists. When a folder is restricted
 * or opened again, the server moves its paths between trees, and each tree
 * is its own socket: the "removed from the open tree" and the "added to
 * tree-…" arrive separately, in either order, and the person's notes would
 * be deleted and written again on every device, with the trash filling up
 * in between. So a departure waits a moment (`SETTLE_MS`), and longer while
 * a tree this device may read is still on its way, and is reported only if
 * no tree holds that path with that id any more. A path that really left,
 * because the person was taken off the folder, goes once the wait is over.
 */

import {
	type AttachmentChange,
	type AttachmentEntry,
	normalize,
	type TreeChange,
	type TreeDoc,
	type VaultTree,
} from "./TreeDoc";

export type FolderLevel = "viewer" | "editor" | "manager";

/** How long a path that left one tree waits for another tree to claim it. */
export const SETTLE_MS = 2_000;
/** The longest it waits while a tree this device may read has not synced. */
export const SETTLE_MAX_MS = 30_000;

interface Mounted {
	tree: TreeDoc;
	level: FolderLevel;
	synced: boolean;
	stops: (() => void)[];
}

interface Departure<T> {
	value: T;
	since: number;
}

type Clock = {
	now: () => number;
	later: (run: () => void, ms: number) => unknown;
};

const realClock: Clock = {
	now: () => Date.now(),
	later: (run, ms) => void window.setTimeout(run, ms),
};

/** Strictly inside a folder; the vault's root holds nothing, as in TreeDoc. */
const isUnder = (path: string, folder: string): boolean => {
	const clean = normalize(folder);
	return clean !== "" && path.startsWith(`${clean}/`);
};

export class TreeSet implements VaultTree {
	private readonly mounted = new Map<string, Mounted>();
	private readonly noteWatchers = new Set<(change: TreeChange) => void>();
	private readonly attachmentWatchers = new Set<(change: AttachmentChange) => void>();
	/** What the watchers were told the vault holds, path -> id. */
	private reported: Map<string, string> | null = null;
	private reportedAttachments: Map<string, AttachmentEntry> | null = null;
	private readonly leavingNotes = new Map<string, Departure<string>>();
	private readonly leavingAttachments = new Map<string, Departure<AttachmentEntry>>();
	private flushQueued = false;
	private refreshing = false;

	constructor(
		readonly open: TreeDoc,
		private readonly clock: Clock = realClock,
	) {
		open.onChange((change) => this.onNotes(change));
		open.onAttachmentChange((change) => this.onAttachments(change));
	}

	// -- which trees -----------------------------------------------------------

	/** Hold a restricted folder's tree. `synced` resolves on its first sync. */
	mount(treeId: string, tree: TreeDoc, level: FolderLevel, synced: Promise<void>): void {
		if (this.mounted.has(treeId)) {
			this.setLevel(treeId, level);
			return;
		}
		const entry: Mounted = { tree, level, synced: false, stops: [] };
		entry.stops.push(tree.onChange((change) => this.onNotes(change)));
		entry.stops.push(tree.onAttachmentChange((change) => this.onAttachments(change)));
		this.mounted.set(treeId, entry);
		synced.then(
			() => {
				entry.synced = true;
				this.queueFlush(0);
			},
			() => undefined,
		);
	}

	/**
	 * Let go of a tree: the person was taken off its folder, or the folder is
	 * open again. Everything in it starts leaving; what turns up in another
	 * tree stays, the rest goes once the wait is over. Call before the
	 * document is destroyed: this reads what it held.
	 */
	unmount(treeId: string): void {
		const entry = this.mounted.get(treeId);
		if (!entry) return;
		for (const stop of entry.stops) stop();
		this.mounted.delete(treeId);
		const now = this.clock.now();
		for (const [path, docId] of entry.tree.entries()) {
			if (this.reported?.get(path) === docId) {
				this.leavingNotes.set(path, { value: docId, since: now });
			}
		}
		for (const [path, att] of entry.tree.attachments()) {
			if (this.reportedAttachments?.get(path)?.hash === att.hash) {
				this.leavingAttachments.set(path, { value: att, since: now });
			}
		}
		this.queueFlush(SETTLE_MS);
	}

	/** A held folder's level changed: a viewer made editor, or back. */
	setLevel(treeId: string, level: FolderLevel): void {
		const entry = this.mounted.get(treeId);
		if (entry) entry.level = level;
	}

	/** The restricted trees held now, id -> level. */
	held(): Map<string, FolderLevel> {
		return new Map([...this.mounted].map(([id, m]) => [id, m.level]));
	}

	/** While the list of folders is being asked for, nothing is reported gone. */
	setRefreshing(on: boolean): void {
		this.refreshing = on;
		if (!on) this.queueFlush(0);
	}

	/** The restricted folder a path is in, if any: its id and path. */
	folderOf(path: string): { id: string; path: string } | undefined {
		const clean = normalize(path);
		let best: { id: string; path: string } | undefined;
		for (const [folder, id] of this.open.mounts()) {
			if (clean === folder || clean.startsWith(`${folder}/`)) {
				if (!best || folder.length > best.path.length) best = { id, path: folder };
			}
		}
		return best;
	}

	/** This person's level in the folder a path is in; undefined when open. */
	levelFor(path: string): FolderLevel | undefined {
		const folder = this.folderOf(path);
		return folder ? this.mounted.get(folder.id)?.level : undefined;
	}

	/**
	 * Changes as one transaction where they share a tree. Across trees there
	 * is no such thing; each tree's half still lands whole.
	 */
	transact(run: () => void): void {
		this.open.doc.transact(run);
	}

	/**
	 * Whether this device may change what is at a path. Not in a viewer's
	 * folder, and not in a restricted folder this device does not hold: the
	 * server drops the one write and puts the other in a tree this person
	 * cannot read, which deletes it here. While the folder list is being
	 * asked for, a folder not yet held is given the benefit of the doubt,
	 * since it is most likely one being added.
	 */
	readOnly(path: string): boolean {
		const folder = this.folderOf(path);
		if (!folder) return false;
		const held = this.mounted.get(folder.id);
		if (held) return held.level === "viewer";
		return !this.refreshing;
	}

	private refuse(path: string): Error {
		return new Error(`${path} is in a folder this device may not change.`);
	}

	private trees(): TreeDoc[] {
		return [this.open, ...[...this.mounted.values()].map((m) => m.tree)];
	}

	/** Where a new path is written. */
	private treeFor(path: string): TreeDoc {
		const folder = this.folderOf(path);
		return (folder && this.mounted.get(folder.id)?.tree) || this.open;
	}

	private holderOf(path: string): TreeDoc | undefined {
		return this.trees().find((tree) => tree.docIdFor(path) !== undefined);
	}

	private attachmentHolderOf(path: string): TreeDoc | undefined {
		return this.trees().find((tree) => tree.attachmentFor(path) !== undefined);
	}

	// -- notes -----------------------------------------------------------------

	hashFor(docId: string): string | undefined {
		for (const tree of this.trees()) {
			const hash = tree.hashFor(docId);
			if (hash !== undefined) return hash;
		}
		return undefined;
	}

	entries(): Map<string, string> {
		const all = new Map<string, string>();
		for (const tree of this.trees()) {
			for (const [path, docId] of tree.entries()) all.set(path, docId);
		}
		return all;
	}

	docIdFor(path: string): string | undefined {
		return this.holderOf(path)?.docIdFor(path);
	}

	pathFor(docId: string): string | undefined {
		for (const tree of this.trees()) {
			const path = tree.pathFor(docId);
			if (path !== undefined) return path;
		}
		return undefined;
	}

	ensureNote(path: string): string {
		const known = this.docIdFor(path);
		if (known !== undefined) return known;
		if (this.readOnly(path)) throw this.refuse(path);
		return this.treeFor(path).ensureNote(path);
	}

	move(from: string, to: string): string {
		const source = this.holderOf(from);
		if (!source) throw new Error(`No note at ${from} to move.`);
		if (this.readOnly(from)) throw this.refuse(from);
		if (this.readOnly(to)) throw this.refuse(to);
		const target = this.treeFor(to);
		if (source === target) return source.move(from, to);
		const docId = source.docIdFor(from) as string;
		target.adopt(to, docId);
		source.remove(from);
		return docId;
	}

	remove(path: string): boolean {
		if (this.readOnly(path)) return false;
		return this.holderOf(path)?.remove(path) ?? false;
	}

	/** Everything under a folder that this device may change; the rest stays. */
	removeUnder(folder: string): string[] {
		const out: string[] = [];
		for (const tree of this.trees()) {
			const under = [...tree.entries()].filter(([p]) => isUnder(p, folder) && !this.readOnly(p));
			tree.transact(() => {
				for (const [path, docId] of under) if (tree.remove(path)) out.push(docId);
			});
		}
		return out;
	}

	onChange(callback: (change: TreeChange) => void): () => void {
		if (!this.reported) this.reported = this.entries();
		this.noteWatchers.add(callback);
		return () => this.noteWatchers.delete(callback);
	}

	private onNotes(change: TreeChange): void {
		if (!this.reported) return;
		const out: TreeChange = { added: new Map(), removed: new Map() };
		const readded = new Set(change.added.values());
		for (const [path, docId] of change.added) {
			const leaving = this.leavingNotes.get(path);
			if (leaving?.value === docId) this.leavingNotes.delete(path);
			const before = this.reported.get(path);
			if (before === docId) continue; // the other half of a move between trees
			this.reported.set(path, docId);
			out.added.set(path, docId);
			if (before !== undefined) out.removed.set(path, before);
		}
		for (const [path, docId] of change.removed) {
			if (change.added.has(path)) continue; // handled above
			if (readded.has(docId)) {
				// A rename inside one tree: both halves now, as a TreeDoc says it.
				if (this.reported.get(path) === docId) {
					this.reported.delete(path);
					out.removed.set(path, docId);
				}
				continue;
			}
			this.leavingNotes.set(path, { value: docId, since: this.clock.now() });
			this.queueFlush(SETTLE_MS);
		}
		this.tell(out);
	}

	private tell(change: TreeChange): void {
		if (change.added.size === 0 && change.removed.size === 0) return;
		for (const watcher of [...this.noteWatchers]) watcher(change);
	}

	// -- attachments -----------------------------------------------------------

	attachments(): Map<string, AttachmentEntry> {
		const all = new Map<string, AttachmentEntry>();
		for (const tree of this.trees()) {
			for (const [path, entry] of tree.attachments()) all.set(path, entry);
		}
		return all;
	}

	attachmentFor(path: string): AttachmentEntry | undefined {
		return this.attachmentHolderOf(path)?.attachmentFor(path);
	}

	setAttachment(path: string, entry: AttachmentEntry): void {
		if (this.readOnly(path)) throw this.refuse(path);
		const target = this.treeFor(path);
		const holder = this.attachmentHolderOf(path);
		if (holder && holder !== target) holder.removeAttachment(path);
		target.setAttachment(path, entry);
	}

	removeAttachment(path: string): boolean {
		if (this.readOnly(path)) return false;
		return this.attachmentHolderOf(path)?.removeAttachment(path) ?? false;
	}

	moveAttachment(from: string, to: string): AttachmentEntry {
		const source = this.attachmentHolderOf(from);
		if (!source) throw new Error(`No attachment at ${from} to move.`);
		if (this.readOnly(from)) throw this.refuse(from);
		if (this.readOnly(to)) throw this.refuse(to);
		const target = this.treeFor(to);
		if (source === target) return source.moveAttachment(from, to);
		const entry = source.attachmentFor(from) as AttachmentEntry;
		target.setAttachment(to, entry);
		source.removeAttachment(from);
		return entry;
	}

	removeAttachmentsUnder(folder: string): string[] {
		const out: string[] = [];
		for (const tree of this.trees()) {
			const under = [...tree.attachments().keys()].filter(
				(p) => isUnder(p, folder) && !this.readOnly(p),
			);
			tree.transact(() => {
				for (const path of under) if (tree.removeAttachment(path)) out.push(path);
			});
		}
		return out;
	}

	onAttachmentChange(callback: (change: AttachmentChange) => void): () => void {
		if (!this.reportedAttachments) this.reportedAttachments = this.attachments();
		this.attachmentWatchers.add(callback);
		return () => this.attachmentWatchers.delete(callback);
	}

	private onAttachments(change: AttachmentChange): void {
		if (!this.reportedAttachments) return;
		const out: AttachmentChange = { added: new Map(), removed: new Map() };
		for (const [path, entry] of change.added) {
			const leaving = this.leavingAttachments.get(path);
			if (leaving?.value.hash === entry.hash) this.leavingAttachments.delete(path);
			const before = this.reportedAttachments.get(path);
			if (before?.hash === entry.hash) continue;
			this.reportedAttachments.set(path, entry);
			out.added.set(path, entry);
			if (before) out.removed.set(path, before);
		}
		for (const [path, entry] of change.removed) {
			if (change.added.has(path)) continue;
			this.leavingAttachments.set(path, { value: entry, since: this.clock.now() });
			this.queueFlush(SETTLE_MS);
		}
		if (out.added.size || out.removed.size) {
			for (const watcher of [...this.attachmentWatchers]) watcher(out);
		}
	}

	// -- departures ------------------------------------------------------------

	/** A tree this device may read is still on its way, or the list is. */
	private waiting(): boolean {
		return this.refreshing || [...this.mounted.values()].some((m) => !m.synced);
	}

	private queueFlush(ms: number): void {
		if (this.flushQueued) return;
		this.flushQueued = true;
		this.clock.later(() => {
			this.flushQueued = false;
			this.flush();
		}, ms);
	}

	/** Report what has really left, keep waiting for the rest. */
	flush(): void {
		const now = this.clock.now();
		const waiting = this.waiting();
		const notes: TreeChange = { added: new Map(), removed: new Map() };
		for (const [path, { value: docId, since }] of this.leavingNotes) {
			if (this.docIdFor(path) === docId) {
				this.leavingNotes.delete(path); // moved to another tree, same place
				continue;
			}
			const age = now - since;
			if (age < SETTLE_MS || (waiting && age < SETTLE_MAX_MS)) continue;
			this.leavingNotes.delete(path);
			if (this.reported?.get(path) === docId) {
				this.reported.delete(path);
				notes.removed.set(path, docId);
			}
		}
		const attachments: AttachmentChange = { added: new Map(), removed: new Map() };
		for (const [path, { value: entry, since }] of this.leavingAttachments) {
			if (this.attachmentFor(path)?.hash === entry.hash) {
				this.leavingAttachments.delete(path);
				continue;
			}
			const age = now - since;
			if (age < SETTLE_MS || (waiting && age < SETTLE_MAX_MS)) continue;
			this.leavingAttachments.delete(path);
			if (this.reportedAttachments?.get(path)?.hash === entry.hash) {
				this.reportedAttachments.delete(path);
				attachments.removed.set(path, entry);
			}
		}
		this.tell(notes);
		if (attachments.removed.size) {
			for (const watcher of [...this.attachmentWatchers]) watcher(attachments);
		}
		if (this.leavingNotes.size || this.leavingAttachments.size) {
			this.queueFlush(SETTLE_MS);
		}
	}
}
