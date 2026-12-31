import type { GrayImage, UiFont } from "../graphics/image";
import { truncateText } from "../graphics/textwrap";
import { centeredTextY } from "./metrics";
import { scaledUi } from "../graphics/ui-scale";

const GAP = 10;
const PADDING_X = 14;
const PADDING_Y = 7;
const RADIUS = 9;
const FILL = 1;
const SELECTED_FILL = 40;
const STROKE = 60;
const SELECTED_STROKE = 255;
/** Selected, but input goes elsewhere. */
const UNFOCUSED_STROKE = 110;
const TEXT = 185;
const SELECTED_TEXT = 255;
/** A mark beside a label: a triangle this wide at its base and half as high, this far from it. */
const MARK_WIDTH = 12;
const MARK_GAP = 8;

export type RowButton = {
  label: string;
  /** Which way to swipe for it, shown before the label. */
  mark?: "up" | "down";
};

export function buttonRowHeight(font: UiFont): number {
  return font.lineHeight + 2 * scaledUi(PADDING_Y);
}

/** Buttons side by side across `width`, as many as fit around the selected one; `selected` -1 for none. */
export function drawButtonRow(image: GrayImage, font: UiFont, buttons: readonly RowButton[], selected: number,
    box: { x: number; y: number; width: number; maxButtonWidth?: number }, focused = true): void {
  if (!buttons.length) return;
  const gap = scaledUi(GAP), paddingX = scaledUi(PADDING_X);
  const widest = Math.max(...buttons.map((button) => contentWidth(font, button))) + 2 * paddingX;
  const fitting = Math.max(1, Math.min(buttons.length, Math.floor((box.width + gap) / (widest + gap))));
  const first = Math.max(0, Math.min(selected - fitting + 1, buttons.length - fitting));
  const share = Math.floor((box.width - gap * (fitting - 1)) / fitting);
  const width = Math.min(share, Math.max(widest, box.maxButtonWidth ?? share));
  const height = buttonRowHeight(font);
  for (let index = first; index < first + fitting; index++) {
    const button = buttons[index]!, isSelected = index === selected;
    const x = box.x + (index - first) * (width + gap);
    image.fillRoundedRect(x, box.y, width, height, isSelected && focused ? SELECTED_FILL : FILL, RADIUS);
    image.drawRoundedRect(x, box.y, width, height, isSelected ? (focused ? SELECTED_STROKE : UNFOCUSED_STROKE) : STROKE, RADIUS);
    const value = isSelected ? SELECTED_TEXT : TEXT;
    const markSpace = button.mark ? scaledUi(MARK_WIDTH + MARK_GAP) : 0;
    const label = truncateText(font, button.label, width - 2 * paddingX - markSpace);
    const left = x + Math.round((width - markSpace - font.measureText(label)) / 2);
    if (button.mark) drawMark(image, button.mark, left, box.y + height / 2, value);
    image.drawText(font, left + markSpace, centeredTextY(font, box.y, height), label, value);
  }
}

function contentWidth(font: UiFont, button: RowButton): number {
  return Math.ceil(font.measureText(button.label)) + (button.mark ? scaledUi(MARK_WIDTH + MARK_GAP) : 0);
}

function drawMark(image: GrayImage, way: "up" | "down", x: number, centerY: number, value: number): void {
  const width = scaledUi(MARK_WIDTH), rows = Math.floor(width / 2);
  const top = Math.round(centerY - rows / 2);
  for (let row = 0; row < rows; row++) {
    const inset = way === "up" ? rows - 1 - row : row;
    image.fillRect(x + inset, top + row, width - 2 * inset, 1, value);
  }
}
