import { type AppDefinition } from "../app-definition";
import {
  CALCULATOR_SURFACE_ID,
  CALCULATOR_WINDOW_ID,
  createCalculatorAppWindow,
} from "./calculator-app";

/** Sums said, typed or keyed in, answered at once and exactly. */
const calculatorApp: AppDefinition = {
  appId: "calculator",
  title: "Calculator",
  icon: "calculator",
  launch: (ctx) => ctx.launchInProcessApp(CALCULATOR_WINDOW_ID, CALCULATOR_SURFACE_ID, createCalculatorAppWindow),
};

export default calculatorApp;
