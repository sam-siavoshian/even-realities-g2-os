import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const SERVER = join(import.meta.dir, "../src/index.ts");
let directory: string;
const clients: Client[] = [];
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "teleprompter-stdio-")); });
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await rm(directory, { recursive: true, force: true });
});

async function agent(): Promise<(name: string, input?: Record<string, unknown>) => Promise<{ text: string; failed: boolean }>> {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], env: { ...process.env as Record<string, string>, SAMOS_TELEPROMPTER_DIR: directory } }));
  clients.push(client);
  return async (name, input = {}) => {
    const result = await client.callTool({ name, arguments: input }) as { content: { text: string }[]; isError?: boolean };
    return { text: result.content[0]!.text, failed: result.isError === true };
  };
}

test("an agent adds, lists, reads, updates and deletes a script", async () => {
  const call = await agent();
  expect((await clients[0]!.listTools()).tools.map((tool) => tool.name).sort())
    .toEqual(["add_script", "delete_script", "list_scripts", "read_script", "update_script"]);
  expect((await call("add_script", { title: "Demo", text: "Hello there." })).text).toContain('Added "Demo"');
  expect(JSON.parse((await call("list_scripts")).text)).toMatchObject([{ title: "Demo", characters: 12 }]);
  const { version } = JSON.parse((await call("read_script", { title: "Demo" })).text);
  expect((await call("update_script", { title: "Demo", text: "Bye.", version })).failed).toBe(false);
  expect(JSON.parse((await call("read_script", { title: "Demo" })).text).text).toBe("Bye.\n");
  expect((await call("delete_script", { title: "Demo" })).failed).toBe(false);
  expect(await call("read_script", { title: "Demo" })).toMatchObject({ failed: true });
});

test("several agents at once lose nothing and see no half-written script", async () => {
  const agents = await Promise.all(Array.from({ length: 5 }, agent));
  const text = "word ".repeat(10_000).trim();
  const added = await Promise.all(agents.flatMap((call, a) => Array.from({ length: 8 }, (_, i) => call("add_script", { title: `Script ${a}-${i}`, text }))));
  expect(added.every((result) => !result.failed)).toBe(true);
  const same = await Promise.all(agents.map((call) => call("add_script", { title: "Same", text })));
  expect(same.filter((result) => !result.failed).length).toBe(1);
  const [writes, reads] = await Promise.all([
    Promise.all(agents.map((call, a) => call("update_script", { title: "Same", text: `${a} `.repeat(20_000) }))),
    Promise.all(Array.from({ length: 40 }, (_, i) => agents[i % 5]!("read_script", { title: "Same" }))),
  ]);
  expect(writes.every((result) => !result.failed)).toBe(true);
  for (const read of reads) expect(new Set(JSON.parse(read.text).text.trim().split(" ")).size).toBe(1);
  expect(JSON.parse((await agents[0]!("list_scripts")).text).length).toBe(41);
  expect((await readdir(directory)).filter((name) => name.endsWith(".tmp") || name.startsWith(".lock"))).toEqual([]);
}, 30_000);

test("a client on the older protocol is still served", async () => {
  const server = Bun.spawn([process.execPath, SERVER], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: { ...process.env, SAMOS_TELEPROMPTER_DIR: directory } });
  const send = (message: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "1" } } });
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/list" });
  server.stdin.flush();
  let output = "";
  const decoder = new TextDecoder();
  for await (const chunk of server.stdout) {
    output += decoder.decode(chunk, { stream: true });
    if (output.trim().split("\n").length >= 2 && output.endsWith("\n")) break;
  }
  server.kill();
  const [hello, tools] = output.trim().split("\n").map((line) => JSON.parse(line));
  expect(hello.result.protocolVersion).toBe("2025-06-18");
  expect(tools.result.tools.length).toBe(5);
});
