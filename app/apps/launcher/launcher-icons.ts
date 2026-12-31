import { renderIcon, renderSvgIcon, type IconName } from "../../graphics/icons";
import { GrayImage } from "../../graphics/image";

/** What an icon needs to know of an app. */
export type IconSource = {
  appId: string;
  icon: IconName;
  /** Dynamic artwork for installed apps; icon remains the fallback. */
  renderIcon?: (size: number) => GrayImage | null;
  iconKey?: string;
};

// Lucide icons (MIT/ISC licensed), verbatim like those in graphics/icons.ts.
const FOLDER_OUTLINE = '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>';
const lucide = (shapes: string) => `<svg viewBox="0 0 24 24" fill="none">${shapes}</svg>`;
const CONTROL_SVGS = {
  edit: lucide('<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>'),
  done: lucide('<path d="M20 6 9 17l-5-5"/>'),
  "new-folder": lucide(`<path d="M12 10v6"/><path d="M9 13h6"/>${FOLDER_OUTLINE}`),
  "add-apps": lucide('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M8 12h8"/><path d="M12 8v8"/>'),
  undo: lucide('<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>'),
  sort: lucide('<path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="M20 8h-5"/><path d="M15 10V6.5a2.5 2.5 0 0 1 5 0V10"/><path d="M15 14h5l-5 6h5"/>'),
  ungroup: lucide(`<path d="M9 13h6"/>${FOLDER_OUTLINE}`),
} as const;

export type ControlIcon = keyof typeof CONTROL_SVGS;

/** A control's icon is smaller than an app's, to tell them apart. */
const CONTROL_ICON_FRACTION = 0.6;
const DISABLED_DIM = 0.3;
/** An app's icon in the place it is being moved from. */
const VACATED_DIM = 0.35;

/** A folder: a rounded box with the first apps in it, two by two. Fractions of the icon's size. */
const PREVIEW_COLUMNS = 2;
const PREVIEW_APPS = PREVIEW_COLUMNS * PREVIEW_COLUMNS;
const PREVIEW_INSET = 0.13;
const PREVIEW_GAP = 0.08;
const FOLDER_RADIUS = 0.22;
const FOLDER_FILL = 34;
const FOLDER_STROKE = 120;
const MAX_CACHED_FOLDERS = 64;

const dimmedIcons = new WeakMap<GrayImage, Map<number, GrayImage>>();
const folderIcons = new Map<string, GrayImage>();

/** Drawn icons must be long-lived (see IconGridCell.icon), so dimmed ones are kept too. */
function dimmed(icon: GrayImage | null, factor: number): GrayImage | null {
  if (!icon) return null;
  let versions = dimmedIcons.get(icon);
  if (!versions) dimmedIcons.set(icon, versions = new Map());
  let version = versions.get(factor);
  if (!version) versions.set(factor, version = icon.dimmed(factor));
  return version;
}

export function renderAppIcon(app: IconSource, size: number, vacated = false): GrayImage | null {
  const icon = app.renderIcon?.(size) ?? renderIcon(app.icon, size);
  return vacated ? dimmed(icon, VACATED_DIM) : icon;
}

export function renderControlIcon(name: ControlIcon, cellSize: number, disabled: boolean): GrayImage | null {
  const icon = renderSvgIcon(`launcher-${name}`, CONTROL_SVGS[name], Math.round(cellSize * CONTROL_ICON_FRACTION));
  return disabled ? dimmed(icon, DISABLED_DIM) : icon;
}

/** Draw `source` where it is brighter than what's there: its soft edges then leave no dark rim on the box. */
function lighten(target: GrayImage, source: GrayImage, x: number, y: number): void {
  for (let row = 0; row < source.height; row++) {
    for (let column = 0; column < source.width; column++) {
      const at = (y + row) * target.width + x + column;
      target.pixels[at] = Math.max(target.pixels[at]!, source.pixels[row * source.width + column]!);
    }
  }
}

export function renderFolderIcon(apps: readonly IconSource[], size: number): GrayImage {
  const inset = Math.round(size * PREVIEW_INSET);
  const gap = Math.round(size * PREVIEW_GAP);
  const previewSize = Math.floor((size - 2 * inset - (PREVIEW_COLUMNS - 1) * gap) / PREVIEW_COLUMNS);
  const previews = apps.slice(0, PREVIEW_APPS).map((app) => ({ app, own: app.renderIcon?.(previewSize) ?? null }));
  // An installed app's artwork can take a while to load; the box is redrawn once it has.
  const key = [size, ...previews.map(({ app, own }) => `${app.appId}:${app.iconKey ?? ""}:${own ? 1 : 0}`)].join("|");
  const cached = folderIcons.get(key);
  if (cached) return cached;
  const image = new GrayImage(size, size, 0);
  const radius = Math.round(size * FOLDER_RADIUS);
  image.fillRoundedRect(0, 0, size, size, FOLDER_FILL, radius);
  image.drawRoundedRect(0, 0, size, size, FOLDER_STROKE, radius);
  previews.forEach(({ app, own }, index) => {
    const preview = own ?? renderIcon(app.icon, previewSize);
    if (!preview) return;
    const column = index % PREVIEW_COLUMNS, row = Math.floor(index / PREVIEW_COLUMNS);
    lighten(image, preview, inset + column * (previewSize + gap), inset + row * (previewSize + gap));
  });
  if (folderIcons.size >= MAX_CACHED_FOLDERS) folderIcons.delete(folderIcons.keys().next().value!);
  folderIcons.set(key, image);
  return image;
}
