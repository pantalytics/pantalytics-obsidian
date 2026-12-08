/**
 * A folder this person may only read (ADR-0118 in the admin repository).
 *
 * The server drops a viewer's writes, so a change made on this device in
 * that folder would say something nobody else sees. The claims: an edit is
 * put back from the cloud and told once, a new note stays on this device,
 * a delete comes back, a move out is moved back, and the server's copy
 * never changes.
 */

import * as Y from "yjs";
import { TreeDoc } from "../../src/knap/TreeDoc";
import { TreeSet } from "../../src/knap/TreeSet";
import { VaultBinding, type VaultDocs } from "../../src/knap/VaultBinding";
import { Hub, MemoryFiles, settle } from "../mocks/vaultHub";

const CLOUD = "# Policy\n\nThe cloud's text.\n";

async function viewer() {
	const hub = new Hub();
	hub.seed("d-hr", CLOUD);
	const base = hub.device();
	const open = base.tree() as TreeDoc;
	open.doc.getMap("mounts").set("HR", "tree-hr");
	const hr = new TreeDoc(new Y.Doc());
	hr.adopt("HR/Policy.md", "d-hr");
	const set = new TreeSet(open);
	set.mount("tree-hr", hr, "viewer", Promise.resolve());
	const docs: VaultDocs = { ...base, tree: () => set };
	const files = new MemoryFiles();
	const told: string[] = [];
	const binding = new VaultBinding(files, docs, () => "conflict", null, 0, (p) => told.push(p));
	await binding.start();
	await settle(binding);
	return { hub, files, binding, told, set };
}

describe("a viewer's folder", () => {
	test("the cloud's notes arrive", async () => {
		const { files } = await viewer();
		expect(files.map.get("HR/Policy.md")).toBe(CLOUD);
	});

	test("an edit is put back from the cloud, and told once", async () => {
		const { hub, files, binding, told } = await viewer();
		await files.write("HR/Policy.md", "mine\n");
		await settle(binding);
		await files.write("HR/Policy.md", "mine again\n");
		await settle(binding);
		expect(files.map.get("HR/Policy.md")).toBe(CLOUD);
		expect(hub.docOf("d-hr").getText("content").toString()).toBe(CLOUD);
		expect(told).toEqual(["HR/Policy.md"]);
	});

	test("a new note stays on this device", async () => {
		const { files, binding, set } = await viewer();
		await files.write("HR/Draft.md", "draft\n");
		await settle(binding);
		expect(files.map.get("HR/Draft.md")).toBe("draft\n");
		expect(set.docIdFor("HR/Draft.md")).toBeUndefined();
	});

	test("a delete comes back", async () => {
		const { files, binding, set } = await viewer();
		await files.remove("HR/Policy.md");
		await settle(binding);
		expect(files.map.get("HR/Policy.md")).toBe(CLOUD);
		expect(set.docIdFor("HR/Policy.md")).toBe("d-hr");
	});

	test("a move out of the folder is moved back", async () => {
		const { files, binding, set } = await viewer();
		await files.rename("HR/Policy.md", "Notes/Policy.md");
		await settle(binding);
		expect(files.map.has("Notes/Policy.md")).toBe(false);
		expect(files.map.get("HR/Policy.md")).toBe(CLOUD);
		expect(set.docIdFor("HR/Policy.md")).toBe("d-hr");
		expect(set.docIdFor("Notes/Policy.md")).toBeUndefined();
	});

	test("an editor's folder is written as usual", async () => {
		const { files, binding, set, hub } = await viewer();
		set.setLevel("tree-hr", "editor");
		await files.write("HR/Policy.md", "mine\n");
		await settle(binding);
		expect(hub.docOf("d-hr").getText("content").toString()).toBe("mine\n");
	});

	test("deleting a viewer's folder brings its notes back", async () => {
		const { files, binding } = await viewer();
		files.map.delete("HR/Policy.md");
		files.emit({ type: "delete", path: "HR" });
		await settle(binding);
		expect(files.map.get("HR/Policy.md")).toBe(CLOUD);
	});
});
