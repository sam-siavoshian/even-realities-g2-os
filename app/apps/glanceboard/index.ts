import { type AppDefinition } from "../app-definition";
import { launcherEntries } from "../launcher";
import { GlanceBoard } from "./board";
import { createGlanceboardAppWindow, GLANCEBOARD_SURFACE_ID, GLANCEBOARD_WINDOW_ID } from "./glanceboard-app";
import {
  glanceboardEnabledSetting,
  glanceDepth,
  glanceLayout,
  glanceShowOnHeadTiltSetting,
  glanceShowOnLongPressSetting,
  glanceShowOnTap,
  glanceTapTimeoutMs,
  glanceTiltTimeoutMs,
  introduceHomeLayout,
} from "./glanceboard-settings";
import { connectShortcuts } from "./shortcuts";

const glanceboardApp: AppDefinition = {
  appId: "glanceboard",
  title: "Glanceboard",
  icon: "eye",
  boot: (ctx) => {
    introduceHomeLayout();
    connectShortcuts({
      listApps: () => launcherEntries(ctx.apps),
      openEditor: () => { void ctx.launchApp("glanceboard"); },
    });
  },
  launch: (ctx) => ctx.launchInProcessApp(GLANCEBOARD_WINDOW_ID, GLANCEBOARD_SURFACE_ID, createGlanceboardAppWindow),
  glanceboard: {
    get size() {
      const layout = glanceLayout();
      return { width: layout.width, height: layout.height };
    },
    isEnabled: () => glanceboardEnabledSetting.get(),
    showOnTap: glanceShowOnTap,
    tapTimeoutMs: glanceTapTimeoutMs,
    tiltTimeoutMs: glanceTiltTimeoutMs,
    showOnLongPress: () => glanceShowOnLongPressSetting.get(),
    showOnHeadTilt: () => glanceShowOnHeadTiltSetting.get(),
    depth: glanceDepth,
    createBoard: (requestRender) => new GlanceBoard(requestRender),
  },
};

export default glanceboardApp;
