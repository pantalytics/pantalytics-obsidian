/**
 * A start that fails says so, and a start cut short by an update does not.
 */

import { START_FAILED, startOnLoad } from "../../src/knap/startOnLoad";

function setup(start: () => Promise<void>, unloaded = false) {
	const notify = jest.fn();
	const fault = jest.fn();
	return { notify, fault, run: { start, unloaded: () => unloaded, notify, fault } };
}

describe("starting the vault when Obsidian opens", () => {
	it("says nothing when the start works", async () => {
		const { run, notify, fault } = setup(async () => undefined);
		await startOnLoad(run);
		expect(notify).not.toHaveBeenCalled();
		expect(fault).not.toHaveBeenCalled();
	});

	it("says nothing when the plugin was unloaded mid-start, as an update does", async () => {
		const { run, notify, fault } = setup(() => Promise.reject(new Error("client gone")), true);
		await startOnLoad(run);
		expect(notify).not.toHaveBeenCalled();
		expect(fault).not.toHaveBeenCalled();
	});

	it("reports a real failure and tells the person what to do", async () => {
		const error = new Error("boom");
		const { run, notify, fault } = setup(() => Promise.reject(error));
		await startOnLoad(run);
		expect(fault).toHaveBeenCalledWith(error);
		expect(notify).toHaveBeenCalledWith(START_FAILED);
	});
});
