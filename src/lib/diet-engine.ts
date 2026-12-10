// Port of features/physical/diet.py + weekly_average.py — same math, same
// tolerances. Dates are "YYYY-MM-DD" strings; weekly averages keyed by Monday.

import type { DietHistoryEntry, DietPhase, DietSettings } from "./types";

export const PHASE_TARGETS: Record<DietPhase, [number, number]> = {
  cut: [-0.01, -0.005], // lose 0.5%–1% of bodyweight per week
  bulk: [0.00125, 0.0025], // ≈0.5–1% of bodyweight per month
  maintenance: [-0.0025, 0.0025],
};

/** Weekly change (fraction of bodyweight) calories are aimed at. */
export const PHASE_AIM: Record<DietPhase, number> = {
  cut: -0.005,
  maintenance: 0,
  bulk: 0.001875, // middle of the 0.125–0.25% band
};

export const KCAL_PER_LB = 500; // ~3500 kcal/lb of bodyweight, spread over a week
export const LOOKBACK_WEEKS = 6;

export function parseDay(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function toISODay(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function mondayOf(d: Date): Date {
  const copy = new Date(d);
  const dow = (copy.getDay() + 6) % 7; // JS Sunday=0 → Mon-based index
  copy.setDate(copy.getDate() - dow);
  return copy;
}

function addDays(d: Date, days: number): Date {
  const copy = new Date(d);
  copy.setDate(copy.getDate() + days);
  return copy;
}

/** Average of every Mon–Sun week that has at least one weigh-in.
 *  Keyed by Monday ISO. Weeks whose Sunday hasn't happened are still included
 *  so the UI can render a live "current week" average — callers that need only
 *  completed weeks filter by `monday < mondayOf(today)`. */
export function computeWeeklyAverages(
  daily: Record<string, number>
): Record<string, number> {
  const weeks: Record<string, { sum: number; n: number }> = {};
  for (const [iso, w] of Object.entries(daily)) {
    const monday = toISODay(mondayOf(parseDay(iso)));
    const acc = weeks[monday] ?? { sum: 0, n: 0 };
    acc.sum += w;
    acc.n += 1;
    weeks[monday] = acc;
  }
  const out: Record<string, number> = {};
  for (const [m, a] of Object.entries(weeks)) out[m] = a.sum / a.n;
  return out;
}

export function latestBodyweight(
  daily: Record<string, number>,
  weekly: Record<string, number>
): number | null {
  const dailyKeys = Object.keys(daily).sort();
  if (dailyKeys.length) return daily[dailyKeys[dailyKeys.length - 1]];
  const weekKeys = Object.keys(weekly).sort();
  if (weekKeys.length) return weekly[weekKeys[weekKeys.length - 1]];
  return null;
}

/** Average weekly lbs change over the last `weeks` completed weeks — telescoping
 *  difference between the most recent completed week and the one `weeks` before. */
export function fourWeekRate(
  weekly: Record<string, number>,
  today = new Date(),
  weeks = 4
): number | null {
  const currentMonday = toISODay(mondayOf(today));
  const available = Object.keys(weekly)
    .filter((m) => m < currentMonday)
    .sort();
  if (available.length < 2) return null;

  const span = Math.min(weeks, available.length - 1);
  const recent = available[available.length - 1];
  const past = available[available.length - 1 - span];
  const weeksElapsed =
    (parseDay(recent).getTime() - parseDay(past).getTime()) /
    (7 * 24 * 60 * 60 * 1000);
  return (weekly[recent] - weekly[past]) / weeksElapsed;
}

/** Acceptable weekly-rate band in lb/wk — the phase percentages converted to
 *  lb at the exact bodyweight (no rounding beyond float noise), e.g. a 164 lb
 *  cut accepts −1.64 to −0.82 lb/wk. */
export function targetRateLbs(
  phase: DietPhase,
  bodyweight: number
): [number, number] {
  const [lo, hi] = PHASE_TARGETS[phase];
  const min = Math.min(lo, hi) * bodyweight;
  const max = Math.max(lo, hi) * bodyweight;
  const r = (x: number) => Math.round(x * 1e4) / 1e4;
  return [r(min), r(max)];
}

/** lb/week the calorie targets aim for in a phase. */
export function aimRateLbs(phase: DietPhase, bodyweight: number): number {
  return PHASE_AIM[phase] * bodyweight;
}

export type DietStatus = "on_track" | "too_slow" | "too_fast" | "losing" | "gaining";

export function checkStatus(
  phase: DietPhase,
  bodyweight: number | null,
  actualRate: number | null
): DietStatus | null {
  if (actualRate === null || bodyweight === null) return null;
  const [min, max] = targetRateLbs(phase, bodyweight);
  if (phase === "maintenance") {
    if (actualRate < min) return "losing";
    if (actualRate > max) return "gaining";
    return "on_track";
  }
  if (phase === "cut") {
    if (actualRate > max) return "too_slow";
    if (actualRate < min) return "too_fast";
    return "on_track";
  }
  if (actualRate < min) return "too_slow";
  if (actualRate > max) return "too_fast";
  return "on_track";
}

export const REEVAL_MIN_WEEKS = 2;
export const REEVAL_MIN_DAYS = 14;

/** Completed weeks (Mon–Sun, before the current week) on/after the week of
 *  the last diet change — the only data valid for judging that change. */
export function weeksSinceChange(
  weekly: Record<string, number>,
  history: DietHistoryEntry[],
  today = new Date()
): string[] {
  if (!history.length) return [];
  const lastChange = history.map((h) => h.changed_on).sort().pop()!;
  const changeMonday = toISODay(mondayOf(parseDay(lastChange)));
  const currentMonday = toISODay(mondayOf(today));
  return Object.keys(weekly)
    .filter((m) => m >= changeMonday && m < currentMonday)
    .sort();
}

/** True while a diet change is too fresh to judge: at least 14 days must
 *  pass AND at least 2 completed weekly averages must exist on/after the
 *  change week before status/recommendation evaluate again. */
export function isPendingReevaluation(
  weekly: Record<string, number>,
  history: DietHistoryEntry[],
  today = new Date()
): boolean {
  if (!history.length) return false;
  const lastChange = history.map((h) => h.changed_on).sort().pop()!;
  const daysSince =
    (today.getTime() - parseDay(lastChange).getTime()) /
    (24 * 60 * 60 * 1000);
  if (daysSince < REEVAL_MIN_DAYS) return true;
  return weeksSinceChange(weekly, history, today).length < REEVAL_MIN_WEEKS;
}

function weekRate(
  weekly: Record<string, number>,
  weeks: string[],
  span: number
): number | null {
  if (weeks.length <= span) return null;
  const recent = weeks[weeks.length - 1];
  const past = weeks[weeks.length - 1 - span];
  const weeksElapsed =
    (parseDay(recent).getTime() - parseDay(past).getTime()) /
    (7 * 24 * 60 * 60 * 1000);
  return (weekly[recent] - weekly[past]) / weeksElapsed;
}

export interface RateSnapshot {
  w2: number | null;
  w3: number | null;
  w4: number | null;
  /** Median of the available 2/3/4-week rates — robust to single-week noise. */
  evaluation: number | null;
}

/** Trend measured only over post-change weeks: the 2, 3 and 4-week rates
 *  (whichever have enough data) plus their median for evaluation. */
export function ratesSinceChange(
  weekly: Record<string, number>,
  history: DietHistoryEntry[],
  today = new Date()
): RateSnapshot {
  const weeks = weeksSinceChange(weekly, history, today);
  const w2 = weekRate(weekly, weeks, 2);
  const w3 = weekRate(weekly, weeks, 3);
  const w4 = weekRate(weekly, weeks, 4);
  const avail = [w2, w3, w4].filter((v): v is number => v !== null).sort(
    (a, b) => a - b
  );
  let evaluation: number | null = null;
  if (avail.length) {
    evaluation =
      avail.length % 2
        ? avail[(avail.length - 1) / 2]
        : (avail[avail.length / 2 - 1] + avail[avail.length / 2]) / 2;
  }
  return { w2, w3, w4, evaluation };
}

/** Maintenance back-calculated from the observed trend at the given intake. */
export function estimateMaintenance(
  actualRate: number,
  currentIntake: number
): number {
  return currentIntake - actualRate * KCAL_PER_LB;
}

/** The intake actually in effect while the current trend was measured — latest
 *  history entry logged at or before the most recent *completed* weekly
 *  average's Sunday. The live (incomplete) current week never counts — a
 *  weekly average doesn't exist until the week finishes. */
export function intakeDuringTrend(
  history: DietHistoryEntry[],
  weekly: Record<string, number>,
  fallback: number,
  today = new Date()
): number {
  if (!history.length) return fallback;
  const currentMonday = toISODay(mondayOf(today));
  const completed = Object.keys(weekly)
    .filter((m) => m < currentMonday)
    .sort();
  if (!completed.length) return fallback;
  const cutoff = toISODay(addDays(parseDay(completed.pop()!), 6));
  const eligible = history.filter((h) => h.changed_on <= cutoff);
  if (!eligible.length) return fallback;
  return eligible.sort((a, b) => b.changed_on.localeCompare(a.changed_on))[0]
    .calorie_intake;
}

/** Day-weighted average of the calorie targets actually in effect over the
 *  same weeks the weight trend was measured (mid-week to mid-week, since a
 *  weekly average describes the middle of its week). Unlike
 *  `intakeDuringTrend` this respects diet changes made inside the window. */
export function averageIntakeOverTrend(
  history: DietHistoryEntry[],
  weekly: Record<string, number>,
  fallback: number,
  today = new Date()
): number {
  if (!history.length) return fallback;
  const sorted = [...history].sort((a, b) => a.changed_on.localeCompare(b.changed_on));
  const since = weeksSinceChange(weekly, history, today);
  const currentMonday = toISODay(mondayOf(today));
  const completed = Object.keys(weekly).filter((m) => m < currentMonday).sort();
  const weeks =
    since.length >= 3
      ? since
      : completed.slice(completed.length - 1 - Math.min(4, completed.length - 1));
  if (weeks.length < 2) return fallback;
  const start = addDays(parseDay(weeks[0]), 3);
  const end = addDays(parseDay(weeks[weeks.length - 1]), 3);
  let sum = 0;
  let n = 0;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const iso = toISODay(d);
    let kcal = sorted[0].calorie_intake;
    for (const h of sorted) if (h.changed_on <= iso) kcal = h.calorie_intake;
    sum += kcal;
    n++;
  }
  return n ? sum / n : fallback;
}

/** History reduced to the moments calories actually changed (oldest first) —
 *  phase- or fat-only edits don't restart the 2-week evaluation clock. */
export function calorieChanges(history: DietHistoryEntry[]): DietHistoryEntry[] {
  const sorted = [...history].sort((a, b) => a.changed_on.localeCompare(b.changed_on));
  const out: DietHistoryEntry[] = [];
  for (const h of sorted) {
    const last = out[out.length - 1];
    if (!last || Math.round(last.calorie_intake) !== Math.round(h.calorie_intake)) out.push(h);
  }
  return out;
}

export type MaintenanceSource = "trend" | "previous";

/** Calories that hold weight. With ≥2 completed weeks since the last calorie
 *  change it's computed fresh (trend + average intake); otherwise the most
 *  recent earlier calorie window that did have enough data is reused.
 *  Estimates implying a swing over 1% of bodyweight per week are noise and
 *  skipped. Returns null when nothing usable exists. */
export function maintenanceCalories(
  weekly: Record<string, number>,
  history: DietHistoryEntry[],
  bodyweight: number,
  fallbackIntake: number,
  today = new Date()
): { kcal: number; source: MaintenanceSource } | null {
  const changes = calorieChanges(history);
  if (!changes.length) return null;
  const maxSwing = 0.01 * bodyweight * KCAL_PER_LB;
  if (!isPendingReevaluation(weekly, changes, today)) {
    const rate =
      ratesSinceChange(weekly, changes, today).evaluation ?? fourWeekRate(weekly, today);
    if (rate !== null) {
      const intake = averageIntakeOverTrend(changes, weekly, fallbackIntake, today);
      if (Math.abs(rate * KCAL_PER_LB) <= maxSwing)
        return { kcal: estimateMaintenance(rate, intake), source: "trend" };
    }
  }
  for (let i = changes.length - 1; i >= 0; i--) {
    const m = entryMaintenance(weekly, changes, i, today);
    if (m !== null && Math.abs(changes[i].calorie_intake - m) <= maxSwing)
      return { kcal: m, source: "previous" };
  }
  return null;
}

/** Maintenance estimate during a single history entry's active window:
 *  the entry's intake minus the weight trend measured over the completed
 *  weekly averages that happened while those targets were in effect.
 *  Returns null when the window has fewer than 2 completed weeks. */
export function entryMaintenance(
  weekly: Record<string, number>,
  history: DietHistoryEntry[],
  index: number,
  today = new Date()
): number | null {
  const h = history[index];
  if (!h) return null;
  const start = toISODay(mondayOf(parseDay(h.changed_on)));
  const end =
    index + 1 < history.length
      ? toISODay(mondayOf(parseDay(history[index + 1].changed_on)))
      : null;
  const currentMonday = toISODay(mondayOf(today));
  const weeks = Object.keys(weekly)
    .filter(
      (m) => m >= start && m < currentMonday && (end === null || m < end)
    )
    .sort();
  if (weeks.length < 2) return null;
  const weeksElapsed =
    (parseDay(weeks[weeks.length - 1]).getTime() -
      parseDay(weeks[0]).getTime()) /
    (7 * 24 * 60 * 60 * 1000);
  if (weeksElapsed <= 0) return null;
  const rate = (weekly[weeks[weeks.length - 1]] - weekly[weeks[0]]) / weeksElapsed;
  return h.calorie_intake - rate * KCAL_PER_LB;
}

export const CARB_MIN_SHARE = 0.35;
export const PROTEIN_MIN_PER_LB = 1;
export const FAT_MIN_PER_LB = 0.3;

export interface MacroPlan {
  protein_per_lb: number;
  protein_g: number;
  fat_g: number;
  carbs_g: number;
}

/** Macro floor rules: protein ≥ 1 g/lb, fat ≥ 0.3 g/lb, carbs ≥ 35% of
 *  calories. When carbs fall below 35%, protein drops to the 1 g/lb floor
 *  first; if that's still not enough, fat is reduced toward its floor.
 *  `fatG` is the preferred value from Settings — it acts as the ceiling. */
export function enforceMacroFloors(
  calorieIntake: number,
  proteinPerLb: number,
  fatG: number,
  bodyweight: number
): MacroPlan {
  const minFat = FAT_MIN_PER_LB * bodyweight;
  const minProtein = PROTEIN_MIN_PER_LB * bodyweight;
  let protein = Math.max(PROTEIN_MIN_PER_LB, proteinPerLb) * bodyweight;
  let fat = Math.max(fatG, minFat);
  if (calorieIntake > 0) {
    const minCarbs = (CARB_MIN_SHARE * calorieIntake) / 4;
    const carbs = () => (calorieIntake - protein * 4 - fat * 9) / 4;
    // 1) carbs short → shave protein only as far as needed (never under 1 g/lb)
    if (carbs() < minCarbs) {
      protein = Math.max(
        minProtein,
        Math.min(protein, (calorieIntake - fat * 9) / 4 - minCarbs)
      );
    }
    // 2) still short → lower fat toward its floor
    if (carbs() < minCarbs) {
      fat = Math.max(
        minFat,
        Math.min(fat, (calorieIntake - protein * 4 - minCarbs * 4) / 9)
      );
    }
  }
  return {
    protein_per_lb: bodyweight > 0 ? protein / bodyweight : proteinPerLb,
    protein_g: protein,
    fat_g: fat,
    carbs_g: Math.max(0, (calorieIntake - protein * 4 - fat * 9) / 4),
  };
}

/** Protein each phase starts from (g per lb) before the minimums trim it. */
export const PROTEIN_DEFAULT_PER_LB: Record<DietPhase, number> = {
  cut: 1.3,
  maintenance: 1.15,
  bulk: 1.15,
};

/** Fat recommended for a height: cm ÷ 2.2 (grams). */
export const recommendedFatG = (heightCm: number) => Math.round(heightCm / 2.2);

/** Phase macro plan for fixed calories: protein from the phase default, fat
 *  at the recommended amount (or the typed target), carbs take the rest —
 *  then the minimums are enforced (protein is trimmed first, then fat). */
export function planMacros(
  phase: DietPhase,
  calorieIntake: number,
  bodyweight: number,
  fatTarget: number,
  proteinPerLb: number = PROTEIN_DEFAULT_PER_LB[phase]
): MacroPlan {
  return enforceMacroFloors(calorieIntake, proteinPerLb, fatTarget, bodyweight);
}

export type TargetViolation = "protein" | "fat" | "carbs";

/** Minimum-guideline check for hand-edited targets (all phases). */
export function validateTargets(
  t: { calories: number; protein_g: number; fat_g: number; carbs_g: number },
  bodyweight: number | null
): TargetViolation[] {
  const out: TargetViolation[] = [];
  const eps = 0.5;
  if (bodyweight !== null) {
    if (t.protein_g < PROTEIN_MIN_PER_LB * bodyweight - eps) out.push("protein");
    if (t.fat_g < FAT_MIN_PER_LB * bodyweight - eps) out.push("fat");
  }
  if (t.calories > 0 && t.carbs_g * 4 < CARB_MIN_SHARE * t.calories - eps * 4)
    out.push("carbs");
  return out;
}

export interface Recommendation {
  maintenance_estimate: number;
  calorie_intake: number;
  protein_per_lb: number;
  protein_g: number;
  fat_g: number;
  carbs_g: number;
}

export function recommend(
  settings: DietSettings,
  bodyweight: number,
  actualRate: number,
  intakeForTrend: number
): Recommendation {
  const target = aimRateLbs(settings.phase, bodyweight);
  const maintenance = estimateMaintenance(actualRate, intakeForTrend);
  const suggested = maintenance + target * KCAL_PER_LB;
  const plan = planMacros(
    settings.phase,
    suggested,
    bodyweight,
    settings.height_cm ? recommendedFatG(settings.height_cm) : settings.fat_g
  );
  return {
    maintenance_estimate: maintenance,
    calorie_intake: suggested,
    protein_per_lb: plan.protein_per_lb,
    protein_g: plan.protein_g,
    fat_g: plan.fat_g,
    carbs_g: plan.carbs_g,
  };
}
