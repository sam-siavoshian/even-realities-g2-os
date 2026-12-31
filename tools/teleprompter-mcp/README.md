# SamOS teleprompter MCP

A local MCP server (stdio, no network) through which agents put scripts on the SamOS Teleprompter.

Scripts are text files in `~/.samos/teleprompter`, one per title. The phone reads that folder over the SSH connection the Terminal app has to this computer, while the Teleprompter's list is open. Replaced and deleted scripts go to `.trash` in the same folder, which keeps the last 100.

Tools: `add_script`, `list_scripts`, `read_script`, `update_script`, `delete_script`.

    bun install --frozen-lockfile
    bun test
    claude mcp add --scope user teleprompter -- "$(command -v bun)" "$PWD/src/index.ts"

`SAMOS_TELEPROMPTER_DIR` points it at another folder (the tests use this).
