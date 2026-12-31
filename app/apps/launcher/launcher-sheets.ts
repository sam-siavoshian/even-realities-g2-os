/** The menus and pages the launcher's edit mode opens over its grid. */
import { truncateText } from "../../graphics/textwrap";
import { getDefaultSmallFont } from "../../graphics/ui-fonts";
import { GESTURE_CLICK, GESTURE_DOUBLE_CLICK, GESTURE_LONG_PRESS, gestureHints } from "../../ui/gestures";
import { type LayerContext } from "../../ui/layers";
import { drawToggleMenuItem, MenuLayer, type MenuItem, submenuItem } from "../../ui/menu";
import { shell } from "../../ui/shell/shell";
import { WindowMenuLayer } from "../../ui/window-menu";

/** A row that acts and closes the menus, or with `opensMore` leads on to another one, which back returns from. */
export function sheetItem(label: string, run: (ctx: LayerContext) => void | Promise<void>, opensMore = false): MenuItem {
  if (opensMore) return submenuItem(label, run);
  return {
    label,
    onSelect: (ctx) => {
      ctx.stack.clearToBase();
      return run(ctx);
    },
  };
}

/** A row that asks once before it acts; `note` says what it means. */
export function confirmItem(label: string, question: string, note: string, run: () => void | Promise<void>): MenuItem {
  return submenuItem(label, (ctx) => ctx.stack.push(new WindowMenuLayer(question, [
    sheetItem(label, run),
    { label: "Cancel", onSelect: (inner) => inner.stack.pop() },
  ], false, note)));
}

/** Asks for a folder's name: one of the suggested, or a spoken one. */
export class FolderNameLayer extends WindowMenuLayer {
  constructor(suggestions: readonly string[], readonly onNamed: (name: string) => void, private readonly onClosed: () => void) {
    super("Name", [
      ...suggestions.map((name): MenuItem => ({ label: name, onSelect: () => onNamed(name) })),
      { label: "Say a name", onSelect: () => { shell.startVoiceInput(); } },
    ], false, gestureHints([[GESTURE_LONG_PRESS, "say a name"]]));
  }

  onRemoved(): void {
    this.onClosed();
  }
}

/** Room a row leaves for its switch. */
const SWITCH_WIDTH = 48;

export type AppSwitches = {
  isOn: (appId: string) => boolean;
  set: (appId: string, isOn: boolean) => void;
  onClosed?: () => void;
};

/** A page of apps, each with a switch. */
export class AppSwitchesLayer extends MenuLayer {
  constructor(title: string, apps: ReadonlyArray<{ appId: string; label: string }>, private readonly switches: AppSwitches) {
    super(title, apps.map(({ appId, label }): MenuItem => ({
      label,
      onSelect: () => switches.set(appId, !switches.isOn(appId)),
      render: ({ image, x, y, width, selected, text }) => {
        const font = getDefaultSmallFont();
        drawToggleMenuItem(image, font, x, y, width, truncateText(font, text, width - SWITCH_WIDTH), switches.isOn(appId), selected);
      },
    })), { page: true, footer: gestureHints([[GESTURE_CLICK, "on or off"], [GESTURE_DOUBLE_CLICK, "done"]]) });
  }

  onRemoved(): void {
    this.switches.onClosed?.();
  }
}
