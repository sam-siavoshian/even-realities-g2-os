import type { Terminal as XtermTerminal } from "@xterm/headless";

// xterm-headless expects a few browser globals (navigator for platform
// sniffing, window for timer/scheduling lookups) that the NativeScript
// runtime doesn't define. Provide minimal stand-ins before the library is
// evaluated (hence require, not a hoisted import).
const runtimeGlobal = globalThis as any;
if (typeof runtimeGlobal.navigator === "undefined") {
  runtimeGlobal.navigator = {
    userAgent: "NativeScript",
    platform: "Android",
    language: "en",
    languages: ["en"],
  };
}
if (typeof runtimeGlobal.window === "undefined") {
  runtimeGlobal.window = runtimeGlobal;
}
if (typeof runtimeGlobal.self === "undefined") {
  runtimeGlobal.self = runtimeGlobal;
}
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Terminal } = require("@xterm/headless") as typeof import("@xterm/headless");

const SHOW_CURSOR = 25;

/**
 * Headless terminal emulator for g2mirror streams: feed it the raw
 * VT100/xterm bytes from snapshot/output messages and read back the visible
 * text grid. Formatting (color/bold/inverse) is deliberately dropped for
 * now — we only mirror the text.
 */
export class TerminalEmulator {
  private readonly term: XtermTerminal;
  private showsCursor = true;
  private pendingWrites = 0;

  constructor(
    readonly cols: number,
    readonly rows: number,
  ) {
    this.term = new Terminal({
      cols,
      rows,
      // Retain witnessed lines that scroll off the top; the archive covers
      // everything before this. Matches the wrapper's default history cap.
      scrollback: 10000,
      allowProposedApi: true,
    });
    // xterm doesn't say whether the cursor shows. Observe DECSET/DECRST in its
    // parser so split and combined sequences work too.
    for (const final of ["h", "l"]) {
      this.term.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
        if (params.includes(SHOW_CURSOR)) this.showsCursor = final === "h";
        return false; // let xterm apply the modes
      });
    }
    this.term.parser.registerEscHandler({ final: "c" }, () => {
      this.showsCursor = true;
      return false;
    });
    // A soft reset (DECSTR) shows the cursor again.
    this.term.parser.registerCsiHandler({ intermediates: "!", final: "p" }, () => {
      this.showsCursor = true;
      return false;
    });
  }

  /**
   * Apply terminal bytes. onProcessed fires once the emulator has actually
   * parsed them (xterm buffers writes internally), so schedule repaints there.
   */
  write(data: Uint8Array, onProcessed: () => void): void {
    this.pendingWrites++;
    this.term.write(data, () => {
      this.pendingWrites--;
      onProcessed();
    });
  }

  /** Run once everything written so far is parsed. */
  afterWrites(run: () => void): void {
    if (this.pendingWrites) this.term.write(new Uint8Array(0), run);
    else run();
  }

  dispose(): void {
    this.term.dispose();
  }

  /** Full reset; snapshots are defined as repainting from a cleared screen. */
  reset(): void {
    this.term.reset();
    this.showsCursor = true;
  }

  /** Total lines held (witnessed scrollback + the live screen). */
  bufferLength(): number {
    return this.term.buffer.active.length;
  }

  /** Text of buffer line `index` (0 = oldest retained), trailing space trimmed. */
  lineAt(index: number): string {
    const line = this.term.buffer.active.getLine(index);
    return line ? line.translateToString(true) : "";
  }

  /** Cursor row as an absolute buffer index (baseY + cursorY). */
  cursorRow(): number {
    const buffer = this.term.buffer.active;
    return buffer.baseY + buffer.cursorY;
  }

  cursorCol(): number {
    return this.term.buffer.active.cursorX;
  }

  /** DECTCEM: whether the program shows the cursor. */
  cursorVisible(): boolean {
    return this.showsCursor;
  }

  /** DECCKM: the session asked for application cursor keys (ESC O A rather than ESC [ A). */
  applicationCursorKeys(): boolean {
    return this.term.modes.applicationCursorKeysMode;
  }
}
