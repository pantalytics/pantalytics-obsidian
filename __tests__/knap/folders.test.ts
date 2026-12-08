/**
 * Restricted folders on the device (ADR-0118, ADR-0119 in the admin
 * repository): which folder trees it holds, and what a refused folder does.
 *
 * The claims: the device holds exactly the folders the server says it may
 * read, at the level it says; a folder taken away (4404) drops that tree and
 * nothing else; an unanswered question changes nothing.
 */

import { FolderSync } from "../../src/knap/FolderSync";
import { type FolderList, KnapServer, type RestrictedFolder } from "../../src/knap/KnapServer";
import { CLOSE_NOT_THIS_FOLDER, KnapVaultClient } from "../../src/knap/KnapVaultClient";
import { FakeNetwork, roomOf } from "../mocks/fakeNetwork";

const folder = (id: string, path: string, mine: RestrictedFolder["mine"]): RestrictedFolder => ({
	id,
	path,
	mine,
	can_read: mine !== null,
	can_manage: mine === "manager",
	people: [],
	others: [],
});

function clientOn(network: FakeNetwork, refused: number[] = []) {
	const server = new KnapServer("https://knap.test", async () => new Response("{}"));
	server.folders = jest.fn();
	const client = new KnapVaultClient(server, "v1", "knap_token", "Laptop", network.socket, (code) =>
		refused.push(code),
	);
	return { server, client };
}

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("restricted folders on the device", () => {
	afterEach(() => jest.useRealTimers());

	test("a folder taken away drops its tree and keeps the vault", async () => {
		const network = new FakeNetwork();
		network.doc(roomOf("v1", "tree-hr")).getMap("files").set("HR/Policy.md", "d1");
		const refused: number[] = [];
		const { client } = clientOn(network, refused);
		const lost: string[] = [];
		client.onFolderLost((id) => lost.push(id));
		await client.treeSynced();
		client.mountFolder("tree-hr", "editor");
		await client.treeSynced();
		expect(client.tree().docIdFor("HR/Policy.md")).toBe("d1");

		network.kick(roomOf("v1", "tree-hr"), CLOSE_NOT_THIS_FOLDER);
		await turn();
		expect(lost).toEqual(["tree-hr"]);
		expect([...client.tree().held().keys()]).toEqual([]);
		expect(refused).toEqual([]);
		client.destroy();
	});

	test("the device holds what the server says it may read", async () => {
		const network = new FakeNetwork();
		const { server, client } = clientOn(network);
		const answers: FolderList[] = [
			{
				enabled: true,
				can_restrict: false,
				folders: [folder("tree-hr", "HR", "viewer"), folder("tree-pay", "Pay", null)],
			},
			{ enabled: true, can_restrict: false, folders: [folder("tree-hr", "HR", "editor")] },
			{ enabled: true, can_restrict: false, folders: [] },
		];
		(server.folders as jest.Mock).mockImplementation(async () => answers.shift());
		await client.treeSynced();
		const sync = new FolderSync(server, client, "knap_token", "v1");
		await sync.start();
		const held = () => [...client.tree().held()];
		expect(held()).toEqual([["tree-hr", "viewer"]]);
		expect(sync.folderAt("HR/a/b.md")?.id).toBe("tree-hr");

		await sync.refresh();
		expect(held()).toEqual([["tree-hr", "editor"]]);

		await sync.refresh();
		expect(held()).toEqual([]);
		sync.stop();
		client.destroy();
	});

	test("an unanswered question changes nothing", async () => {
		const network = new FakeNetwork();
		const { server, client } = clientOn(network);
		(server.folders as jest.Mock)
			.mockResolvedValueOnce({ enabled: true, can_restrict: false, folders: [folder("tree-hr", "HR", "viewer")] })
			.mockRejectedValueOnce(new Error("offline"));
		await client.treeSynced();
		const sync = new FolderSync(server, client, "knap_token", "v1");
		await sync.start();
		await sync.refresh();
		expect([...client.tree().held().keys()]).toEqual(["tree-hr"]);
		sync.stop();
		client.destroy();
	});

	test("a list that says folders are off keeps what is held", async () => {
		const network = new FakeNetwork();
		const { server, client } = clientOn(network);
		(server.folders as jest.Mock)
			.mockResolvedValueOnce({ enabled: true, can_restrict: false, folders: [folder("tree-hr", "HR", "viewer")] })
			.mockResolvedValueOnce({ enabled: false, can_restrict: false, folders: [] });
		await client.treeSynced();
		const sync = new FolderSync(server, client, "knap_token", "v1");
		await sync.start();
		await sync.refresh();
		expect([...client.tree().held().keys()]).toEqual(["tree-hr"]);
		sync.stop();
		client.destroy();
	});

	test("a refresh asked while one is out waits for an answer given after it", async () => {
		const network = new FakeNetwork();
		const { server, client } = clientOn(network);
		let release: () => void = () => undefined;
		const first = new Promise<FolderList>((resolve) => {
			release = () => resolve({ enabled: true, can_restrict: false, folders: [] });
		});
		(server.folders as jest.Mock)
			.mockReturnValueOnce(first)
			.mockResolvedValueOnce({ enabled: true, can_restrict: false, folders: [folder("tree-hr", "HR", "editor")] });
		await client.treeSynced();
		const sync = new FolderSync(server, client, "knap_token", "v1");
		const started = sync.refresh();
		const afterWrite = sync.refresh();
		release();
		await started;
		await afterWrite;
		expect(sync.current().folders.map((f) => f.id)).toEqual(["tree-hr"]);
		sync.stop();
		client.destroy();
	});

	test("a folder refused before its first sync does not fail the wait", async () => {
		const network = new FakeNetwork();
		const { client } = clientOn(network);
		await client.treeSynced();
		client.mountFolder("tree-hr", "editor");
		client.unmountFolder("tree-hr");
		await expect(client.treeSynced()).resolves.toBeUndefined();
		client.destroy();
	});
});
