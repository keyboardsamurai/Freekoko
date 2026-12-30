/** Kokoro voice blends: "af_heart*0.6+am_adam*0.4". */
export interface BlendTerm {
  id: string;
  /** Relative to the other terms; the sum doesn't matter. */
  weight: number;
}

export const MIN_VOICES = 2;
export const MAX_VOICES = 4;
const MAX_LENGTH = 200;

/** The terms, or null when neither the settings nor the server would take it. */
export function parseBlend(expression: string): BlendTerm[] | null {
  if (expression.length > MAX_LENGTH) return null;
  const terms: BlendTerm[] = [];
  for (const part of expression.split('+')) {
    const match = /^(\w+)(?:\*(\d*\.?\d+))?$/.exec(part);
    if (!match) return null;
    const weight = Number(match[2] ?? 1);
    if (!(weight > 0 && weight <= 100) || terms.some((t) => t.id === match[1])) return null;
    terms.push({ id: match[1]!, weight });
  }
  return terms.length >= MIN_VOICES && terms.length <= MAX_VOICES ? terms : null;
}

const sum = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0);

/** The canonical expression, digit for digit as the sidecar's `VoiceBlend`
 * reports it: shares of 1 with up to six decimals, no trailing zeros. */
export function formatBlend(terms: BlendTerm[]): string {
  const total = sum(terms.map((t) => t.weight));
  const millionths = terms.map((t) => Math.max(1, Math.round((t.weight / total) * 1e6)));
  // The heaviest term absorbs the rounding, so the shares add up exactly.
  millionths[millionths.indexOf(Math.max(...millionths))]! += 1e6 - sum(millionths);
  return terms
    .map((t, i) => `${t.id}*0.${String(millionths[i]).padStart(6, '0').replace(/0+$/, '')}`)
    .join('+');
}

/** "Heart 60 % · Adam 40 %" */
export function describeBlend(terms: BlendTerm[], nameOf: (id: string) => string): string {
  const total = sum(terms.map((t) => t.weight));
  return terms.map((t) => `${nameOf(t.id)} ${Math.round((t.weight / total) * 100)} %`).join(' · ');
}

// --- Percentages in the editor -----------------------------------------

export const WEIGHT_STEP = 5;

/** The most one of `count` voices can have while the others keep a step each. */
export const maxWeight = (count: number) => 100 - WEIGHT_STEP * (count - 1);

/** Scales weights to add up to `total`, in whole steps and at least one each. */
export function spreadWeights(weights: number[], total = 100): number[] {
  const steps = total / WEIGHT_STEP;
  const scale = steps / sum(weights);
  const ideal = weights.map((w) => w * scale);
  const out = ideal.map((x) => Math.max(1, Math.floor(x)));
  for (let left = steps - sum(out); left !== 0; left -= Math.sign(left)) {
    const up = Math.sign(left);
    // The one furthest from its ideal gives or takes a step.
    const gaps = out.map((x, i) => (up < 0 && x === 1 ? -Infinity : up * (ideal[i]! - x)));
    out[gaps.indexOf(Math.max(...gaps))]! += up;
  }
  return out.map((x) => x * WEIGHT_STEP);
}

/** Sets one weight; the others share the rest in their current proportions. */
export function setWeight(weights: number[], index: number, value: number): number[] {
  const own = Math.min(maxWeight(weights.length), Math.max(WEIGHT_STEP, value));
  const others = spreadWeights(weights.filter((_, i) => i !== index), 100 - own);
  return [...others.slice(0, index), own, ...others.slice(index)];
}
