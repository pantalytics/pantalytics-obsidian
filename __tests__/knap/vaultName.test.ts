/** A vault links only to a cloud vault with the same name (admin ADR-0124). */

import { KnapSync, type KnapLink } from "../../src/knap/KnapSync";
import { sameVaultName } from "../../src/knap/vaultName";
import { MemoryFiles } from "../mocks/fakeNetwork";

describe("the same name", () => {
	it("means capitals, spaces and underscores too", () => {
		expect(sameVaultName("Pantalytics_V03", "Pantalytics_V03")).toBe(true);
		expect(sameVaultName("Pantalytics V03", "Pantalytics_V03")).toBe(false);
		expect(sameVaultName("Pantalytics_v03", "Pantalytics_V03")).toBe(false);
	});

	it("does not mind how an accent is stored", () => {
		expect(sameVaultName("Cafe\u0301", "Caf\u00e9")).toBe(true);
	});
});

describe("linking to a vault with another name", () => {
	it("is refused, and leaves the link that is there alone", async () => {
		const before: KnapLink = { token: "t", cloudVaultId: "old", cloudVaultName: "Old" };
		const save = jest.fn();
		const sync = new KnapSync({
			serverUrl: "https://knap.test",
			deviceName: "Laptop",
			localVaultName: () => "Pantalytics V03",
			fetchFn: () => Promise.reject(new Error("no request expected")),
			files: new MemoryFiles(),
			load: () => before,
			save,
		});
		await expect(sync.link({ id: "v1", name: "Pantalytics_V03" })).rejects.toThrow(
			'This vault is called "Pantalytics V03". Rename it to "Pantalytics_V03"',
		);
		expect(save).not.toHaveBeenCalled();
		expect(sync.linked).toBe(before);
	});
});
