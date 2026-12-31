import type { BatteryDevice } from "../../../graphics/battery";
import { renderSvgIcon } from "../../../graphics/icons";
import type { GrayImage, UiFont } from "../../../graphics/image";
import { weatherBridge } from "../../../native/weather";
import { formatClockDate, formatClockTime } from "../../../ui/clock-format";
import { enumSettingMenuItem, onAnySettingChanged, timeFormatSetting, toggleSettingMenuItem } from "../../../ui/dashboard-settings";
import type { MenuItem } from "../../../ui/menu";
import { drawWeatherReading, measureWeatherReading, weatherReading } from "../../weather/weather-icons";
import { weatherShowOnSystemCardSetting } from "../../weather/weather-settings";
import { readBatteries, type BatteryReading } from "../batteries";
import { bigNumberFont, glanceFont } from "../glance-font";
import { onEveryMinute } from "../minute-tick";
import type { GlanceWidget } from "../widget";

const PAD = 10;
const TIME_VALUE = 255;
const SUFFIX_GAP = 8;
const DATE_VALUE = 215;
const WEATHER_VALUE = 215;
const ROW_GAP = 8;
const DEVICE_ICON_SIZE = 20;
const DEVICE_GAP = 5;
// Lucide icons (ISC licensed), verbatim like those in graphics/icons.ts; the ring is ours.
const DEVICE_SVGS: Record<BatteryDevice, string> = {
  phone: '<svg viewBox="0 0 24 24" fill="none"><rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/></svg>',
  watch: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="6"/><path d="M12 10v2.2l1.6 1"/><path d="m16.13 7.66-.81-4.05a2 2 0 0 0-2-1.61h-2.68a2 2 0 0 0-2 1.61l-.78 4.05"/><path d="m7.88 16.36.8 4a2 2 0 0 0 2 1.61h2.72a2 2 0 0 0 2-1.61l.81-4.05"/></svg>',
  glasses: '<svg viewBox="0 0 24 24" fill="none"><circle cx="6" cy="15" r="4"/><circle cx="18" cy="15" r="4"/><path d="M14 15a2 2 0 0 0-2-2 2 2 0 0 0-2 2"/><path d="M2.5 13 5 7c.7-1.3 1.4-2 3-2"/><path d="M21.5 13 19 7c-.7-1.3-1.5-2-3-2"/></svg>',
  ring: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4.5"/></svg>',
};
const BATTERY_GAP = 16;
const BATTERY_VALUE = 230;
/** At or under this the charge has a frame, as a warning. */
const LOW_PERCENT = 20;
const FRAME_X = 5;
const FRAME_Y = 3;
const FRAME_RADIUS = 6;
const CHARGING_MARK = "+";

/** The clock's rows in the editor. */
export function clockSettingsMenuItems(): MenuItem[] {
  return [
    enumSettingMenuItem(timeFormatSetting),
    toggleSettingMenuItem(weatherShowOnSystemCardSetting, { label: "Weather" }),
  ];
}

function deviceIcon(device: BatteryDevice): GrayImage | null {
  return renderSvgIcon(`battery-${device}`, DEVICE_SVGS[device], DEVICE_ICON_SIZE);
}


/** The time as big as the look-up screen allows, with the date, the weather and every battery beside it. */
export class ClockWidget implements GlanceWidget {
  private stops: (() => void)[] = [];

  start(requestRender: () => void): void {
    this.stop();
    this.stops = [
      onEveryMinute(requestRender),
      onAnySettingChanged(requestRender),
      weatherBridge.onStateChange(() => requestRender()),
    ];
  }

  stop(): void {
    for (const stop of this.stops.splice(0)) stop();
  }

  paint(image: GrayImage): void {
    const now = new Date();
    const medium = glanceFont.medium();
    const large = glanceFont.large();
    const [time = "", suffix = ""] = formatClockTime(now).split(" ");
    const big = bigNumberFont();
    image.drawText(big, PAD, Math.round((image.height - big.lineHeight) / 2), time, TIME_VALUE);
    if (suffix) {
      image.drawText(medium, PAD + big.measureText(time) + SUFFIX_GAP, PAD, suffix, DATE_VALUE);
    }

    const right = image.width - PAD;
    const weather = weatherShowOnSystemCardSetting.get() ? weatherReading(weatherBridge.snapshot(), now.getTime()) : null;
    const batteries = readBatteries();
    const deviceHeight = Math.max(medium.lineHeight, DEVICE_ICON_SIZE);
    const rows = [large.lineHeight, ...(weather ? [large.lineHeight] : []), ...(batteries.length ? [deviceHeight] : [])];
    let y = Math.round((image.height - rows.reduce((sum, height) => sum + height, 0) - ROW_GAP * (rows.length - 1)) / 2);

    const date = formatClockDate(now);
    image.drawText(large, right - large.measureText(date), y, date, DATE_VALUE);
    y += large.lineHeight + ROW_GAP;
    if (weather) {
      const iconSize = large.lineHeight;
      const width = Math.ceil(measureWeatherReading(weather, large, iconSize));
      drawWeatherReading(image, weather, large, iconSize, right - width, y, large.lineHeight, WEATHER_VALUE);
      y += large.lineHeight + ROW_GAP;
    }
    drawBatteries(image, medium, batteries, right, y, deviceHeight);
  }
}

function drawBatteries(image: GrayImage, font: UiFont, batteries: readonly BatteryReading[], right: number, top: number, height: number): void {
  let x = right;
  for (const battery of [...batteries].reverse()) {
    const text = `${battery.percent}%${battery.charging ? CHARGING_MARK : ""}`;
    const low = battery.percent <= LOW_PERCENT && !battery.charging;
    const left = x - font.measureText(text) - DEVICE_GAP - DEVICE_ICON_SIZE;
    if (low) image.drawRoundedRect(left - FRAME_X, top - FRAME_Y, x - left + 2 * FRAME_X, height + 2 * FRAME_Y, TIME_VALUE, FRAME_RADIUS);
    image.drawText(font, left + DEVICE_ICON_SIZE + DEVICE_GAP, top + Math.round((height - font.lineHeight) / 2), text, low ? TIME_VALUE : BATTERY_VALUE);
    const icon = deviceIcon(battery.device);
    if (icon) image.drawImage(icon, left, top + Math.round((height - icon.height) / 2));
    x = left;
    x -= BATTERY_GAP;
  }
}
