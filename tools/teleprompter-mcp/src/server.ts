import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { MAX_TEXT_LENGTH, MAX_TITLE_LENGTH, ScriptError, ScriptStore } from "./store.ts";

const INSTRUCTIONS =
  "Scripts for the user's teleprompter, read out loud from their smart glasses. " +
  "Write them as spoken words: plain text, short sentences, a blank line between thoughts, no headings, lists, links or stage directions.";

const title = z.string().min(1).max(500).describe("The script's title, as list_scripts shows it");
const text = z.string().min(1).describe(`The words to say, as plain text, at most ${MAX_TEXT_LENGTH} characters. Any language`);

/** Run a tool; a ScriptError is an answer for the agent, anything else says only that it failed. */
async function answer(run: () => Promise<string>) {
  try {
    return { content: [{ type: "text" as const, text: await run() }] };
  } catch (error) {
    if (!(error instanceof ScriptError)) console.error(error);
    const message = error instanceof ScriptError ? error.message : "The script folder could not be read or written.";
    return { content: [{ type: "text" as const, text: message }], isError: true };
  }
}

export function createServer(store: ScriptStore): McpServer {
  const server = new McpServer({ name: "samos-teleprompter", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  server.registerTool("add_script", {
    title: "Add a script",
    description: "Put a new script on the user's teleprompter. It shows up on their glasses within seconds of opening Teleprompter.",
    inputSchema: z.object({
      title: z.string().min(1).max(500).describe(`A short title to find it by, at most ${MAX_TITLE_LENGTH} characters`),
      text,
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, (input) => answer(async () => {
    const script = await store.add(input.title, input.text);
    return `Added "${script.title}" to the teleprompter (${script.characters} characters, version ${script.version}).`;
  }));

  server.registerTool("list_scripts", {
    title: "List the scripts",
    description: "The scripts on the user's teleprompter, newest first.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => answer(async () => JSON.stringify(await store.list(), null, 2)));

  server.registerTool("read_script", {
    title: "Read a script",
    description: "A script's text and version.",
    inputSchema: z.object({ title }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, (input) => answer(async () => JSON.stringify(await store.read(input.title), null, 2)));

  server.registerTool("update_script", {
    title: "Replace a script's text",
    description: "Replace the whole text of a script. The old text is kept in the trash folder.",
    inputSchema: z.object({
      title,
      text,
      version: z.string().optional().describe("The version read_script gave; the update is refused if someone changed the script since"),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (input) => answer(async () => {
    const script = await store.update(input.title, input.text, input.version);
    return `Updated "${script.title}" (${script.characters} characters, version ${script.version}).`;
  }));

  server.registerTool("delete_script", {
    title: "Delete a script",
    description: "Take a script off the teleprompter. It is moved to the trash folder, not erased.",
    inputSchema: z.object({ title }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, (input) => answer(async () => `Moved "${await store.delete(input.title)}" to the trash.`));

  return server;
}
