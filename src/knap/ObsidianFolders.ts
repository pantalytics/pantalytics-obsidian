/**
 * Restricted folders in Obsidian's own file explorer (ADR-0118, ADR-0120 in
 * the admin repository): "Share folder..." on a folder's menu, a lock on a
 * folder that is restricted, and a note in a folder this person may only
 * read opening in reading mode.
 */

import { MarkdownView, type Plugin, TFile, TFolder } from "obsidian";
import type { KnapSync } from "./KnapSync";
import { type Level, ShareFolderModal } from "./ShareFolderModal";

/** Mark every folder title in the file explorer that is a restricted folder. */
export function markLocked(root: ParentNode, paths: ReadonlySet<string>): void {
	for (const title of Array.from(root.querySelectorAll<HTMLElement>(".nav-folder-title"))) {
		title.toggleClass("knap-locked", paths.has(title.dataset.path ?? ""));
	}
}

export function followFolders(host: Plugin, sync: KnapSync): void {
	// The explorer draws its rows itself, and again when a folder is made,
	// renamed or opened, so the mark is put back after each of those.
	const redraw = () => {
		const list = sync.folderSync()?.current();
		markLocked(document, new Set(list?.enabled ? list.folders.map((f) => f.path) : []));
	};
	host.register(sync.onFoldersChange(redraw));
	host.registerEvent(host.app.workspace.on("layout-change", redraw));
	host.registerEvent(host.app.vault.on("create", () => window.setTimeout(redraw, 0)));
	host.registerEvent(host.app.vault.on("rename", () => window.setTimeout(redraw, 0)));
	host.register(() => markLocked(document, new Set()));

	const share = (path: string) => {
		const target = sync.folderTarget();
		const folders = sync.folderSync();
		if (!target || !folders) return;
		const { token, vaultId } = target;
		new ShareFolderModal(host.app, path, {
			refresh: async () => {
				await folders.refresh();
				return folders.current();
			},
			restrict: async (p) => {
				await sync.server.restrictFolder(token, vaultId, p);
			},
			setPerson: (id: string, subject: string, level: Level | null) =>
				sync.server.setFolderPerson(token, vaultId, id, subject, level),
			open: (id) => sync.server.openFolder(token, vaultId, id),
		}).open();
	};

	host.registerEvent(
		host.app.workspace.on("file-menu", (menu, file) => {
			if (!(file instanceof TFolder) || file.isRoot()) return;
			if (!sync.folderSync()?.current().enabled) return;
			menu.addItem((item) =>
				item
					.setTitle("Share folder...")
					.setIcon("users")
					.onClick(() => share(file.path)),
			);
		}),
	);

	// A viewer's note opens to read: typing would only be undone.
	host.registerEvent(
		host.app.workspace.on("file-open", (file) => {
			if (!(file instanceof TFile) || !sync.readOnly(file.path)) return;
			const view = host.app.workspace.getActiveViewOfType(MarkdownView);
			if (view && view.file === file && view.getMode() !== "preview") {
				void view.setState({ ...view.getState(), mode: "preview" }, { history: false });
			}
		}),
	);
}
