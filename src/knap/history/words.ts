/**
 * The words of a note's history, the same ones the dashboard uses.
 *
 * Who made a version matches `version_by` in the admin repository's
 * `vault_history.py`, so a person moving between Obsidian and the dashboard
 * reads one history and not two. Everything here is pure and
 * takes `now`, so the tests pin it without a clock.
 */

import type { NoteActivity, NoteVersion, VersionId } from "../KnapServer";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Desktop and mobile, from the platform word the plugin sends (admin ADR-0115). */
const MOBILE = new Set(["ipad", "iphone", "android"]);

/**
 * Who made one edit and through what: "Rutger · Obsidian desktop",
 * "Rutger · Obsidian mobile", "Rutger · MCP". The person is the name in the
 * address, else the device's own name; the source is where the edit came in.
 */
export function editedBy(row: Pick<NoteActivity, "kind" | "actor_email" | "device" | "platform">): string {
	let source: string;
	if (row.kind === "tool") source = "MCP";
	else if (row.kind === "panel") source = "Restore";
	else if (!row.platform) source = "Obsidian";
	else source = MOBILE.has(row.platform) ? "Obsidian mobile" : "Obsidian desktop";
	const who = personName(row.actor_email) || (row.kind === "device" ? (row.device ?? "").trim() : "");
	return who ? `${who} · ${source}` : source;
}

/**
 * Who made the text a version holds: every edit the server saw between the
 * version before it and this one (admin ADR-0115, ADR-0117), typing and AI
 * alike. A version taken just before an AI edit holds the text that came
 * before the AI, so it is named after whoever wrote that, not after the AI.
 *
 * With no edit row for the stretch (older than the rows, or before they were
 * recorded) a typed version still says Obsidian; any other says so plainly.
 */
export function versionBy(
	version: Pick<NoteVersion, "actor_kind" | "ts">,
	previousTs: number,
	activity: readonly NoteActivity[],
): string {
	const names: string[] = [];
	// Oldest first, so the line reads in the order the edits happened.
	for (const row of [...activity].reverse()) {
		if (row.started > version.ts || row.ts <= previousTs) continue;
		const name = editedBy(row);
		if (!names.includes(name)) names.push(name);
	}
	if (names.length > 0) return names.join(", ");
	return version.actor_kind === "typed" ? "Obsidian" : "Not recorded";
}

/**
 * A person's name from an address: the part before the @, in words.
 * `daniel.jansen@acme.nl` is *Daniel Jansen*. Empty for no address.
 */
export function personName(email: string | null | undefined): string {
	const local = (email ?? "").split("@")[0].trim();
	if (!local) return "";
	return local
		.split(/[._-]+/)
		.filter((part) => part.length > 0)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

function two(n: number): string {
	return n < 10 ? `0${n}` : String(n);
}

/** The time of day, 14:02. */
export function clock(ms: number): string {
	const at = new Date(ms);
	return `${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** A date, 12 Nov, with the year when it is not this year's. */
export function shortDate(ms: number, now: number): string {
	const at = new Date(ms);
	const year = at.getFullYear() !== new Date(now).getFullYear() ? ` ${at.getFullYear()}` : "";
	return `${at.getDate()} ${MONTHS[at.getMonth()]}${year}`;
}

/** Midnight before `ms`, local time. */
function dayStart(ms: number): number {
	const at = new Date(ms);
	return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

/** Today, Yesterday, or the date. */
export function dayLabel(ms: number, now: number): string {
	const days = Math.round((dayStart(now) - dayStart(ms)) / 86_400_000);
	if (days <= 0) return "Today";
	if (days === 1) return "Yesterday";
	return shortDate(ms, now);
}

/**
 * When a note was created, as best this device can say: the file's own date,
 * or the oldest version when that is earlier. A note that arrived through
 * sync carries the day it landed here, which the history can correct.
 */
export function createdAt(fileCtime: number, versions: readonly NoteVersion[] | undefined): number {
	const oldest = versions && versions.length > 0 ? versions[versions.length - 1].ts * 1000 : Infinity;
	return Math.min(fileCtime, oldest);
}

/** How long ago, short: just now, 3 min ago, 2 h ago, yesterday, 4 days ago, 12 Nov. */
export function ago(ms: number, now: number): string {
	const seconds = Math.max(0, Math.floor((now - ms) / 1000));
	if (seconds < 60) return "just now";
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours} h ago`;
	const days = Math.floor(hours / 24);
	if (days === 1) return "yesterday";
	if (days < 30) return `${days} days ago`;
	return shortDate(ms, now);
}

/** One row of the sidebar: when, who, how. */
export interface VersionRow {
	id: VersionId;
	/** Epoch milliseconds. */
	at: number;
	time: string;
	/** Who made the text, and through what: "Rutger · Obsidian desktop". */
	by: string;
}

/** A day's heading and the versions under it, newest first. */
export interface VersionGroup {
	label: string;
	rows: VersionRow[];
}

/** The versions, grouped Today / Yesterday / by date, in the order given (newest first). */
export function groupVersions(
	versions: readonly NoteVersion[],
	now: number,
	activity: readonly NoteActivity[] = [],
): VersionGroup[] {
	const groups: VersionGroup[] = [];
	versions.forEach((version, index) => {
		const at = version.ts * 1000;
		const label = dayLabel(at, now);
		let group = groups[groups.length - 1];
		if (!group || group.label !== label) {
			group = { label, rows: [] };
			groups.push(group);
		}
		const previousTs = versions[index + 1]?.ts ?? 0;
		group.rows.push({
			id: version.id,
			at,
			time: clock(at),
			by: versionBy(version, previousTs, activity),
		});
	});
	return groups;
}

/** When a version was made, as a title says it: today at 14:02, 12 Nov at 09:15. */
export function versionWhen(ms: number, now: number): string {
	const day = dayLabel(ms, now);
	const lead = day === "Today" || day === "Yesterday" ? day.toLowerCase() : day;
	return `${lead} at ${clock(ms)}`;
}

/**
 * Who changed a note last and when, off the newest activity row: the name in
 * the address, else the device. Null when the server recorded none.
 */
export function lastChange(
	activity: readonly NoteActivity[],
	now: number,
): { who: string; when: string } | null {
	const newest = activity[0];
	if (!newest) return null;
	return { who: editedBy(newest), when: ago(newest.ts * 1000, now) };
}
