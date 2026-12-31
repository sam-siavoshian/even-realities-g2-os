import { errorMessage, isDeviceType } from "../../native/spotify-player";
import type { SpotifyPick, SpotifyService } from "../../native/spotify-service";
import { SpotifyStarter } from "../../native/spotify-starter";
import type { SpotifyDevice } from "../../native/spotify-web-api";
import type { LayerContext } from "../../ui/layers";
import { SpotifyListLayer, type SpotifyRow } from "./list-layer";
import { parsePlayRequest } from "./spoken-request";
import { PHONE_SPOKEN_NAMES, type StartableDevice, startableDevices } from "./startable-devices";

const DEVICE_TYPE_LABELS: Record<string, string> = {
  smartphone: "Phone",
  castvideo: "TV",
  castaudio: "Speaker",
  avr: "Speaker",
};

/** What to show as playing between picking something and Spotify reporting it. */
export type SpotifyStarting = { title: string; subtitle: string };

export type PlayOnHost = {
  /** Playback of a pick is starting; `done` settles with whether it worked. */
  onStarting(starting: SpotifyStarting, done: Promise<boolean>): void;
  requestRender(): void;
};

/**
 * Starts music, on the device in use or one of choice: those with Spotify
 * open, and those Faceclaw can open it on. A pick with nowhere to play asks
 * where, and is kept until it has.
 */
export class PlayOn {
  readonly starter: SpotifyStarter;
  /** Only the latest spoken request counts. */
  private spokenSerial = 0;

  constructor(
    private readonly service: SpotifyService,
    private readonly host: PlayOnHost,
  ) {
    this.starter = new SpotifyStarter(service.client, service.player, () => host.requestRender());
  }

  /** Forget what was about to start. */
  cancel(): void {
    this.spokenSerial++;
    this.starter.cancel();
  }

  /** The play button: go on with what is paused or played last; while a device is starting, choose another. */
  playPause(ctx: LayerContext): void {
    const starting = this.starter.status();
    if (starting) this.openDevices(ctx, starting.pick);
    else if (this.service.player.snapshot().playbackState === "playing") void this.service.player.playPause();
    else this.play(ctx, null);
  }

  /** Play a pick, or with none go on, and go back to the player, which names it right away. */
  play(ctx: LayerContext, pick: SpotifyPick | null, device: SpotifyDevice | null = null): void {
    ctx.stack.clearToBase();
    this.cancel();
    const player = this.service.player;
    const request = pick?.request ?? {};
    const done = pick?.shuffle ? player.startShuffled(request, device) : player.startPlayback(request, device);
    if (pick) this.host.onStarting(pick, done);
    else if (!player.currentItem()) this.host.onStarting({ title: "Your last music", subtitle: "" }, done);
    const serial = this.spokenSerial;
    void done.then((ok) => {
      if (ok || !player.needsDevice || serial !== this.spokenSerial || !ctx.stack.isAtBase()) return;
      // The page of devices says as much; that the one chosen has gone it doesn't.
      if (!device) player.showNotice("");
      this.openDevices(ctx, pick);
      this.host.requestRender();
    });
  }

  /** Choose where to play a pick, or with none what is on. */
  openDevices(ctx: LayerContext, pick: SpotifyPick | null): void {
    const { client, opener, player } = this.service;
    const startable = startableDevices(opener);
    let listed: SpotifyDevice[] | null = null;
    let error = "";
    const rows = (devices: SpotifyDevice[]): SpotifyRow[] => [
      ...devices.map((device): SpotifyRow => ({
        key: device.id,
        title: device.name,
        subtitle: DEVICE_TYPE_LABELS[device.type.toLowerCase()] ?? device.type,
        icon: "speaker",
        active: device.active,
        onSelect: (rowCtx) => this.play(rowCtx, pick, device),
      })),
      ...startable.filter((each) => !devices.some((device) => each.isDevice(device))).map((each): SpotifyRow => ({
        key: each.key,
        title: each.name,
        subtitle: each.hint,
        icon: each.icon,
        onSelect: (rowCtx) => this.startOn(rowCtx, each, pick),
      })),
    ];
    ctx.stack.push(new SpotifyListLayer({
      title: pick ? `Play "${pick.title}" on` : "Play on",
      empty: "No device has Spotify open. Open Spotify on your phone, computer or speaker.",
      rows: () => listed && rows(listed),
      error: () => error,
      load: (changed) => {
        error = "";
        void client.devices().then((devices) => {
          listed = devices.filter((device) => device.id && !device.restricted);
        }, (reason) => { error = errorMessage(reason); }).then(changed);
      },
    }, () => player.snapshot().notice ?? ""));
  }

  /** "Play Daft Punk on Mac mini": find it and start it there. */
  async playSpoken(ctx: LayerContext, text: string): Promise<void> {
    ctx.stack.clearToBase();
    this.cancel();
    const serial = this.spokenSerial;
    let found: (ok: boolean) => void = () => {};
    this.host.onStarting({ title: text, subtitle: "" }, new Promise((resolve) => { found = resolve; }));
    try {
      const startable = startableDevices(this.service.opener);
      // Unlisted devices are still known by the names Faceclaw has for them.
      const listed = / on /i.test(text) ? await this.service.client.devices().catch(() => []) : [];
      const usable = listed.filter((device) => device.id && !device.restricted);
      const request = parsePlayRequest(text, [
        ...usable.map((device) => ({ key: device.id, names: namesOf(device, startable) })),
        ...startable.map((each) => ({ key: each.key, names: [each.name, ...each.spokenNames] })),
      ]);
      const pick = request?.query ? await this.service.findPick(request.query, request.kind) : null;
      if (serial !== this.spokenSerial || !request) return;
      const target = startable.find((each) => each.key === request.deviceKey);
      if (target) this.startOn(ctx, target, pick);
      else this.play(ctx, pick, usable.find((device) => device.id === request.deviceKey) ?? null);
    } catch (error) {
      if (serial !== this.spokenSerial) return;
      found(false);
      this.service.player.showNotice(errorMessage(error));
    }
  }

  private startOn(ctx: LayerContext, target: StartableDevice, pick: SpotifyPick | null): void {
    ctx.stack.clearToBase();
    this.cancel();
    void this.starter.start(target, pick);
  }
}

/** What a listed device may be called aloud: also what the computer it runs on is. */
function namesOf(device: SpotifyDevice, startable: StartableDevice[]): string[] {
  const same = startable.filter((each) => each.isDevice(device)).flatMap((each) => [each.name, ...each.spokenNames]);
  return [device.name, ...same, ...(isDeviceType(device, "Smartphone") ? PHONE_SPOKEN_NAMES : [])];
}
