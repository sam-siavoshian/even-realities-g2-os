import { type GlanceWidgetDefinition, type GlanceWidgetId } from "../widget";
import { CalendarWidget } from "./calendar-widget";
import { CompassWidget } from "./compass-widget";
import { MusicWidget, musicSettingsMenuItems } from "./music-widget";
import { NightscoutWidget } from "./nightscout-widget";
import { SystemCardWidget, systemCardSettingsMenuItems } from "./system-card";
import { T3CodeWidget } from "./t3code-widget";
import { TerminalWidget } from "./terminal-widget";
import { ClockWidget, clockSettingsMenuItems } from "./clock-widget";
import { HealthWidget } from "./health-widget";
import { NotificationsWidget } from "./notifications-widget";
import { ShortcutsWidget } from "./shortcuts-widget";

/** Every widget a board slot can hold. */
export const GLANCE_WIDGETS: readonly GlanceWidgetDefinition[] = [
  { id: "system-card", label: "System card", settingsMenuItems: systemCardSettingsMenuItems, create: () => new SystemCardWidget() },
  { id: "calendar", label: "Calendar", tall: true, create: () => new CalendarWidget() },
  { id: "terminal", label: "Terminal", tall: true, onlyWhileShowing: true, create: () => new TerminalWidget() },
  { id: "t3code", label: "T3 Code", tall: true, create: () => new T3CodeWidget() },
  { id: "nightscout", label: "Nightscout", create: () => new NightscoutWidget() },
  { id: "compass", label: "Compass", onlyWhileShowing: true, create: () => new CompassWidget() },
  { id: "music", label: "Music", onlyWhileShowing: true, settingsMenuItems: musicSettingsMenuItems, create: () => new MusicWidget() },
  { id: "health", label: "Health", create: () => new HealthWidget() },
  { id: "notifications", label: "Notifications", tall: true, onlyWhileShowing: true, create: () => new NotificationsWidget() },
  { id: "clock", label: "Clock", settingsMenuItems: clockSettingsMenuItems, create: () => new ClockWidget() },
  { id: "shortcuts", label: "Shortcuts", create: () => new ShortcutsWidget() },
];

export function findGlanceWidget(id: GlanceWidgetId | (string & {})): GlanceWidgetDefinition | null {
  return GLANCE_WIDGETS.find((widget) => widget.id === id) ?? null;
}

/** Whether a slot choice may span two vertically adjacent slots (see GlanceWidgetDefinition.tall). */
export function glanceWidgetSpans(choice: string): boolean {
  return Boolean(findGlanceWidget(choice)?.tall);
}
