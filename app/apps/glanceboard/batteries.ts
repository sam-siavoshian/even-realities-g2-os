import type { BatteryDevice } from "../../graphics/battery";
import { readPhoneBatteryState } from "../../native/phone-battery";
import { glassesModelName } from "../../ui/dashboard-settings";
import { shell } from "../../ui/shell/shell";

export type BatteryReading = { label: string; device: BatteryDevice; percent: number; charging: boolean };

/** Every battery with a known charge: phone, watch, glasses, ring. */
export function readBatteries(): BatteryReading[] {
  const readings: BatteryReading[] = [];
  const add = (label: string, device: BatteryDevice, percent: number | null | undefined, charging: boolean | null | undefined): void => {
    if (percent === null || percent === undefined || !Number.isFinite(percent) || percent < 0) return;
    readings.push({ label, device, percent: Math.min(100, Math.round(percent)), charging: Boolean(charging) });
  };
  const phone = readPhoneBatteryState();
  const levels = shell.getBatteryLevels();
  add("Phone", "phone", phone.battery, phone.charging);
  add("Watch", "watch", levels.watch, levels.watchCharging);
  add(glassesModelName(), "glasses", levels.headset, levels.headsetCharging);
  add("R1", "ring", levels.ring, levels.ringCharging);
  return readings;
}
