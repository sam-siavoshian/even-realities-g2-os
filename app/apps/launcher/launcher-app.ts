import { GrayImage } from "../../graphics/image";
import { type Plane } from "../../graphics/plane";
import { truncateText } from "../../graphics/textwrap";
import { getDefaultSmallFont } from "../../graphics/ui-fonts";
import { uiScale } from "../../graphics/ui-scale";
import { onAnySettingChanged } from "../../ui/dashboard-settings";
import {
  directionalFallback,
  GESTURE_CLICK,
  GESTURE_DOUBLE_CLICK,
  gestureHints,
  isDirectionalInput,
  type InputEvent,
  isWatchInput,
} from "../../ui/gestures";
import { IconGrid, iconGridIconSize } from "../../ui/icon-grid";
import { type Layer, type LayerActions, type LayerContext } from "../../ui/layers";
import { type MenuItem } from "../../ui/menu";
import { createInProcessWindow } from "../../ui/shell/in-process-window";
import { shell, type ShellWindow } from "../../ui/shell/shell";
import { WindowMenuLayer } from "../../ui/window-menu";
import { cleanFolderName, suggestedFolderNames } from "./folder-names";
import { canUndo, change, getArrangementFingerprint, undo } from "./launcher-history";
import { disbandFolder, getFolderAssignments, getFolders, renameFolder, resolveFolderName, setAppFolder } from "./launcher-folders";
import { type ControlIcon, type IconSource, renderAppIcon, renderControlIcon, renderFolderIcon } from "./launcher-icons";
import { arrange, clearOrder, folderKey, getOrder, inOrder, placeBefore, renameInOrder } from "./launcher-order";
import { AppSwitchesLayer, FolderNameLayer, confirmItem, sheetItem } from "./launcher-sheets";
import { getRemovedApps, setAppRemoved } from "./removed-apps";

export type LauncherAppEntry = IconSource & {
  label: string;
  uninstallable?: boolean;
};

export type LauncherOptions = {
  actions: LayerActions;
  apps: () => LauncherAppEntry[];
  launchApp: (appId: string) => Promise<void> | void;
  uninstallApp: (appId: string) => Promise<void> | void;
  /** Submit a painted viewport-sized frame (as planes) to this window's surface. */
  submitFrame: (planes: Plane[], paintMs: number, frameId: number) => Promise<void>;
  /** Flip the launcher's compositor surface visibility on foreground changes. */
  setSurfaceVisible: (visible: boolean) => void;
};

export const LAUNCHER_WINDOW_ID = "launcher";
export const LAUNCHER_SURFACE_ID = "window:launcher";
/** The one built-in app that can't be removed: nothing else opens the glasses' settings. */
const SETTINGS_APP_ID = "settings";

/** The line above the grid (a folder's name, what is being moved): how far in from the grid's side, and the gap under it. */
const HEADER_INSET_X = 4;
const HEADER_GAP = 6;
const HEADER_VALUE = 200;
const HEADER_HINT_VALUE = 120;
const DISABLED_LABEL_VALUE = 60;
const LIFTED_LABEL_VALUE = 255;
/** Cells per grid row; fewer where the UI is drawn larger, for the labels to fit. */
const COLUMNS = 5;
const COLUMNS_SCALED_UP = 4;

/** Read whenever it is needed, as the display mode can change at any time. */
function gridColumns(): number {
  return uiScale() > 1 ? COLUMNS_SCALED_UP : COLUMNS;
}

type AppCell = { kind: "app"; key: string; label: string; app: LauncherAppEntry };
type FolderCell = { kind: "folder"; key: string; label: string; name: string; apps: LauncherAppEntry[] };
type ControlCell = { kind: "control"; key: string; label: string; icon: ControlIcon; disabled?: boolean; run: (ctx: LayerContext) => void };
/** What the wearer arranges. */
type PlacedCell = AppCell | FolderCell;
/** One cell of the grid. */
type LauncherGridEntry = PlacedCell | ControlCell;

/** An app or folder picked up to be moved. */
type Carry = {
  key: string;
  label: string;
  isApp: boolean;
  /** The arrangement as it would be left now, by key. */
  keys: string[];
  /**
   * Hovering over a folder: put down here, the app goes into it. `step` is
   * how it got there; the same again goes past, taking the folder's place.
   */
  into: { key: string; step: number } | null;
  /** Picked up from the plain grid, which putting it down goes back to. */
  isOneOff: boolean;
};

/**
 * The launcher grid: app and folder icons with labels, in an IconGrid (which
 * owns layout, selection and the ring/watch navigation schemes). Opening a
 * folder shows the same grid restricted to that folder's apps; backing out
 * of a folder returns to the top grid, and from the top grid yields to the
 * sidebar.
 *
 * The last cell, Edit, turns the same grid into one to arrange: a row of
 * controls comes first, and choosing an app or a folder offers what can be
 * done with it, moving it with the same steps that move the selection being
 * the first. A cell rather than a gesture leads there because it is the one
 * way every input device has. What a chosen cell offers is also the window's
 * context menu, for those with a gesture for it.
 *
 * The arrangement lives in the settings store (launcher-folders.ts,
 * launcher-order.ts, removed-apps.ts) and is re-read every paint, so
 * assistant folder tools take effect without the layer holding any copy.
 */
class LauncherGridLayer implements Layer {
  // Watch swipes are spatial: up/down move between rows, left/right between
  // columns. From the leftmost column, left keeps going out: it leaves the
  // open folder if there is one, else yields to the sidebar — "left" points
  // toward the sidebar all the way out.
  readonly acceptsDirectional = true;
  /** Folder whose contents the grid is showing, or null for the top grid. */
  private currentFolder: string | null = null;
  private isEditing = false;
  private carry: Carry | null = null;
  private readonly grid = new IconGrid<LauncherGridEntry>({
    get columns() { return gridColumns(); },
    items: () => this.entries(),
    describe: (entry) => this.describe(entry),
    onActivate: (entry, _index, ctx) => this.openEntry(entry, ctx),
    onBack: () => this.back(),
  });

  constructor(private readonly options: LauncherOptions) {}

  /** Only what opens something: a control acts at once, and so does putting down what is carried. */
  get clickOnlyOpens(): boolean {
    return !this.carry && this.grid.selectedItem?.kind !== "control";
  }

  onFocus(lastInput: InputEvent | null): void {
    if (this.isEditing) this.finishEditing();
    this.grid.onFocus(lastInput);
  }

  private describe(entry: LauncherGridEntry) {
    const size = iconGridIconSize();
    if (entry.kind === "control") {
      return { label: entry.label, icon: renderControlIcon(entry.icon, size, entry.disabled === true),
        labelValue: entry.disabled ? DISABLED_LABEL_VALUE : undefined };
    }
    const isCarried = this.carry?.key === entry.key;
    // Over a folder, the app is shown in there, and its own place is empty in all but name.
    const isElsewhere = isCarried && this.carry!.into !== null;
    const isLifted = isCarried && !isElsewhere;
    return {
      label: entry.label,
      icon: entry.kind === "app" ? renderAppIcon(entry.app, size, isElsewhere) : renderFolderIcon(this.previewApps(entry), size),
      labelValue: isElsewhere ? DISABLED_LABEL_VALUE : isLifted ? LIFTED_LABEL_VALUE : undefined,
      lifted: isLifted,
    };
  }

  /** A folder's apps, with the one hovering over it first. */
  private previewApps(folder: FolderCell): LauncherAppEntry[] {
    if (this.carry?.into?.key !== folder.key) return folder.apps;
    return [...this.shownApps().filter((app) => app.appId === this.carry!.key), ...folder.apps];
  }

  // ---- What the grid holds ----

  private shownApps(): LauncherAppEntry[] {
    const removed = getRemovedApps();
    return this.options.apps().filter((app) => !removed.has(app.appId));
  }

  private removedApps(): LauncherAppEntry[] {
    const removed = getRemovedApps();
    return this.options.apps().filter((app) => removed.has(app.appId)).sort((a, b) => a.label.localeCompare(b.label));
  }

  /** Folders with no app the grid shows are left out: assignments outlive their apps. */
  private shownFolders(): FolderCell[] {
    const byAppId = new Map(this.shownApps().map((app) => [app.appId, app]));
    return Array.from(getFolders(), ([name, members]): FolderCell => ({
      kind: "folder", key: folderKey(name), label: name, name,
      apps: inOrder(members.flatMap((appId) => byAppId.get(appId) ?? []).map(appCell)).map((cell) => cell.app),
    })).filter((folder) => folder.apps.length > 0);
  }

  /**
   * The apps and folders to show, computed fresh from the stored arrangement.
   * Self-heals currentFolder: if the open folder no longer exists (its last
   * app went, or the assistant disbanded it), the view falls back to the top grid.
   */
  private placedCells(): PlacedCell[] {
    const folders = this.shownFolders();
    let cells: PlacedCell[];
    const open = folders.find((folder) => folder.name === this.currentFolder);
    if (open) {
      cells = open.apps.map(appCell);
    } else {
      this.currentFolder = null;
      const assignments = getFolderAssignments();
      cells = inOrder([...folders, ...this.shownApps().filter((app) => !assignments[app.appId]).map(appCell)]);
    }
    if (!this.carry) return cells;
    const place = new Map(this.carry.keys.map((key, index) => [key, index]));
    return cells.sort((a, b) => (place.get(a.key) ?? cells.length) - (place.get(b.key) ?? cells.length));
  }

  private entries(): LauncherGridEntry[] {
    const cells = this.placedCells();
    if (this.isEditing) {
      const controls = this.currentFolder === null ? this.gridControls() : this.folderControls(this.currentFolder);
      // Out of reach until what is carried is put down.
      const shown = this.carry ? controls.map((control) => ({ ...control, disabled: true })) : controls;
      // They fill the first row, so the apps keep the columns they have without them; any left over come last, where Edit was.
      return [...shown.slice(0, gridColumns()), ...cells, ...shown.slice(gridColumns())];
    }
    return [...cells, { kind: "control", key: "edit", label: "Edit", icon: "edit", run: () => this.startEditing(null) }];
  }

  /** The controls, the ones needed most first. */
  private gridControls(): ControlCell[] {
    return [
      this.doneControl(),
      { kind: "control", key: "new-folder", label: "New folder", icon: "new-folder", run: (ctx) => this.askNewFolder(ctx, null) },
      { kind: "control", key: "add-apps", label: "Add apps", icon: "add-apps", disabled: !this.removedApps().length, run: (ctx) => this.openRemovedApps(ctx) },
      this.undoControl(),
      { kind: "control", key: "sort", label: "A to Z", icon: "sort", disabled: !getOrder().length, run: () => change(clearOrder) },
    ];
  }

  private folderControls(name: string): ControlCell[] {
    return [
      this.doneControl(),
      { kind: "control", key: "rename", label: "Rename", icon: "edit", run: (ctx) => this.askRename(ctx, name) },
      { kind: "control", key: "choose-apps", label: "Add apps", icon: "add-apps", run: (ctx) => this.openFolderApps(ctx, name) },
      this.undoControl(),
      { kind: "control", key: "ungroup", label: "Ungroup", icon: "ungroup", run: () => this.ungroup(name) },
    ];
  }

  private doneControl(): ControlCell {
    return { kind: "control", key: "done", label: "Done", icon: "done", run: () => this.finishEditing() };
  }

  private undoControl(): ControlCell {
    return { kind: "control", key: "undo", label: "Undo", icon: "undo", disabled: !canUndo(), run: undo };
  }

  private select(key: string): void {
    const index = this.entries().findIndex((entry) => entry.key === key);
    if (index >= 0) this.grid.selectIndex(index);
  }

  /** Select an app where it is now, be that in a folder on the grid shown. */
  private selectApp(appId: string): void {
    const folder = getFolderAssignments()[appId];
    this.select(folder && folder !== this.currentFolder ? folderKey(folder) : appId);
  }

  // ---- Getting around ----

  /** Leave the current folder, putting the selection back on its cell. */
  private exitFolder(): void {
    const folder = this.currentFolder;
    this.currentFolder = null;
    this.grid.resetSelection();
    if (folder !== null) this.select(folderKey(folder));
  }

  private enterFolder(name: string): void {
    this.currentFolder = name;
    if (this.isEditing) this.grid.selectIndex(gridColumns(), true);
    else this.grid.resetSelection();
  }

  /** Open a folder or an app, or in edit mode what can be done with it; true when that left the grid (a launch). */
  private async openEntry(entry: LauncherGridEntry, ctx: LayerContext): Promise<boolean> {
    if (entry.kind === "control") {
      if (!entry.disabled) entry.run(ctx);
      return false;
    }
    if (this.isEditing) {
      ctx.stack.push(new WindowMenuLayer(entry.label, this.cellItems(entry)));
      return false;
    }
    if (entry.kind === "folder") {
      this.enterFolder(entry.name);
      return false;
    }
    // Return to the top grid before launching, so the launcher never
    // shows (even briefly) stale folder contents when re-entered.
    if (this.currentFolder !== null) this.exitFolder();
    this.grid.enterRowMode();
    await this.options.launchApp(entry.app.appId);
    return true;
  }

  /** Out one level: the open folder, edit mode, then to the sidebar; true when that left the grid. */
  private back(): boolean {
    if (this.currentFolder !== null) {
      this.exitFolder();
      return false;
    }
    if (this.isEditing) {
      this.finishEditing();
      return false;
    }
    shell.yieldFocusToSidebar();
    return true;
  }

  private startEditing(key: string | null): void {
    this.isEditing = true;
    if (key !== null) this.select(key);
    else this.grid.selectIndex(gridColumns(), true);
  }

  /** Back to the plain grid, on the same app. */
  private finishEditing(): void {
    const selected = this.entries()[this.grid.cursorIndex ?? 0];
    this.isEditing = false;
    this.carry = null;
    if (selected && selected.kind !== "control") this.select(selected.key);
    else this.grid.selectIndex(0);
  }

  // ---- What can be done with an app or a folder ----

  /** What the window's context menu is about, unless it is the grid as a whole. */
  get menuTitle(): string | undefined {
    const entry = this.grid.selectedItem;
    return this.carry?.label ?? (entry && entry.kind !== "control" ? entry.label : undefined);
  }

  /** The window's context menu. */
  menuItems(): MenuItem[] {
    if (this.isChoosingApps) return [];
    // What is carried has to be put down first.
    if (this.carry) return [sheetItem("Place here", () => this.putDown()), sheetItem("Cancel", () => { this.cancelCarry(); })];
    const entry = this.grid.selectedItem;
    const items = entry && entry.kind !== "control" ? this.cellItems(entry) : [];
    if (this.isEditing) return [...items, sheetItem("Done", () => this.finishEditing())];
    return [...items, sheetItem("Edit apps", () => this.startEditing(entry && entry.kind !== "control" ? entry.key : null))];
  }

  private cellItems(cell: PlacedCell): MenuItem[] {
    const move = sheetItem("Move", () => this.pickUp(cell));
    if (cell.kind === "folder") {
      return [
        // Outside edit mode, choosing the folder does that.
        ...(this.isEditing ? [sheetItem("Open", () => this.enterFolder(cell.name))] : []),
        move,
        sheetItem("Rename", (ctx) => this.askRename(ctx, cell.name), true),
        sheetItem("Add apps", (ctx) => this.openFolderApps(ctx, cell.name), true),
        sheetItem("Ungroup", () => this.ungroup(cell.name)),
      ];
    }
    const { appId, uninstallable } = cell.app;
    const folder = getFolderAssignments()[appId];
    return [
      move,
      ...(folder ? [sheetItem("Take out", () => this.moveToFolder(appId, null))] : []),
      sheetItem(folder ? "Other folder" : "Add to folder", (ctx) => this.askFolder(ctx, appId), true),
      ...(uninstallable
        ? [confirmItem("Uninstall", `Uninstall ${cell.label}?`, "Deletes it from the phone", () => this.uninstall(appId))]
        : appId === SETTINGS_APP_ID ? []
        : [confirmItem("Remove", `Remove ${cell.label}?`, "Add apps brings it back", () => this.remove(appId))]),
    ];
  }

  /** Which folder an app goes to: one there is, or a new one. */
  private askFolder(ctx: LayerContext, appId: string): void {
    const current = getFolderAssignments()[appId];
    ctx.stack.push(new WindowMenuLayer("Add to", [
      ...this.shownFolders().map((folder) => folder.name).filter((name) => name !== current)
        .map((name) => sheetItem(name, () => this.moveToFolder(appId, name))),
      sheetItem("New folder", (inner) => this.askNewFolder(inner, appId), true),
    ]));
  }

  private moveToFolder(appId: string, folder: string | null): void {
    change(() => {
      const from = getFolderAssignments()[appId];
      setAppFolder(appId, folder);
      // Taken out, it stands beside the folder it was in.
      if (folder === null && from) placeBefore(appId, folderKey(from));
    });
    this.selectApp(appId);
  }

  /** Name a new folder, then choose what goes in it; `appId`, if given, is in it from the start. */
  private askNewFolder(ctx: LayerContext, appId: string | null): void {
    this.askName(ctx, appId ? [appId] : [], (typedName) => {
      const name = resolveFolderName(typedName);
      const group = {};
      if (appId) {
        change(() => {
          placeBefore(folderKey(name), appId);
          setAppFolder(appId, name);
        }, group);
        this.selectApp(appId);
      }
      this.openFolderApps(ctx, name, group);
    });
  }

  private askRename(ctx: LayerContext, name: string): void {
    this.askName(ctx, getFolders().get(name) ?? [], (typedName) => {
      const newName = resolveFolderName(typedName, name);
      if (newName === name) return;
      change(() => {
        renameFolder(name, newName);
        renameInOrder(folderKey(name), folderKey(newName));
      });
      if (this.currentFolder === name) this.currentFolder = newName;
      else this.select(folderKey(newName));
    });
  }

  private askName(ctx: LayerContext, appIds: readonly string[], onNamed: (name: string) => void): void {
    const suggestions = suggestedFolderNames(appIds, this.shownFolders().map((folder) => folder.name));
    this.nameLayer = new FolderNameLayer(suggestions, (name) => {
      ctx.stack.clearToBase();
      onNamed(name);
    }, () => { this.nameLayer = null; });
    ctx.stack.push(this.nameLayer);
  }

  /** The page asking for a folder's name, while it is up: the one time the launcher has a use for words. */
  private nameLayer: FolderNameLayer | null = null;

  get isAskingName(): boolean {
    return this.nameLayer !== null;
  }

  receiveName(text: string): void {
    const name = cleanFolderName(text);
    if (name) this.nameLayer?.onNamed(name);
  }

  /** Whether a page of apps with switches is up: the context menu would be about the grid under it. */
  private isChoosingApps = false;

  /** A page of all apps to choose a folder's from: its own first, then the ones in no folder. */
  private openFolderApps(ctx: LayerContext, name: string, group: object = {}): void {
    const homes = getFolderAssignments();
    const isMember = ({ app }: AppCell) => homes[app.appId] === name;
    const cells = inOrder(this.shownApps().map(appCell));
    const loose = cells.filter(({ app }) => !homes[app.appId]);
    const elsewhere = cells.filter((cell) => homes[cell.app.appId] && !isMember(cell))
      .map(({ app }) => ({ ...app, label: `${app.label} (${homes[app.appId]})` }));
    const apps = [...[...cells.filter(isMember), ...loose].map((cell) => cell.app), ...elsewhere];
    ctx.stack.clearToBase();
    this.isChoosingApps = true;
    ctx.stack.push(new AppSwitchesLayer(name, apps, {
      isOn: (appId) => getFolderAssignments()[appId] === name,
      set: (appId, isOn) => change(() => {
        if (isOn && !getFolders().has(name)) placeBefore(folderKey(name), appId);
        const home = homes[appId];
        // Switched off, an app from another folder goes back to it.
        setAppFolder(appId, isOn ? name : home && home !== name ? home : null);
      }, group),
      onClosed: () => {
        this.isChoosingApps = false;
        this.select(folderKey(name));
      },
    }));
  }

  /** Switches for the apps that were removed. */
  private openRemovedApps(ctx: LayerContext): void {
    const group = {};
    this.isChoosingApps = true;
    ctx.stack.push(new AppSwitchesLayer("Add apps", this.removedApps(), {
      isOn: (appId) => !getRemovedApps().has(appId),
      set: (appId, isOn) => change(() => setAppRemoved(appId, !isOn), group),
      onClosed: () => { this.isChoosingApps = false; },
    }));
  }

  private ungroup(name: string): void {
    const first = this.placedCells().find((cell) => cell.kind === "folder" && cell.name === name);
    change(() => { disbandFolder(name); });
    if (this.currentFolder !== null) this.exitFolder();
    if (first?.kind === "folder") this.select(first.apps[0]!.appId);
  }

  /** Take a built-in app off the grid, and close it if it is open. */
  private remove(appId: string): void {
    change(() => setAppRemoved(appId, true));
    for (const window of shell.getWindows().filter((open) => open.appId === appId)) {
      shell.closeWindow(window.windowId);
    }
  }

  private async uninstall(appId: string): Promise<void> {
    setAppFolder(appId, null);
    await this.options.uninstallApp(appId);
  }

  // ---- Moving ----

  private pickUp(cell: PlacedCell): void {
    const isOneOff = !this.isEditing;
    if (isOneOff) this.startEditing(cell.key);
    this.carry = { key: cell.key, label: cell.label, isApp: cell.kind === "app", keys: this.placedCells().map((placed) => placed.key), into: null, isOneOff };
    this.grid.stepTo(gridColumns() + this.carry.keys.indexOf(cell.key));
  }

  private handleCarryInput(event: InputEvent, carry: Carry): void {
    const move = isDirectionalInput(event) && !isWatchInput(event) ? directionalFallback(event) : event;
    switch (move.type) {
      case "scroll-up":
      case "swipe-left":
        return this.stepCarried(carry, -1);
      case "scroll-down":
      case "swipe-right":
        return this.stepCarried(carry, 1);
      case "swipe-up":
        return this.stepCarried(carry, -gridColumns());
      case "swipe-down":
        return this.stepCarried(carry, gridColumns());
      case "click":
        return this.putDown();
      case "double-click":
        this.cancelCarry();
        return;
      default:
    }
  }

  /** Move what is carried by a number of places, a whole row's worth being one row up or down. */
  private stepCarried(carry: Carry, step: number): void {
    const cells = this.placedCells();
    const columns = gridColumns();
    const last = cells.length - 1;
    const own = cells.findIndex((cell) => cell.key === carry.key);
    // Gone from this grid meanwhile: the assistant can move apps too.
    if (own < 0) { this.cancelCarry(); return; }
    const over = carry.into ? cells.findIndex((cell) => cell.key === carry.into!.key) : -1;
    const at = over >= 0 ? over : own;
    let target = at + step;
    if (over >= 0 && step === carry.into!.step) target = over;
    else if (target > last && Math.floor(at / columns) < Math.floor(last / columns)) target = last;
    if (target < 0 || target > last) {
      this.grid.bounce(step < 0 ? -1 : 1);
      return;
    }
    const cell = cells[target]!;
    if (target === own || (carry.isApp && cell.kind === "folder" && target !== over)) {
      carry.into = target === own ? null : { key: cell.key, step };
      this.grid.stepTo(columns + target);
      return;
    }
    carry.into = null;
    const keys = cells.map((placed) => placed.key).filter((key) => key !== carry.key);
    keys.splice(target, 0, carry.key);
    carry.keys = keys;
    this.grid.itemMoved(columns + own, columns + target);
  }

  private putDown(): void {
    const { carry } = this;
    if (!carry) return;
    const into = this.placedCells().find((cell) => cell.key === carry.into?.key);
    this.carry = null;
    if (into?.kind === "folder") {
      this.moveToFolder(carry.key, into.name);
    } else {
      const all = [...this.options.apps().map(appCell), ...Array.from(getFolders().keys(), (name) => ({ key: folderKey(name), label: name }))];
      const isMoved = carry.keys.some((key, index) => key !== this.placedCells()[index]?.key);
      if (isMoved) change(() => arrange(carry.keys, all));
      this.select(carry.key);
    }
    if (carry.isOneOff) this.finishEditing();
  }

  /** Put what is being moved back where it was; whether anything was. */
  cancelCarry(): boolean {
    const { carry } = this;
    if (!carry) return false;
    this.carry = null;
    this.select(carry.key);
    if (carry.isOneOff) this.finishEditing();
    return true;
  }

  // ---- Layer ----

  /** The line above the grid: where this is, or what is being moved and how to put it down. */
  private header(): { title: string; hint?: string } | null {
    const { carry } = this;
    if (carry) {
      const into = carry.into ? this.placedCells().find((cell) => cell.key === carry.into!.key) : undefined;
      return { title: into ? `${carry.label} to ${into.label}` : `Move ${carry.label}`,
        hint: gestureHints([[GESTURE_CLICK, into ? "put in" : "place"], [GESTURE_DOUBLE_CLICK, "cancel"]]) };
    }
    if (this.currentFolder !== null) return { title: this.currentFolder };
    return this.isEditing ? { title: "Edit apps" } : null;
  }

  paint(ctx: LayerContext): GrayImage {
    const font = getDefaultSmallFont();
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    const gridX = padding.left;
    const gridWidth = width - padding.left - padding.right;
    // Heals currentFolder before the header names it.
    this.entries();
    // The grid scrolls, so it runs to the window's top and bottom edges, the
    // padding suggested for them inside it: its end rows keep clear of a
    // border there, and a row cut off for scrolling meets the border rather
    // than a blank strip. The header stays put above its grid instead, in a
    // band that scales with the font.
    let gridTop = 0;
    let padTop = padding.top;
    const header = this.header();
    if (header) {
      const right = gridX + gridWidth - HEADER_INSET_X;
      const hintWidth = header.hint ? font.measureText(header.hint) : 0;
      const titleX = gridX + HEADER_INSET_X;
      image.drawText(font, titleX, padding.top, truncateText(font, header.title, right - titleX - hintWidth - HEADER_INSET_X), HEADER_VALUE);
      if (header.hint) image.drawText(font, right - hintWidth, padding.top, header.hint, HEADER_HINT_VALUE);
      gridTop = padding.top + font.lineHeight + HEADER_GAP;
      padTop = 0;
    }
    this.grid.paint(image, { x: gridX, y: gridTop, width: gridWidth, height: height - gridTop, padTop, padBottom: padding.bottom },
      ctx.stack.isFocused());
    return image;
  }

  async handleInput(event: InputEvent, ctx: LayerContext): Promise<void> {
    if (this.carry) this.handleCarryInput(event, this.carry);
    else await this.grid.handleInput(event, ctx);
  }

  /** A touch on the phone's mirror opens the cell under it; while carrying, it puts down like any click. */
  async hitTest(x: number, y: number, ctx: LayerContext): Promise<boolean> {
    return !this.carry && await this.grid.hitTest(x, y, ctx);
  }
}

function appCell(app: LauncherAppEntry): AppCell {
  return { kind: "app", key: app.appId, label: app.label, app };
}

/**
 * The launcher: a pinned, uncloseable in-process window presenting the app
 * grid. Selecting an app asks the controller to launch it and foregrounds the
 * new window.
 */
export function createLauncherWindow(options: LauncherOptions): ShellWindow {
  const gridLayer = new LauncherGridLayer(options);
  const created = createInProcessWindow({
    appId: "launcher",
    windowId: LAUNCHER_WINDOW_ID,
    title: "Apps",
    iconLetter: "A",
    icon: "layout-grid",
    closeable: false,
    menuItems: () => gridLayer.menuItems(),
    menuTitle: () => gridLayer.menuTitle,
    actions: options.actions,
    onFocus: (lastInput) => gridLayer.onFocus(lastInput),
    // Not wrapped in YieldAtRootLayer: the grid handles double-click itself to
    // back out of item selection before yielding to the sidebar.
    baseLayer: gridLayer,
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
  });
  // A folder's name can be spoken or typed, so only then does the launcher take text.
  Object.defineProperty(created.window, "receiveTextInput", {
    get: () => gridLayer.isAskingName ? (text: string) => { gridLayer.receiveName(text); created.requestRender(); } : undefined,
  });
  created.window.longPressVoice = () => gridLayer.isAskingName ? "send" : null;
  // The app switcher taking the input, or the screen going off, ends a move
  // now: a click would no longer put it down. Something the shell shows over
  // the launcher for a while (a notification) takes the input too, but gives it back.
  created.window.setInputFocus = (focused) => {
    if (!focused && !created.stack.isFocused() && gridLayer.cancelCarry()) created.requestRender();
  };
  // The assistant's folder tools and a config import change the grid from outside the window;
  // the settings broadcast is the change signal, and the fingerprint check
  // keeps every unrelated setting change from repainting the launcher. The
  // launcher is pinned for the app's lifetime, so the subscription never needs
  // tearing down.
  const readState = () => `${getArrangementFingerprint()}\n${launcherAppsFingerprint(options.apps())}`;
  let lastState = readState();
  onAnySettingChanged(() => {
    const state = readState();
    if (state === lastState) return;
    lastState = state;
    created.requestRender();
  });
  return created.window;
}

function launcherAppsFingerprint(apps: LauncherAppEntry[]): string {
  return apps
    .map((app) => `${app.appId}:${app.label}:${app.icon}:${app.iconKey ?? ""}:${app.uninstallable ? 1 : 0}`)
    .join("|");
}
