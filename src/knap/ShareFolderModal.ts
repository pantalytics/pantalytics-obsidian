/**
 * Share a folder from Obsidian (ADR-0120 in the admin repository).
 *
 * The same rows the panel writes: who is on a restricted folder and at which
 * level, restrict a folder that is open to everyone, open one again. The
 * server checks every write; this screen only leaves out what it already
 * knows would be refused.
 */

import { type App, Modal } from "obsidian";
import type { FolderList, FolderPerson, RestrictedFolder } from "./KnapServer";

export type Level = FolderPerson["level"];

const LEVEL_WORDS: Record<Level, string> = {
	viewer: "Can view",
	editor: "Can edit",
	manager: "Can manage",
};

export interface ShareActions {
	/** The folders as the server last said, asked again before drawing. */
	refresh(): Promise<FolderList>;
	restrict(path: string): Promise<void>;
	setPerson(folderId: string, subject: string, level: Level | null): Promise<void>;
	open(folderId: string): Promise<void>;
}

/** The restricted folder this path is, or the one it sits in. */
export function folderFor(list: FolderList, path: string): RestrictedFolder | undefined {
	let best: RestrictedFolder | undefined;
	for (const f of list.folders) {
		if (path === f.path || path.startsWith(`${f.path}/`)) {
			if (!best || f.path.length > best.path.length) best = f;
		}
	}
	return best;
}

export class ShareFolderModal extends Modal {
	private busy = false;
	private error = "";
	private list: FolderList | null = null;

	constructor(
		app: App,
		private readonly path: string,
		private readonly actions: ShareActions,
	) {
		super(app);
	}

	onOpen(): void {
		this.setTitle(this.path);
		this.contentEl.addClass("knap-share");
		this.contentEl.createDiv({ cls: "knap-share-note", text: "Loading..." });
		void this.load();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private async load(): Promise<void> {
		try {
			this.list = await this.actions.refresh();
			this.error = "";
		} catch (error) {
			this.error = (error as Error).message;
		}
		this.draw();
	}

	private draw(): void {
		const el = this.contentEl;
		el.empty();
		if (this.error) el.createDiv({ cls: "knap-share-error", text: this.error });
		const list = this.list;
		if (!list) return;
		if (!list.enabled) {
			el.createDiv({ cls: "knap-share-note", text: "Restricted folders are not on for this vault yet." });
			return;
		}
		const folder = folderFor(list, this.path);
		if (!folder) return this.drawOpen(list);
		if (folder.path !== this.path) {
			el.createDiv({
				cls: "knap-share-note",
				text: `This folder is inside ${folder.path}, and shared the way that folder is.`,
			});
		}
		this.drawFolder(folder);
	}

	/** A folder everybody in the workspace can open. */
	private drawOpen(list: FolderList): void {
		const el = this.contentEl;
		el.createDiv({
			cls: "knap-share-note",
			text: "Everyone in the workspace can open this folder.",
		});
		if (!list.can_restrict) {
			el.createDiv({
				cls: "knap-share-note",
				text: "Only an administrator can restrict a folder.",
			});
			return;
		}
		el.createDiv({
			cls: "knap-share-note",
			text: "Restrict it, and only you can open it until you add people. Everyone else's devices remove it within a minute.",
		});
		this.button(el, "Restrict this folder", true, () => this.actions.restrict(this.path));
	}

	private drawFolder(folder: RestrictedFolder): void {
		const el = this.contentEl;
		// An administrator manages a folder without reading it (access.py).
		if (!folder.can_read && !folder.can_manage) {
			el.createDiv({ cls: "knap-share-note", text: "You are not on this folder." });
			return;
		}
		const people = el.createDiv({ cls: "knap-share-people" });
		for (const person of folder.people) {
			const row = people.createDiv({ cls: "knap-share-row" });
			row.createDiv({
				cls: "knap-share-name",
				text: `${person.email ?? "Former member"}${person.you ? " (you)" : ""}`,
			});
			if (!folder.can_manage) {
				row.createDiv({ cls: "knap-share-level", text: LEVEL_WORDS[person.level] });
				continue;
			}
			const select = this.levelSelect(row, person.level);
			select.addEventListener("change", () =>
				this.run(() => this.actions.setPerson(folder.id, person.subject, select.value as Level)),
			);
			const remove = row.createEl("button", { cls: "knap-share-remove", text: "Remove" });
			remove.disabled = this.busy;
			remove.addEventListener("click", () =>
				this.run(() => this.actions.setPerson(folder.id, person.subject, null)),
			);
		}
		if (!folder.can_manage) return;

		if (folder.others.length > 0) {
			const add = el.createDiv({ cls: "knap-share-add" });
			const who = add.createEl("select", { cls: "dropdown" });
			for (const other of folder.others) {
				who.createEl("option", { value: other.subject, text: other.email });
			}
			const level = this.levelSelect(add, "editor");
			this.button(add, "Add", true, () =>
				this.actions.setPerson(folder.id, who.value, level.value as Level),
			);
		}
		if (folder.path === this.path) {
			const danger = el.createDiv({ cls: "knap-share-danger" });
			danger.createDiv({
				cls: "knap-share-note",
				text: "Open to everyone: everybody in the workspace can open this folder again.",
			});
			this.button(danger, "Open to everyone", false, () => this.actions.open(folder.id));
		}
	}

	private levelSelect(parent: HTMLElement, current: Level): HTMLSelectElement {
		const select = parent.createEl("select", { cls: "dropdown" });
		for (const level of Object.keys(LEVEL_WORDS) as Level[]) {
			const option = select.createEl("option", { value: level, text: LEVEL_WORDS[level] });
			option.selected = level === current;
		}
		select.disabled = this.busy;
		return select;
	}

	private button(parent: HTMLElement, text: string, cta: boolean, work: () => Promise<void>): void {
		const button = parent.createEl("button", { cls: cta ? "mod-cta" : "mod-warning", text });
		button.disabled = this.busy;
		button.addEventListener("click", () => this.run(work));
	}

	private run(work: () => Promise<void>): void {
		if (this.busy) return;
		this.busy = true;
		this.draw();
		void work()
			.then(() => {
				this.error = "";
			})
			.catch((error: Error) => {
				this.error = error.message;
			})
			.then(() => this.load())
			.finally(() => {
				this.busy = false;
				this.draw();
			});
	}
}
