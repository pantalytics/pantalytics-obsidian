/**
 * A download that fails or never answers leaves the backlog (#217).
 *
 * The corner said `↓ 1` forever in two ways: a failed download was neither
 * counted done nor tried again, and a request that never returned held its
 * slot and the count with no error at all. These drive the real
 * `processDownloadQueue` with a clock the test moves, and read the count the
 * way the Knap page and the corner read it.
 */

import { describe, test, expect, jest, beforeEach } from "@jest/globals";

jest.mock("src/storage/y-indexeddb", () => ({
	IndexeddbPersistence: class {},
}));
jest.mock("pocketbase", () => ({
	__esModule: true,
	default: class {},
	BaseAuthStore: class {},
}));
jest.mock("src/faults", () => ({ reportFault: jest.fn() }));

import {
	BackgroundSync,
	DOWNLOAD_ATTEMPTS,
	DOWNLOAD_RETRY_MS,
	DOWNLOAD_TIMEOUT_MS,
	DownloadTimeoutError,
	type SyncGroup,
} from "src/BackgroundSync";
import type { SharedFolder } from "src/SharedFolder";
import { ObservableMap } from "src/observable/ObservableMap";
import { ObservableSet } from "src/observable/ObservableSet";
import { owed } from "src/knapPresence";
import { reportFault } from "src/faults";
import { vaultSyncWord } from "src/vaultStatus";
import { PROBLEM, UP_TO_DATE } from "src/syncStatus";

const flush = (): Promise<void> =>
	new Promise((resolve) => setImmediate(resolve));

/** A clock with only the two calls the queue makes, moved by hand. */
class Clock {
	now = 0;
	private next = 1;
	private timers = new Map<number, { at: number; run: () => void }>();
	setTimeout = (run: () => void, ms: number): number => {
		const id = this.next++;
		this.timers.set(id, { at: this.now + ms, run });
		return id;
	};
	clearTimeout = (id: number): void => {
		this.timers.delete(id);
	};
	async advance(ms: number): Promise<void> {
		const until = this.now + ms;
		for (;;) {
			await flush();
			const due = [...this.timers.entries()]
				.filter(([, t]) => t.at <= until)
				.sort((a, b) => a[1].at - b[1].at)[0];
			if (!due) break;
			this.timers.delete(due[0]);
			this.now = due[1].at;
			due[1].run();
		}
		this.now = until;
		await flush();
	}
}

interface Fixture {
	sync: BackgroundSync;
	folder: SharedFolder;
	clock: Clock;
	group: () => SyncGroup;
	result: Promise<string>;
}

/** One document queued for download, fetched by `get` on every attempt. */
function makeFixture(get: () => Promise<unknown>): Fixture {
	const folder = { connected: true, getPath: (p: string) => p } as unknown as SharedFolder;
	const clock = new Clock();
	const noop = () => undefined;
	const sync = Object.create(BackgroundSync.prototype) as BackgroundSync;
	const syncGroups = new ObservableMap<SharedFolder, SyncGroup>();
	Object.assign(sync, {
		debug: noop,
		log: noop,
		warn: noop,
		error: noop,
		isPaused: false,
		isProcessingDownloads: false,
		concurrency: 8,
		downloadQueue: [],
		activeDownloads: new ObservableSet<unknown>(),
		syncGroups,
		inProgressDownloads: new Set<string>(),
		gaveUpDownloads: new Set<string>(),
		downloadCompletionCallbacks: new Map(),
		openPaths: new Set<string>(),
		order: () => 0,
		timeProvider: clock,
		getDocument: get,
	});
	const doc = { guid: "g1", path: "note.md", sharedFolder: folder };
	const result = sync
		.enqueueDownload(doc as never)
		.then(() => "resolved")
		.catch((e: Error) => `rejected: ${e.name}`);
	return {
		sync,
		folder,
		clock,
		group: () => syncGroups.get(folder) as SyncGroup,
		result,
	};
}

function word(f: Fixture): string {
	const work = f.sync.getFolderWork(f.folder);
	return vaultSyncWord(true, [
		{
			shouldConnect: true,
			synced: true,
			filling: false,
			total: work.total,
			completed: work.completed,
			listed: 0,
			missing: 0,
			stuck: work.failed,
		},
	]);
}

const reportFaultMock = reportFault as jest.Mock;

beforeEach(() => reportFaultMock.mockReset());

describe("a download that never answers (#217)", () => {
	test("times out, is retried, then reported and dropped from the count", async () => {
		const get = jest.fn(() => new Promise<never>(() => undefined));
		const f = makeFixture(get);
		await flush();
		expect(owed(f.group()).down).toBe(1);

		// Every attempt hangs: a timeout each, with a growing wait between.
		for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
			await f.clock.advance(DOWNLOAD_TIMEOUT_MS + DOWNLOAD_RETRY_MS * attempt);
		}

		expect(get).toHaveBeenCalledTimes(DOWNLOAD_ATTEMPTS);
		expect(owed(f.group()).down).toBe(0);
		expect(f.group().failedDownloads).toBe(1);
		expect(reportFaultMock).toHaveBeenCalledTimes(1);
		expect(reportFaultMock.mock.calls[0][1]).toBeInstanceOf(DownloadTimeoutError);
		expect(word(f)).toBe(PROBLEM);
		await expect(f.result).resolves.toBe("rejected: DownloadTimeoutError");
	});
});

describe("a download that fails (#217)", () => {
	test("is not reported while a retry is still to come", async () => {
		const get = jest.fn(() => Promise.reject(new Error("503")));
		const f = makeFixture(get);
		await f.clock.advance(0);

		expect(get).toHaveBeenCalledTimes(1);
		expect(owed(f.group()).down).toBe(1);
		expect(reportFaultMock).not.toHaveBeenCalled();
	});

	test("that recovers on a retry counts as done, with no fault", async () => {
		let calls = 0;
		const get = jest.fn(() =>
			++calls === 1 ? Promise.reject(new Error("503")) : Promise.resolve(),
		);
		const f = makeFixture(get);
		await f.clock.advance(DOWNLOAD_RETRY_MS);

		expect(get).toHaveBeenCalledTimes(2);
		expect(owed(f.group()).down).toBe(0);
		expect(f.group().completedDownloads).toBe(1);
		expect(reportFaultMock).not.toHaveBeenCalled();
		expect(word(f)).toBe(UP_TO_DATE);
		await expect(f.result).resolves.toBe("resolved");
	});

	test("that keeps failing leaves the backlog and reads Problem", async () => {
		const get = jest.fn(() => Promise.reject(new Error("503")));
		const f = makeFixture(get);
		await f.clock.advance(DOWNLOAD_RETRY_MS * DOWNLOAD_ATTEMPTS * DOWNLOAD_ATTEMPTS);

		expect(get).toHaveBeenCalledTimes(DOWNLOAD_ATTEMPTS);
		expect(owed(f.group()).down).toBe(0);
		expect(reportFaultMock).toHaveBeenCalledTimes(1);
		expect(word(f)).toBe(PROBLEM);
	});
});
