/** Shown instead of linking when the two vaults have different names (ADR-0124). */

import { Modal, Notice, type App } from "obsidian";

import { RENAME_TITLE, renameFirst } from "./vaultName";

export class RenameVaultModal extends Modal {
	constructor(
		app: App,
		private readonly local: string,
		private readonly cloud: string,
	) {
		super(app);
	}

	onOpen(): void {
		this.setTitle(RENAME_TITLE);
		this.contentEl.createDiv({
			cls: "knap-link-say",
			text: renameFirst(this.local, this.cloud),
		});
		const buttons = this.contentEl.createDiv({ cls: "knap-modal-buttons" });
		buttons.createEl("button", { text: "Close" }).onclick = () => this.close();
		const copy = buttons.createEl("button", { cls: "mod-cta", text: "Copy name" });
		copy.onclick = () => {
			navigator.clipboard.writeText(this.cloud).then(
				() => copy.setText("Copied"),
				() => new Notice("Copy failed"),
			);
		};
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
