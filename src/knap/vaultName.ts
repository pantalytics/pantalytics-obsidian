/**
 * A local vault has the name of the cloud vault it links to (admin ADR-0124).
 *
 * Obsidian opens a note from a link by the name of the vault on that device.
 * A vault that is called something else there opens the wrong note, so the
 * names are compared once, before a link is made.
 */

/**
 * Exactly the same, capitals and spaces included. Only the way an accent is
 * stored is left out of it: a Mac may write "é" as two characters, and nobody
 * can see or fix that.
 */
export function sameVaultName(local: string, cloud: string): boolean {
	return local.normalize("NFC") === cloud.normalize("NFC");
}

export const RENAME_TITLE = "Rename this vault first";

export function renameFirst(local: string, cloud: string): string {
	return `This vault is called "${local}". Rename it to "${cloud}" in Obsidian, then link it again.`;
}
