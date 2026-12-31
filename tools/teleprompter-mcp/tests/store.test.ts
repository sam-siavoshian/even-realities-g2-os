import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanTitle, MAX_FILE_BYTES, MAX_SCRIPTS, MAX_TEXT_LENGTH, ScriptStore } from "../src/store.ts";

let root: string;
let directory: string;
let store: ScriptStore;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "teleprompter-"));
  directory = join(root, "scripts");
  store = new ScriptStore(directory);
});
afterEach(() => rm(root, { recursive: true, force: true }));

test("a script is a readable text file named after its title", async () => {
  await store.add("Team meeting", "Hello.\r\n\r\nWelcome.");
  expect(await readFile(join(directory, "Team meeting.txt"), "utf8")).toBe("Hello.\n\nWelcome.\n");
  expect((await store.list()).map(({ title, characters }) => [title, characters])).toEqual([["Team meeting", 16]]);
  expect((await store.read("team meeting")).text).toBe("Hello.\n\nWelcome.\n");
});

test("Farsi titles and text survive", async () => {
  await store.add("سخنرانی من", "سلام، می‌خواهم شروع کنم.");
  expect((await store.read("سخنرانی من")).text).toBe("سلام، می‌خواهم شروع کنم.\n");
});

test("no title reaches outside the folder", async () => {
  await writeFile(join(root, "secret.txt"), "secret");
  for (const title of ["../secret", "../../etc/passwd", "/etc/passwd", "..", "a/../../secret", "secret\u0000.txt", ".lock", "-rf", "$(touch x)", "`id`", "C:\\x"]) {
    const added = await store.add(title, "x").catch((error) => error);
    if (!(added instanceof Error)) expect(added.title).not.toMatch(/[/\\\u0000]|^[.-]/);
  }
  expect((await readdir(root)).sort()).toEqual(["scripts", "secret.txt"]);
  expect(await readFile(join(root, "secret.txt"), "utf8")).toBe("secret");
  await expect(store.read("../secret.txt")).resolves.toMatchObject({ text: "x\n" });
  expect(cleanTitle("  a / b\n.md")).toBe("a b");
  expect(() => cleanTitle("../..")).toThrow("letter or digit");
});

test("links, folders and other files are left alone", async () => {
  await store.add("Real", "x");
  await writeFile(join(root, "secret"), "secret");
  await symlink(join(root, "secret"), join(directory, "Link.txt"));
  await mkdir(join(directory, "Folder.txt"));
  await writeFile(join(directory, "notes.pdf"), "x");
  await writeFile(join(directory, "Huge.txt"), "x".repeat(MAX_FILE_BYTES + 1));
  expect((await store.list()).map((script) => script.title)).toEqual(["Real"]);
  await expect(store.read("Link")).rejects.toThrow("no script");
  await expect(store.delete("Folder")).rejects.toThrow("no script");
});

test("empty and oversized scripts and names are refused or cut", async () => {
  await expect(store.add("A", " \n\u0007 ")).rejects.toThrow("empty");
  await expect(store.add("A", "x".repeat(MAX_TEXT_LENGTH + 1))).rejects.toThrow("limit");
  expect(Buffer.byteLength((await store.add("🎤".repeat(300), "x")).title)).toBeLessThanOrEqual(200);
  expect((await store.add("Long", "ب".repeat(MAX_TEXT_LENGTH))).characters).toBe(MAX_TEXT_LENGTH);
  expect((await store.list()).length).toBe(2);
});

test("the number of scripts is limited", async () => {
  await mkdir(directory, { recursive: true });
  await Promise.all(Array.from({ length: MAX_SCRIPTS }, (_, i) => writeFile(join(directory, `${i}.txt`), "x")));
  await expect(store.add("One more", "x")).rejects.toThrow("Delete some");
});

test("an existing title is not overwritten by adding", async () => {
  await store.add("Pitch", "one");
  await expect(store.add("PITCH", "two")).rejects.toThrow("already");
  expect((await store.read("Pitch")).text).toBe("one\n");
});

test("replaced and deleted texts are in the trash", async () => {
  const { version } = await store.add("Pitch", "one");
  await store.update("Pitch", "two", version);
  await expect(store.update("Pitch", "three", version)).rejects.toThrow("changed since");
  await store.delete("pitch");
  const trash = join(directory, ".trash");
  const texts = await Promise.all((await readdir(trash)).map((name) => readFile(join(trash, name), "utf8")));
  expect(texts.sort()).toEqual(["one\n", "two\n"]);
  expect(await store.list()).toEqual([]);
  await expect(store.delete("Pitch")).rejects.toThrow("no script");
  await store.add("Pitch", "again");
});

test("a lock left by a process that died is cleared", async () => {
  await mkdir(join(directory, ".lock"), { recursive: true });
  const old = new Date(Date.now() - 60_000);
  await utimes(join(directory, ".lock"), old, old);
  await store.add("A", "x");
  expect(await readdir(directory)).toEqual(expect.not.arrayContaining([".lock"]));
});
