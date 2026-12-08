/**
 * The vault as one tree made of several (ADR-0119 in the admin repository).
 *
 * The thing to prove: when the server moves a folder's notes between trees,
 * which arrives as two separate events on two sockets in either order, no
 * device is told a note left. And when a note really left (taken off the
 * folder), it is told, once the wait is over.
 */

import * as Y from "yjs";
import { type TreeChange, TreeDoc } from "../../src/knap/TreeDoc";
import { SETTLE_MAX_MS, SETTLE_MS, TreeSet } from "../../src/knap/TreeSet";

class ManualClock {
	time = 1_000;
	private due: { at: number; run: () => void }[] = [];
	now = () => this.time;
	later = (run: () => void, ms: number) => {
		this.due.push({ at: this.time + ms, run });
	};
	tick(ms: number): void {
		this.time += ms;
		for (;;) {
			const ready = this.due.filter((d) => d.at <= this.time);
			if (ready.length === 0) return;
			this.due = this.due.filter((d) => d.at > this.time);
			for (const d of ready) d.run();
		}
	}
}

function rig() {
	const clock = new ManualClock();
	const open = new TreeDoc(new Y.Doc());
	const set = new TreeSet(open, clock);
	const told: TreeChange[] = [];
	return { clock, open, set, told };
}

function watch(r: ReturnType<typeof rig>) {
	r.set.onChange((change) => r.told.push(change));
}

const removedPaths = (told: TreeChange[]) => told.flatMap((c) => [...c.removed.keys()]);
const addedPaths = (told: TreeChange[]) => told.flatMap((c) => [...c.added.keys()]);

describe("TreeSet", () => {
	test("a folder moving into its own tree is not a delete, in either order", () => {
		for (const removeFirst of [true, false]) {
			const r = rig();
			r.open.adopt("HR/Policy.md", "d1");
			const hr = new TreeDoc(new Y.Doc());
			r.set.mount("tree-hr", hr, "editor", Promise.resolve());
			watch(r);
			const serverMoves = [
				() => r.open.remove("HR/Policy.md"),
				() => hr.adopt("HR/Policy.md", "d1"),
			];
			if (!removeFirst) serverMoves.reverse();
			for (const step of serverMoves) step();
			r.open.doc.getMap("mounts").set("HR", "tree-hr");
			r.clock.tick(SETTLE_MS * 2);
			expect(r.told).toEqual([]);
			expect(r.set.docIdFor("HR/Policy.md")).toBe("d1");
		}
	});

	test("taken off a folder, its notes leave once the wait is over", async () => {
		const r = rig();
		r.open.doc.getMap("mounts").set("HR", "tree-hr");
		const hr = new TreeDoc(new Y.Doc());
		hr.adopt("HR/Policy.md", "d1");
		r.set.mount("tree-hr", hr, "editor", Promise.resolve());
		await Promise.resolve();
		watch(r);
		r.set.unmount("tree-hr");
		r.clock.tick(SETTLE_MS - 1);
		expect(r.told).toEqual([]);
		r.clock.tick(SETTLE_MS);
		expect(removedPaths(r.told)).toEqual(["HR/Policy.md"]);
	});

	test("a folder opened again keeps its notes: they reappear in the open tree", () => {
		const r = rig();
		const hr = new TreeDoc(new Y.Doc());
		hr.adopt("HR/Policy.md", "d1");
		r.set.mount("tree-hr", hr, "editor", Promise.resolve());
		watch(r);
		r.set.unmount("tree-hr");
		r.open.adopt("HR/Policy.md", "d1");
		r.clock.tick(SETTLE_MS * 2);
		expect(r.told).toEqual([]);
	});

	test("a departure waits while a granted tree is still on its way, up to a limit", () => {
		const r = rig();
		r.open.adopt("HR/Policy.md", "d1");
		watch(r);
		r.set.mount("tree-hr", new TreeDoc(new Y.Doc()), "viewer", new Promise(() => undefined));
		r.open.remove("HR/Policy.md");
		r.clock.tick(SETTLE_MS * 3);
		expect(r.told).toEqual([]);
		r.clock.tick(SETTLE_MAX_MS);
		expect(removedPaths(r.told)).toEqual(["HR/Policy.md"]);
	});

	test("while the folder list is asked for, nothing is reported gone", () => {
		const r = rig();
		r.open.adopt("Notes/a.md", "d1");
		watch(r);
		r.set.setRefreshing(true);
		r.open.remove("Notes/a.md");
		r.clock.tick(SETTLE_MS * 2);
		expect(r.told).toEqual([]);
		r.set.setRefreshing(false);
		r.clock.tick(SETTLE_MS);
		expect(removedPaths(r.told)).toEqual(["Notes/a.md"]);
	});

	test("a new note goes to the tree of the folder it is in", () => {
		const r = rig();
		r.open.doc.getMap("mounts").set("HR", "tree-hr");
		r.open.doc.getMap("mounts").set("HR/Payroll", "tree-pay");
		const hr = new TreeDoc(new Y.Doc());
		const pay = new TreeDoc(new Y.Doc());
		r.set.mount("tree-hr", hr, "editor", Promise.resolve());
		r.set.mount("tree-pay", pay, "manager", Promise.resolve());
		r.set.ensureNote("HR/a.md");
		r.set.ensureNote("HR/Payroll/b.md");
		r.set.ensureNote("Notes/c.md");
		expect([...hr.entries().keys()]).toEqual(["HR/a.md"]);
		expect([...pay.entries().keys()]).toEqual(["HR/Payroll/b.md"]);
		expect([...r.open.entries().keys()]).toEqual(["Notes/c.md"]);
	});

	test("a move across folders keeps the id and ends in the right tree", async () => {
		const r = rig();
		r.open.doc.getMap("mounts").set("HR", "tree-hr");
		const hr = new TreeDoc(new Y.Doc());
		r.set.mount("tree-hr", hr, "editor", Promise.resolve());
		await Promise.resolve(); // its first sync
		const id = r.set.ensureNote("Notes/a.md");
		watch(r);
		expect(r.set.move("Notes/a.md", "HR/a.md")).toBe(id);
		expect(hr.docIdFor("HR/a.md")).toBe(id);
		expect(r.open.docIdFor("Notes/a.md")).toBeUndefined();
		r.clock.tick(SETTLE_MS * 2);
		expect(addedPaths(r.told)).toEqual(["HR/a.md"]);
		expect(removedPaths(r.told)).toEqual(["Notes/a.md"]);
	});

	test("a rename inside one tree is told at once, both halves", () => {
		const r = rig();
		r.open.adopt("a.md", "d1");
		watch(r);
		r.open.move("a.md", "b.md");
		expect(r.told).toHaveLength(1);
		expect([...r.told[0].added]).toEqual([["b.md", "d1"]]);
		expect([...r.told[0].removed]).toEqual([["a.md", "d1"]]);
	});

	test("a viewer's folder is read-only, an editor's is not", () => {
		const r = rig();
		r.open.doc.getMap("mounts").set("HR", "tree-hr");
		r.open.doc.getMap("mounts").set("Sales", "tree-sales");
		r.set.mount("tree-hr", new TreeDoc(new Y.Doc()), "viewer", Promise.resolve());
		r.set.mount("tree-sales", new TreeDoc(new Y.Doc()), "editor", Promise.resolve());
		expect(r.set.readOnly("HR/a.md")).toBe(true);
		expect(r.set.readOnly("Sales/a.md")).toBe(false);
		expect(r.set.readOnly("Notes/a.md")).toBe(false);
		r.set.setLevel("tree-hr", "editor");
		expect(r.set.readOnly("HR/a.md")).toBe(false);
	});

	test("an attachment moving between trees is not a delete", () => {
		const r = rig();
		const entry = { hash: "abc", size: 3 };
		r.open.setAttachment("HR/contract.pdf", entry);
		const hr = new TreeDoc(new Y.Doc());
		r.set.mount("tree-hr", hr, "editor", Promise.resolve());
		const told: unknown[] = [];
		r.set.onAttachmentChange((change) => told.push(change));
		r.open.removeAttachment("HR/contract.pdf");
		hr.setAttachment("HR/contract.pdf", entry);
		r.clock.tick(SETTLE_MS * 2);
		expect(told).toEqual([]);
	});

	test("deleting a parent folder leaves a viewer's folder inside it alone", () => {
		const r = rig();
		r.open.doc.getMap("mounts").set("Projects/Board", "tree-board");
		r.open.adopt("Projects/a.md", "d1");
		const board = new TreeDoc(new Y.Doc());
		board.adopt("Projects/Board/b.md", "d2");
		r.set.mount("tree-board", board, "viewer", Promise.resolve());
		expect(r.set.removeUnder("Projects")).toEqual(["d1"]);
		expect(board.docIdFor("Projects/Board/b.md")).toBe("d2");
		expect(r.set.remove("Projects/Board/b.md")).toBe(false);
	});

	test("a restricted folder this device does not hold takes no new notes", () => {
		const r = rig();
		r.open.doc.getMap("mounts").set("HR", "tree-hr");
		expect(r.set.readOnly("HR/notes.md")).toBe(true);
		expect(() => r.set.ensureNote("HR/notes.md")).toThrow();
		expect(r.open.docIdFor("HR/notes.md")).toBeUndefined();
		// While the folders are being asked for, it may be one being added.
		r.set.setRefreshing(true);
		expect(r.set.readOnly("HR/notes.md")).toBe(false);
	});
});
