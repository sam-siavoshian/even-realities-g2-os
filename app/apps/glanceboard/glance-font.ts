import { getFont } from "../../graphics/bdffont";
import type { UiFont } from "../../graphics/image";
import { installedFontPath } from "../../graphics/installed-fonts";
import { TtfFont } from "../../graphics/ttf-font";
import { UiFontOverride } from "../../graphics/ui-fonts";

/**
 * The font Glanceboard widgets paint with: the Glanceboard's own Font
 * setting, or the Display UI font while that is unset. Its small, medium and
 * large roles carry the same line-height guarantees as getDefault*Font.
 */
export const glanceFont = new UiFontOverride("glanceboard.font");

const NUMBER_FONT_FILE = "Roboto-Light.ttf";
const NUMBER_FONT_SIZE = 108;

/** The big clock's font, which no text size setting reaches. */
export function bigNumberFont(): UiFont {
  return TtfFont.load(installedFontPath(NUMBER_FONT_FILE), NUMBER_FONT_SIZE) ?? getFont("terminus32");
}
