/**
 * The calculator's window, its menu, and the assistant's way in. The model is
 * a singleton on purpose: a sum left half entered is still there when the
 * window is closed and opened again.
 */
import { toolRegistry, type ToolSpec } from "../../assistant/tool-registry";
import { type MenuItem } from "../../ui/menu";
import { createInProcessWindow, type InProcessAppOptions, type InProcessWindow } from "../../ui/shell/in-process-window";
import { shell } from "../../ui/shell/shell";
import { CalculatorLayer } from "./calculator";
import { rewriteSpokenProblem } from "./calculator-llm";
import { CalculatorModel } from "./calculator-model";
import { questionAnswerer } from "./questions";

export const CALCULATOR_WINDOW_ID = "calculator";
export const CALCULATOR_SURFACE_ID = "window:calculator";

const model = new CalculatorModel(questionAnswerer(rewriteSpokenProblem));

const CALCULATOR_TOOLS: ToolSpec[] = [
  {
    name: "calculate",
    description:
      "Work out a sum or a maths question stated in words or notation ('what is 15 percent of 240', " +
      "'5 feet in cm', '2x + 7 = 19', 'is 91 prime'). Do NOT work it out yourself first: hand the " +
      "words over verbatim; the calculator answers exactly and shows the result on the glasses. " +
      "'plus 9' or 'times 2' goes on from the answer already there.",
    inputSchema: {
      type: "object",
      properties: {
        problem: { type: "string", description: "The sum or question, exactly as asked." },
      },
      required: ["problem"],
      additionalProperties: false,
    },
    availability: "open",
  },
];

export function createCalculatorAppWindow(options: InProcessAppOptions): InProcessWindow {
  const layer = new CalculatorLayer(model);

  const menuItems = (): MenuItem[] => model.hasHistory ? [
    {
      label: "Earlier sums",
      onSelect: (ctx) => {
        ctx.stack.pop();
        layer.showHistory();
      },
    },
    {
      label: "Clear earlier sums",
      onSelect: (ctx) => {
        ctx.stack.pop();
        model.clearHistory();
      },
    },
  ] : [];

  const app = createInProcessWindow({
    appId: "calculator",
    windowId: CALCULATOR_WINDOW_ID,
    title: "Calculator",
    iconLetter: "=",
    icon: "calculator",
    closeable: true,
    menuItems,
    actions: options.actions,
    receiveTextInput: (text) => {
      if (app.stack.receiveTextInput(text)) app.requestRender();
    },
    onFocus: () => layer.onFocus(),
    baseLayer: layer,
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    reconfigureSurface: options.reconfigureSurface,
    onClosed: () => {
      model.onChanged = () => {};
      toolRegistry.removeAppTools(CALCULATOR_WINDOW_ID);
      options.onClosed();
    },
  });
  // Over the open menu, holding is the system menu's.
  app.window.longPressVoice = () => (app.stack.isAtBase() ? layer.voice : null);
  app.window.claimsLongPress = () => app.stack.isAtBase() && layer.voice === null;
  model.onChanged = app.requestRender;

  toolRegistry.setAppTools({
    windowId: CALCULATOR_WINDOW_ID,
    appId: "calculator",
    specs: CALCULATOR_TOOLS,
    isForeground: () => shell.isWindowFocused(CALCULATOR_WINDOW_ID),
    invoke: async (toolName, args) => {
      if (toolName !== "calculate") return { ok: false, error: `Unknown calculator tool: ${toolName}` };
      const problem = String((args as { problem?: unknown })?.problem ?? "").trim();
      if (!problem) return { ok: false, error: "calculate requires a problem" };
      const answer = await model.say(problem, true);
      app.requestRender();
      return answer.ok ? { ok: true, content: answer.text } : { ok: false, error: answer.text };
    },
  });

  return app;
}
