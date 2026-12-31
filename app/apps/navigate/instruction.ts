import type { Maneuver, Side, Turn } from "./route-types";

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];

/** Bends (degrees) that make a turn slight, plain or sharp when only the road's shape tells. */
const SLIGHT_BEND = 25;
const PLAIN_BEND = 50;
const SHARP_BEND = 125;
const UTURN_BEND = 165;
/** Bends closer to a full about-turn than this don't say which way around. */
const UTURN_SIDE_BEND = 175;

/** What Apple Maps calls a way without a name; the turn itself says more. */
const NAMELESS = /^(?:sidewalk|crosswalk|path|footpath|walkway|road|street|trail|bike path)$/i;

/** English that asks for no turn by itself. */
const CARRY_ON = /^(?:|(?:continue|proceed|cross|start|head|go|stay)\b.*)$/i;

/** The turn a bend in the road amounts to (right is positive). */
export function turnFromBend(bendDeg: number): Turn {
  const size = Math.abs(bendDeg);
  if (size < SLIGHT_BEND) return "straight";
  if (size >= UTURN_BEND) return uturn(bendDeg);
  const side = bendDeg < 0 ? "left" : "right";
  if (size < PLAIN_BEND) return `slight-${side}`;
  return size < SHARP_BEND ? side : `sharp-${side}`;
}

/** Around to the left, as where traffic keeps right, unless the road says otherwise. */
function uturn(bendDeg: number): Turn {
  return bendDeg > 0 && bendDeg < UTURN_SIDE_BEND ? "uturn-right" : "uturn-left";
}

/** The arrival, from the last instruction: "The destination is on your left". */
export function readArrival(instruction: string): Turn {
  const side = sideIn(instruction.toLowerCase());
  return side ? `arrive-${side}` : "arrive";
}

function sideIn(lower: string): Side | null {
  return /\bleft\b/.test(lower) ? "left" : /\bright\b/.test(lower) ? "right" : null;
}

/**
 * Read a turn out of Apple Maps' English instruction. The words win over the
 * road's shape, which at a junction is often drawn a few meters off. An
 * instruction that names no side goes by the bend. Null means there is nothing
 * to do there: the road only changes its name or crosses another. One that
 * isn't understood, such as any in another language, is shown as it is.
 */
export function readInstruction(instruction: string, bendDeg: number): Pick<Maneuver, "turn" | "street" | "exit"> | null {
  const text = instruction.trim();
  const lower = text.toLowerCase();
  const street = placeName(text);
  const roundabout = /roundabout|rotary|traffic circle/.test(lower);
  // Its exit was told on the way in.
  if (/\bexit the (?:roundabout|rotary|traffic circle)/.test(lower)) return null;
  if (roundabout) {
    const exit = ORDINALS.findIndex((word) => lower.includes(`${word} exit`));
    return { turn: "roundabout", street, exit: exit < 0 ? null : exit + 1 };
  }
  if (/\bstairs\b|\bescalator\b|\belevator\b/.test(lower)) return { turn: "stairs", street: capitalize(text), exit: null };
  // A street can be called anything: what to do is said before its name.
  const action = lower.split(/\b(?:onto|on to|toward|towards)\b/)[0]!;
  const side = sideIn(action);
  if (/turn around|u-turn/.test(action)) return { turn: side ? `uturn-${side}` : uturn(bendDeg), street, exit: null };
  // Joining is from the slow lane, leaving is into it, unless the words or a clear bend say otherwise.
  const bendSide: Side | null = Math.abs(bendDeg) < SLIGHT_BEND ? null : bendDeg < 0 ? "left" : "right";
  if (/\bmerge\b/.test(action)) return { turn: `merge-${side ?? bendSide ?? "left"}`, street, exit: null };
  if (/\bexit\b|\bramp\b/.test(action)) return { turn: `exit-${side ?? bendSide ?? "right"}`, street, exit: null };
  if (side) {
    const turn: Turn = /\bsharp\b/.test(action) ? `sharp-${side}`
      : /\bkeep\b|\bstay\b|\bfork\b/.test(action) ? `keep-${side}`
      : /\bslight\b|\bslightly\b|\bbear\b/.test(action) ? `slight-${side}` : side;
    return { turn, street, exit: null };
  }
  const turn = turnFromBend(bendDeg);
  if (!CARRY_ON.test(text)) return { turn, street: text, exit: null };
  return turn === "straight" ? null : { turn, street, exit: null };
}

/** The sign to look for: "Exit 43A · I-380", "Pine St", "SF Intl Airport". */
function placeName(text: string): string {
  const exit = /\bexit ([0-9]+[A-Z]?)\b/i.exec(text)?.[1];
  const onto = /\b(?:onto|on to|over the bridge,) (.+?)(?: toward (.+))?$/i.exec(text)?.[1];
  const toward = /\btoward (.+)$/i.exec(text)?.[1];
  const road = capitalize((onto ?? toward ?? "").replace(/^the /, ""));
  return [exit ? `Exit ${exit}` : "", NAMELESS.test(road) ? "" : road].filter(Boolean).join(" · ");
}

export function isArrival(turn: Turn): boolean {
  return turn === "arrive" || turn === "arrive-left" || turn === "arrive-right";
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What to say for a turn onto something without a name. */
export const TURN_LABELS: Record<Turn, string> = {
  straight: "Go straight",
  "slight-left": "Slight left",
  left: "Turn left",
  "sharp-left": "Sharp left",
  "slight-right": "Slight right",
  right: "Turn right",
  "sharp-right": "Sharp right",
  "uturn-left": "Make a U-turn",
  "uturn-right": "Make a U-turn",
  "keep-left": "Keep left",
  "keep-right": "Keep right",
  "merge-left": "Merge left",
  "merge-right": "Merge right",
  "exit-left": "Exit left",
  "exit-right": "Exit right",
  roundabout: "Roundabout",
  stairs: "Stairs",
  arrive: "Arrive",
  "arrive-left": "Arrive, on the left",
  "arrive-right": "Arrive, on the right",
};
