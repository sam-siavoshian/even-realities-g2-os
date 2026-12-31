import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

/**
 * Scripts as plain text files in one directory, one file each, named after
 * their title. The SamOS teleprompter reads the same directory over SSH
 * (app/apps/teleprompter/script-feed.ts), so the directory, the
 * extensions and the size limit are shared with it: keep them in sync.
 */
const EXTENSION = ".txt";
/** Also read, for files put there by hand. */
const READABLE = /\.(txt|md)$/i;
export const MAX_SCRIPTS = 200;
/** About two hours of speech. */
export const MAX_TEXT_LENGTH = 100_000;
/** Files put there by hand can be anything; the teleprompter skips bigger ones as well. */
export const MAX_FILE_BYTES = 360_000;
export const MAX_TITLE_LENGTH = 80;
/** File systems allow names of 255 bytes; this leaves room for the trash's prefix. */
const MAX_TITLE_BYTES = 200;
const TRASH = ".trash";
const MAX_TRASHED = 100;
const LOCK = ".lock";
const LOCK_RETRY_MS = 20;
const LOCK_TIMEOUT_MS = 5_000;
/** Every operation takes milliseconds: a lock this old was left by a process that died. */
const LOCK_STALE_MS = 10_000;

export type ScriptInfo = { title: string; characters: number; modified: string };
export type Script = ScriptInfo & { text: string; version: string };

/** A problem to tell the agent about, in words it can act on. */
export class ScriptError extends Error {}

/** Control and invisible direction-override characters: nothing that can be read out. */
const UNREADABLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g;

export function cleanText(raw: string): string {
  const text = raw.replace(/\r\n?/g, "\n").replace(UNREADABLE, "").trim();
  if (!text) throw new ScriptError("The script is empty.");
  if (text.length > MAX_TEXT_LENGTH) {
    throw new ScriptError(`The script has ${text.length} characters; the limit is ${MAX_TEXT_LENGTH}. Split it into parts.`);
  }
  return `${text}\n`;
}

/** A title that is safe as a file name: no separators, no leading dot or dash. */
export function cleanTitle(raw: string): string {
  let title = raw
    .normalize("NFC")
    .replace(UNREADABLE, " ")
    .replace(/[/\\:*?"<>|\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.-]+/, "")
    .replace(READABLE, "")
    .trim();
  title = Array.from(title).slice(0, MAX_TITLE_LENGTH).join("");
  while (Buffer.byteLength(title) > MAX_TITLE_BYTES) title = Array.from(title).slice(0, -1).join("");
  title = title.trim();
  if (!title) throw new ScriptError("The title needs at least one letter or digit.");
  return title;
}

const versionOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const titleOf = (file: string) => file.normalize("NFC").replace(READABLE, "");
const sameTitle = (a: string, b: string) => a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();
const hasCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException)?.code === code;

export class ScriptStore {
  constructor(readonly directory: string) {}

  async list(): Promise<ScriptInfo[]> {
    const infos = await Promise.all((await this.files()).map(async ({ file, modifiedMs }) => {
      const text = await this.readIfThere(file);
      return text === null ? null : { title: titleOf(file), characters: text.trim().length, modifiedMs };
    }));
    return infos
      .filter((info) => info !== null)
      .sort((a, b) => b.modifiedMs - a.modifiedMs)
      .map(({ modifiedMs, ...info }) => ({ ...info, modified: new Date(modifiedMs).toISOString() }));
  }

  async read(title: string): Promise<Script> {
    const { file, modifiedMs } = await this.find(title);
    const text = await this.readIfThere(file);
    if (text === null) throw this.notFound(title);
    return { title: titleOf(file), text, characters: text.trim().length, modified: new Date(modifiedMs).toISOString(), version: versionOf(text) };
  }

  async add(rawTitle: string, rawText: string): Promise<Script> {
    const title = cleanTitle(rawTitle);
    const text = cleanText(rawText);
    await this.locked(async () => {
      const files = await this.files();
      if (files.some(({ file }) => sameTitle(titleOf(file), title))) {
        throw new ScriptError(`There is already a script called "${title}". Use update_script to replace it, or pick another title.`);
      }
      if (files.length >= MAX_SCRIPTS) throw new ScriptError(`There are already ${MAX_SCRIPTS} scripts. Delete some first.`);
      await this.write(title + EXTENSION, text);
    });
    return this.read(title);
  }

  /** Replace a script's text; the old text goes to the trash. `version` refuses to overwrite a change made since it was read. */
  async update(rawTitle: string, rawText: string, version?: string): Promise<Script> {
    const text = cleanText(rawText);
    const title = await this.locked(async () => {
      const { file } = await this.find(rawTitle);
      const old = await this.readIfThere(file);
      if (old === null) throw this.notFound(rawTitle);
      if (version !== undefined && version !== versionOf(old)) {
        throw new ScriptError(`"${titleOf(file)}" was changed since you read it. Read it again, then update.`);
      }
      await this.write(join(TRASH, this.trashName(file)), old);
      await this.write(file, text);
      await this.pruneTrash();
      return titleOf(file);
    });
    return this.read(title);
  }

  /** Move a script to the trash. */
  async delete(rawTitle: string): Promise<string> {
    return this.locked(async () => {
      const { file } = await this.find(rawTitle);
      await rename(join(this.directory, file), join(this.directory, TRASH, this.trashName(file)));
      await this.pruneTrash();
      return titleOf(file);
    });
  }

  /** The script files there are. Only what the directory itself lists is ever opened, never a path from a title. */
  private async files(): Promise<{ file: string; modifiedMs: number }[]> {
    let names: string[];
    try {
      names = await readdir(this.directory);
    } catch (error) {
      if (hasCode(error, "ENOENT")) return [];
      throw error;
    }
    const files = await Promise.all(names.filter((name) => READABLE.test(name) && !name.startsWith(".")).map(async (file) => {
      try {
        const info = await lstat(join(this.directory, file));
        return info.isFile() && info.size <= MAX_FILE_BYTES ? { file, modifiedMs: info.mtimeMs } : null;
      } catch (error) {
        if (hasCode(error, "ENOENT")) return null;
        throw error;
      }
    }));
    return files.filter((file) => file !== null);
  }

  private async find(rawTitle: string): Promise<{ file: string; modifiedMs: number }> {
    const files = await this.files();
    const wanted = rawTitle.trim();
    const found = files.find(({ file }) => file === wanted || sameTitle(titleOf(file), wanted))
      ?? files.find(({ file }) => sameTitle(titleOf(file), cleanTitle(wanted)));
    if (!found) throw this.notFound(rawTitle);
    return found;
  }

  private notFound(title: string): ScriptError {
    return new ScriptError(`There is no script called "${title.slice(0, MAX_TITLE_LENGTH)}". list_scripts shows what there is.`);
  }

  private async readIfThere(file: string): Promise<string | null> {
    try {
      return (await readFile(join(this.directory, file), "utf8")).replace(/\r\n?/g, "\n");
    } catch (error) {
      if (hasCode(error, "ENOENT")) return null;
      throw error;
    }
  }

  /** All or nothing: a reader sees the old file or the new one, never half of one. */
  private async write(file: string, text: string): Promise<void> {
    const temporary = join(this.directory, `.${randomUUID()}.tmp`);
    try {
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(text, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, join(this.directory, file));
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  private trashName(file: string): string {
    return `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 4)} ${file}`;
  }

  private async pruneTrash(): Promise<void> {
    const trash = join(this.directory, TRASH);
    // Names start with the time they were put there.
    const old = (await readdir(trash)).sort().slice(0, -MAX_TRASHED);
    await Promise.all(old.map((name) => rm(join(trash, name), { force: true })));
  }

  /** One change at a time, across every agent's own copy of this server. */
  private async locked<T>(change: () => Promise<T>): Promise<T> {
    await mkdir(join(this.directory, TRASH), { recursive: true, mode: 0o700 });
    const lock = join(this.directory, LOCK);
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    for (;;) {
      try {
        await mkdir(lock);
        break;
      } catch (error) {
        if (!hasCode(error, "EEXIST")) throw error;
      }
      await this.clearStaleLock(lock);
      if (Date.now() > deadline) throw new ScriptError("Another agent is changing the scripts. Try again in a moment.");
      await Bun.sleep(LOCK_RETRY_MS);
    }
    try {
      return await change();
    } finally {
      await rm(lock, { recursive: true, force: true });
    }
  }

  private async clearStaleLock(lock: string): Promise<void> {
    try {
      if (Date.now() - (await stat(lock)).mtimeMs < LOCK_STALE_MS) return;
      // Renamed first: of several waiting, only one gets to remove it, and never a new lock.
      const stale = `${lock}-${randomUUID()}`;
      await rename(lock, stale);
      await rm(stale, { recursive: true, force: true });
    } catch (error) {
      if (!hasCode(error, "ENOENT")) throw error;
    }
  }
}
