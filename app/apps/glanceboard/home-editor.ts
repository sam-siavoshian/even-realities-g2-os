import { GrayImage } from "../../graphics/image";
import { getDefaultSmallFont } from "../../graphics/ui-fonts";
import type { InputEvent } from "../../ui/gestures";
import type { Layer, LayerContext } from "../../ui/layers";
import { drawRightValueMenuItem, drawSelectionHighlight, openModalMenu, type MenuItem } from "../../ui/menu";
import { GlanceBoard } from "./board";
import { clearConflictingSlots, glanceSlotSettings, type GlanceSlotChoice } from "./glanceboard-settings";
import { HOME_LAYOUT, type GlanceSlotRect } from "./layout";
import { getShortcuts, setShortcut, shortcutApps, SHORTCUT_COUNT } from "./shortcuts";
import { findGlanceWidget } from "./widgets";
import { shortcutRect } from "./widgets/shortcuts-widget";

const FRAME_INSET = 2;
const FRAME_RADIUS = 10;
const EMPTY_VALUE = 120;
const TAG_PADDING = 6;
const TAG_OVERLAP = 2;
const EMPTY_LABEL = "+ Add";

/** Something on the look-up screen to change: where it is, what it is called, and its choices. */
type Part = { label: string; rect: GlanceSlotRect; isEmpty: () => boolean; open: (ctx: LayerContext) => void };

function choiceRow(label: string, current: boolean, choose: () => void): MenuItem {
  return {
    label,
    onSelect: (ctx) => { choose(); ctx.stack.pop(); },
    render: ({ image, x, y, width }) => drawRightValueMenuItem(image, getDefaultSmallFont(), x, y, width, label, current ? "On screen" : ""),
  };
}

function slotParts(): Part[] {
  return glanceSlotSettings(HOME_LAYOUT).flatMap((setting, index): Part[] => {
    const slot = HOME_LAYOUT.slots[index]!;
    if (slot.holds === "shortcuts" && setting.get() !== "none") return shortcutParts(slot.rect);
    const choose = (choice: GlanceSlotChoice): void => {
      setting.set(choice);
      clearConflictingSlots(HOME_LAYOUT, index, choice);
    };
    return [{
      label: slot.label,
      rect: slot.rect,
      isEmpty: () => setting.get() === "none",
      open: (ctx) => {
        const current = setting.get();
        const rows = setting.values.map((choice) => choiceRow(setting.displayValue(choice), choice === current, () => choose(choice)));
        openModalMenu(ctx, slot.label, [...rows, ...(findGlanceWidget(current)?.settingsMenuItems?.() ?? [])],
          Math.max(0, setting.values.indexOf(current)));
      },
    }];
  });
}

function shortcutParts(row: GlanceSlotRect): Part[] {
  return Array.from({ length: SHORTCUT_COUNT }, (_, index): Part => {
    const rect = shortcutRect(row.width, row.height, index);
    return {
      label: `Shortcut ${index + 1}`,
      rect: { ...rect, x: row.x + rect.x, y: row.y + rect.y },
      isEmpty: () => !getShortcuts()[index],
      open: (ctx) => {
        const current = getShortcuts()[index]?.appId ?? null;
        const apps = [...shortcutApps()].sort((a, b) => a.label.localeCompare(b.label));
        openModalMenu(ctx, `Shortcut ${index + 1}`, [
          choiceRow("Empty", current === null, () => setShortcut(index, null)),
          ...apps.map((app) => choiceRow(app.label, app.appId === current, () => setShortcut(index, app.appId))),
        ], 1 + apps.findIndex((app) => app.appId === current));
      },
    };
  });
}

/**
 * The look-up screen itself, live, with a frame around one part of it: scroll
 * moves the frame, a tap changes what is in it, and it changes in place.
 */
export class HomeEditorLayer implements Layer {
  readonly acceptsDirectional = true;
  private readonly board: GlanceBoard;
  private selected = 0;

  constructor(requestRender: () => void, private readonly onClose: () => void) {
    this.board = new GlanceBoard(requestRender, HOME_LAYOUT);
    this.board.start();
  }

  onRemoved(): void {
    this.board.stop();
    this.onClose();
  }

  paint(ctx: LayerContext): GrayImage {
    const { width, height } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    const font = getDefaultSmallFont();
    const parts = slotParts();
    this.selected = Math.min(this.selected, parts.length - 1);
    const part = parts[this.selected]!;
    // A window shorter than the screen follows the frame.
    const left = Math.round((width - HOME_LAYOUT.width) / 2);
    const overflow = Math.max(0, HOME_LAYOUT.height - height);
    const top = overflow ? -Math.max(0, Math.min(overflow, part.rect.y + part.rect.height - height)) : 0;

    const { rect } = part;
    drawSelectionHighlight(image, left + rect.x + FRAME_INSET, top + rect.y, rect.width - 2 * FRAME_INSET, rect.height,
      ctx.stack.isFocused(), FRAME_RADIUS);
    const board = this.board.paint();
    image.bitBlt(board, left, top, { transparentZero: true });
    board.copyDrawsInto(image, left, top);
    for (const { rect: area, isEmpty } of parts) {
      if (!isEmpty()) continue;
      image.drawText(font, left + area.x + Math.round((area.width - font.measureText(EMPTY_LABEL)) / 2),
        top + area.y + Math.round((area.height - font.lineHeight) / 2), EMPTY_LABEL, EMPTY_VALUE);
    }
    // The frame's name, in the gap above it; the top one has none, so on its lower edge.
    const tagWidth = font.measureText(part.label) + 2 * TAG_PADDING;
    const tagX = left + rect.x + Math.round((rect.width - tagWidth) / 2);
    const tagHeight = font.lineHeight + 2;
    const above = top + rect.y - tagHeight + TAG_OVERLAP;
    const tagY = above >= 0 ? above : top + rect.y + rect.height - TAG_OVERLAP;
    image.fillRoundedRect(tagX, tagY, tagWidth, tagHeight, 255, 4);
    image.drawText(font, tagX + TAG_PADDING, tagY + 1, part.label, 1);
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    const parts = slotParts();
    switch (event.type) {
      case "scroll-down":
      case "swipe-down":
      case "swipe-right":
        this.selected = (this.selected + 1) % parts.length;
        return;
      case "scroll-up":
      case "swipe-up":
      case "swipe-left":
        this.selected = (this.selected + parts.length - 1) % parts.length;
        return;
      case "click":
        parts[Math.min(this.selected, parts.length - 1)]!.open(ctx);
        return;
      case "double-click":
        ctx.stack.pop();
        return;
      default:
        return;
    }
  }
}
