import { getBooleanSetting, getStringSetting } from "../../native/settings-store";
import { DEFAULT_QUADRANT_CHOICES, GLANCEBOARD_ENABLED_DEFAULT, QUADRANT_LAYOUT, SIX_SLOT_LAYOUT } from "./layout";

/** Whether the current layout has `widgetId` in any slot (configuration only, enabled or not). */
function isGlanceWidgetConfigured(widgetId: string): boolean {
  const layout = getStringSetting("glanceboard.layout", "2x2") === "2x3" ? SIX_SLOT_LAYOUT : QUADRANT_LAYOUT;
  // Both layouts store their slots under the original quadrants key.
  return layout.slots.some((_, index) =>
    getStringSetting(`glanceboard.${QUADRANT_LAYOUT.id}.slot.${index}`, DEFAULT_QUADRANT_CHOICES[index] ?? "none") === widgetId);
}

/** Configuration-only query usable by workers without loading widget/UI modules. */
export function isTerminalWidgetConfigured(): boolean {
  return isGlanceWidgetConfigured("terminal");
}

/** Whether the system card can show: it is in a slot and the Glanceboard is enabled. */
export function isSystemCardWidgetInUse(): boolean {
  return getBooleanSetting("glanceboard.enabled", GLANCEBOARD_ENABLED_DEFAULT) && isGlanceWidgetConfigured("system-card");
}

/**
 * Whether the T3 Code widget can show: it is in a slot and the Glanceboard is
 * enabled (the T3 worker holds its server connections open only then).
 */
export function isT3CodeWidgetInUse(): boolean {
  return getBooleanSetting("glanceboard.enabled", GLANCEBOARD_ENABLED_DEFAULT) && isGlanceWidgetConfigured("t3code");
}
