#!/usr/bin/env bun
import { homedir } from "node:os";
import { join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createServer } from "./server.ts";
import { ScriptStore } from "./store.ts";

/** Where the teleprompter looks for scripts (see store.ts). */
const directory = process.env.SAMOS_TELEPROMPTER_DIR || join(homedir(), ".samos", "teleprompter");

await createServer(new ScriptStore(directory)).connect(new StdioServerTransport());
