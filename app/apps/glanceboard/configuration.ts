import { getBooleanSetting, getStringSetting } from "../../native/settings-store";
import { GLANCE_LAYOUT_DEFAULT, GLANCEBOARD_ENABLED_DEFAULT, glanceLayoutFor, glanceSlotStorage } from "./layout";

/** Whether the current layout has `widgetId` in any slot (configuration only, enabled or not). */
function isGlanceWidgetConfigured(widgetId: string): boolean {
  const layout = glanceLayoutFor(getStringSetting("glanceboard.layout", GLANCE_LAYOUT_DEFAULT));
  return layout.slots.some((_, index) => {
    const { key, defaultChoice } = glanceSlotStorage(layout, index);
    return getStringSetting(key, defaultChoice) === widgetId;
  });
}

/** Configuration-only query usable by workers without loading widget/UI modules. */
export function isTerminalWidgetConfigured(): boolean {
  return isGlanceWidgetConfigured("terminal");
}

/** Whether a card with the weather can show (the clock, the system card): it is in a slot and the Glanceboard is enabled. */
export function isWeatherCardInUse(): boolean {
  return getBooleanSetting("glanceboard.enabled", GLANCEBOARD_ENABLED_DEFAULT)
    && (isGlanceWidgetConfigured("clock") || isGlanceWidgetConfigured("system-card"));
}

/**
 * Whether the T3 Code widget can show: it is in a slot and the Glanceboard is
 * enabled (the T3 worker holds its server connections open only then).
 */
export function isT3CodeWidgetInUse(): boolean {
  return getBooleanSetting("glanceboard.enabled", GLANCEBOARD_ENABLED_DEFAULT) && isGlanceWidgetConfigured("t3code");
}
