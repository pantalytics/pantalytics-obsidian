/**
 * The phone's icon in a note's header goes when the plugin stops.
 *
 * Obsidian leaves a view's actions where they are on unload. Before this, an
 * update or a reload left the old icon in every open note next to the new
 * one, and a tap on the old one reached a stopped plugin: nothing happened.
 */

import { MarkdownView } from "obsidian";

import { headerActions } from "../../../src/knap/history/ObsidianHistory";

/** A note's header: the icons in it, in order. */
class FakeNote extends MarkdownView {
	readonly header: FakeIcon[] = [];
	addAction(_icon: string, title: string, open: (evt: MouseEvent) => void): FakeIcon {
		const icon = new FakeIcon(this.header, title, open);
		this.header.push(icon);
		return icon;
	}
}

class FakeIcon {
	constructor(
		private readonly header: FakeIcon[],
		readonly title: string,
		readonly open: (evt: MouseEvent) => void,
	) {}
	get isConnected(): boolean {
		return this.header.includes(this);
	}
	addClass(): void {}
	toggleClass(): void {}
	remove(): void {
		const at = this.header.indexOf(this);
		if (at >= 0) this.header.splice(at, 1);
	}
}

/** One run of the plugin: start it, and stop it the way Obsidian does. */
function start(note: FakeNote, open: (evt: MouseEvent) => void) {
	const cleanups: Array<() => void> = [];
	const intervals: number[] = [];
	const host = {
		app: {
			workspace: {
				getLeavesOfType: () => [{ view: note }],
				on: () => ({}),
				onLayoutReady: (run: () => void) => run(),
			},
		},
		register: (cleanup: () => void) => cleanups.push(cleanup),
		registerEvent: () => undefined,
		registerInterval: (id: number) => intervals.push(id),
	};
	const service = { linked: true, sync: { status: () => ({ dot: "ok" }) } };
	headerActions(host as never, service as never, open);
	return {
		stop: () => {
			for (const id of intervals) window.clearInterval(id);
			for (const cleanup of cleanups) cleanup();
		},
	};
}

describe("the header icon on a phone", () => {
	it("is put in an open note once", () => {
		const note = new FakeNote();
		const run = start(note, jest.fn());
		expect(note.header).toHaveLength(1);
		run.stop();
	});

	it("leaves with the plugin, so a reload leaves one icon and it answers", () => {
		const note = new FakeNote();
		const before = jest.fn();
		start(note, before).stop();
		expect(note.header).toHaveLength(0);

		const after = jest.fn();
		const run = start(note, after);
		expect(note.header).toHaveLength(1);
		note.header[0].open({} as MouseEvent);
		expect(after).toHaveBeenCalledTimes(1);
		expect(before).not.toHaveBeenCalled();
		run.stop();
	});
});
