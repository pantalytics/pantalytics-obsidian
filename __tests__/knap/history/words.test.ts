/**
 * The words of a note's history: the dashboard's, and the same every time.
 * Local time throughout, built with `new Date(y, m, d, h, min)`, so the tests
 * hold in any time zone.
 */

import type { NoteActivity, NoteVersion } from "../../../src/knap/KnapServer";
import {
	ago,
	createdAt,
	dayLabel,
	editedBy,
	groupVersions,
	lastChange,
	personName,
	shortDate,
	versionWhen,
} from "../../../src/knap/history/words";

const at = (d: number, h: number, min: number, month = 10, year = 2026) =>
	new Date(year, month, d, h, min).getTime();
const NOW = at(26, 15, 0);

function version(id: string, ms: number, kind: NoteVersion["actor_kind"], email: string | null): NoteVersion {
	return {
		id,
		path: "Plans.md",
		ts: ms / 1000,
		sha256: "",
		actor_kind: kind,
		actor_subject: null,
		actor_email: email,
	};
}

describe("who made an edit", () => {
	const row = (over: Partial<NoteActivity>): NoteActivity => ({
		started: 0,
		ts: 0,
		kind: "device",
		subject: null,
		device: "Work Mac",
		platform: "mac",
		actor_email: "rutger@pantalytics.com",
		...over,
	});

	it("is the person and where the edit came in", () => {
		expect(editedBy(row({}))).toBe("Rutger · Obsidian desktop");
		expect(editedBy(row({ platform: "iphone" }))).toBe("Rutger · Obsidian mobile");
		expect(editedBy(row({ platform: null }))).toBe("Rutger · Obsidian");
		expect(editedBy(row({ kind: "tool", device: null, platform: null }))).toBe("Rutger · MCP");
		expect(editedBy(row({ kind: "panel", device: null, platform: null }))).toBe("Rutger · Restore");
	});

	it("falls back to the device's name, and an AI without an address is just MCP", () => {
		expect(editedBy(row({ actor_email: null }))).toBe("Work Mac · Obsidian desktop");
		expect(editedBy(row({ kind: "tool", actor_email: null, device: null }))).toBe("MCP");
	});
})

describe("a person's name", () => {
	it("is the part before the @, in words", () => {
		expect(personName("daniel@acme.nl")).toBe("Daniel");
		expect(personName("daniel.jansen@acme.nl")).toBe("Daniel Jansen");
		expect(personName("")).toBe("");
		expect(personName(null)).toBe("");
	});
});

describe("times", () => {
	it("says how long ago, shortly", () => {
		expect(ago(NOW - 20_000, NOW)).toBe("just now");
		expect(ago(NOW + 60_000, NOW)).toBe("just now");
		expect(ago(NOW - 3 * 60_000, NOW)).toBe("3 min ago");
		expect(ago(NOW - 2 * 3_600_000, NOW)).toBe("2 h ago");
		expect(ago(NOW - 30 * 3_600_000, NOW)).toBe("yesterday");
		expect(ago(NOW - 4 * 86_400_000, NOW)).toBe("4 days ago");
		expect(ago(at(12, 9, 0, 9), NOW)).toBe("12 Oct");
	});

	it("names the day, and the year only when it is another", () => {
		expect(dayLabel(at(26, 0, 1), NOW)).toBe("Today");
		expect(dayLabel(at(25, 23, 59), NOW)).toBe("Yesterday");
		expect(dayLabel(at(12, 9, 0), NOW)).toBe("12 Nov");
		expect(shortDate(at(12, 9, 0, 10, 2025), NOW)).toBe("12 Nov 2025");
		expect(versionWhen(at(26, 14, 2), NOW)).toBe("today at 14:02");
		expect(versionWhen(at(12, 9, 5), NOW)).toBe("12 Nov at 09:05");
	});
});

describe("the versions, by day", () => {
	const edit = (
		started: number,
		ts: number,
		email: string | null,
		kind: NoteActivity["kind"] = "device",
		platform: string | null = "mac",
	): NoteActivity => ({
		started: started / 1000,
		ts: ts / 1000,
		kind,
		subject: null,
		device: "Laptop",
		platform: kind === "device" ? platform : null,
		actor_email: email,
	});

	it("names a version after whoever made its text, from the edit rows, never from the version", () => {
		const groups = groupVersions(
			[
				version("v4", at(26, 14, 2), "typed", null),
				version("v3", at(26, 9, 30), "tool", "rutger@pantalytics.com"),
				version("v2", at(25, 18, 0), "panel", "eva@acme.nl"),
				version("v1", at(12, 8, 0), null, null),
			],
			NOW,
			// Newest first, as the server sends them.
			[
				edit(at(26, 13, 50), at(26, 14, 1), "daniel@acme.nl", "device", "iphone"),
				edit(at(26, 9, 31), at(26, 9, 31), "rutger@pantalytics.com", "tool"),
				edit(at(26, 9, 0), at(26, 9, 20), "rutger@pantalytics.com"),
			],
		);
		expect(groups.map((g) => g.label)).toEqual(["Today", "Yesterday", "12 Nov"]);
		expect(groups[0].rows).toEqual([
			{ id: "v4", at: at(26, 14, 2), time: "14:02", by: "Rutger · MCP, Daniel · Obsidian mobile" },
			// Taken just before the AI wrote: the text Rutger typed.
			{ id: "v3", at: at(26, 9, 30), time: "09:30", by: "Rutger · Obsidian desktop" },
		]);
		expect(groups[1].rows[0]).toMatchObject({ by: "Not recorded" });
		expect(groups[2].rows[0]).toMatchObject({ by: "Not recorded" });
	});

	it("names each AI edit in a row of them after the edit before it", () => {
		const [group] = groupVersions(
			[
				version("v3", at(26, 15, 0), "tool", "rutger@pantalytics.com"),
				version("v2", at(26, 14, 57), "tool", "rutger@pantalytics.com"),
				version("v1", at(26, 14, 56), "tool", "rutger@pantalytics.com"),
			],
			NOW,
			// The server keeps one row per stretch of AI edits.
			[
				edit(at(26, 14, 56) + 1000, at(26, 15, 0) + 1000, "rutger@pantalytics.com", "tool"),
				edit(at(26, 14, 40), at(26, 14, 50), "rutger@pantalytics.com"),
			],
		);
		expect(group.rows.map((r) => r.by)).toEqual(["Rutger · MCP", "Rutger · MCP", "Rutger · Obsidian desktop"]);
	});

	it("says Obsidian on a typed version no edit row covers", () => {
		const [group] = groupVersions(
			[version("v2", at(26, 14, 0), "typed", null), version("v1", at(26, 10, 0), "typed", null)],
			NOW,
			[edit(at(26, 9, 0), at(26, 9, 30), "daniel@acme.nl")],
		);
		expect(group.rows.map((r) => r.by)).toEqual(["Obsidian", "Daniel · Obsidian desktop"]);
	});

	it("is empty for no versions", () => {
		expect(groupVersions([], NOW)).toEqual([]);
	});
});

describe("who changed a note last", () => {
	const row = (over: Partial<NoteActivity>): NoteActivity => ({
		started: 0,
		ts: (NOW - 3 * 60_000) / 1000,
		kind: "device",
		subject: null,
		device: "MacBook",
		platform: "mac",
		actor_email: "daniel@acme.nl",
		...over,
	});

	it("is the newest activity row, by name, else by device", () => {
		expect(lastChange([row({}), row({ actor_email: "eva@acme.nl" })], NOW)).toEqual({
			who: "Daniel · Obsidian desktop",
			when: "3 min ago",
		});
		expect(lastChange([row({ actor_email: null })], NOW)?.who).toBe("MacBook · Obsidian desktop");
		expect(lastChange([row({ kind: "tool" })], NOW)?.who).toBe("Daniel · MCP");
		expect(lastChange([row({ kind: "tool", actor_email: null })], NOW)?.who).toBe("MCP");
		expect(lastChange([], NOW)).toBeNull();
	});
});

describe("when a note was created", () => {
	it("is the file's date, or the oldest version when that is earlier", () => {
		const versions = [version("v2", at(20, 9, 0), "typed", null), version("v1", at(3, 9, 0), "typed", null)];
		expect(createdAt(at(26, 8, 0), versions)).toBe(at(3, 9, 0));
		expect(createdAt(at(1, 8, 0), versions)).toBe(at(1, 8, 0));
		expect(createdAt(at(1, 8, 0), undefined)).toBe(at(1, 8, 0));
	});
});
