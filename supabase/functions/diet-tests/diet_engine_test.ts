import {
  checkStatus,
  computeWeeklyAverages,
  enforceMacroFloors,
  entryMaintenance,
  estimateMaintenance,
  fourWeekRate,
  averageIntakeOverTrend,
  calorieChanges,
  maintenanceCalories,
  validateTargets,
  intakeDuringTrend,
  isPendingReevaluation,
  latestBodyweight,
  mondayOf,
  parseDay,
  planMacros,
  ratesSinceChange,
  recommend,
  targetRateLbs,
  toISODay,
  weeksSinceChange,
} from "../../../src/lib/diet-engine.ts";
import type {
  DietHistoryEntry,
  DietPhase,
  DietSettings,
} from "../../../src/lib/types.ts";

// ─── helpers ─────────────────────────────────────────────────────────────────

function equal(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error(`Expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
  }
}

function close(a: number | null, b: number | null, eps = 1e-6) {
  if (a === null || b === null) {
    if (a !== b) throw new Error(`Expected ${b}, got ${a}`);
    return;
  }
  if (Math.abs(a - b) > eps) throw new Error(`Expected ~${b}, got ${a}`);
}

const TODAY = parseDay("2026-11-27"); // a Friday

const hist = (
  changed_on: string,
  calorie_intake: number,
  phase: DietPhase = "cut",
): DietHistoryEntry => ({
  id: changed_on,
  user_id: "u",
  changed_on,
  phase,
  calorie_intake,
  protein_g: 180,
  carbs_g: 200,
  fat_g: 90,
});

const settings = (over: Partial<DietSettings> = {}): DietSettings => ({
  user_id: "u",
  phase: "cut",
  calorie_intake: 2300,
  protein_g: 184,
  carbs_g: 186,
  fat_g: 94,
  protein_per_lb: 1.15,
  ...over,
});

/** One weigh-in per week on Monday → weekly average equals that value. */
const weeklyOf = (m: Record<string, number>) => ({ ...m });

// ─── date helpers ────────────────────────────────────────────────────────────

Deno.test("parseDay/toISODay round-trip", () => {
  const d = parseDay("2026-11-27");
  equal(d.getFullYear(), 2026);
  equal(d.getMonth(), 10); // November
  equal(d.getDate(), 27);
  equal(toISODay(d), "2026-11-27");
});

Deno.test("toISODay zero-pads month and day", () => {
  equal(toISODay(new Date(2026, 0, 5)), "2026-01-05");
});

Deno.test("mondayOf keeps a Monday on itself", () => {
  equal(toISODay(mondayOf(parseDay("2026-11-23"))), "2026-11-23");
});

Deno.test("mondayOf maps mid-week days back to Monday", () => {
  equal(toISODay(mondayOf(parseDay("2026-11-27"))), "2026-11-23"); // Fri
  equal(toISODay(mondayOf(parseDay("2026-11-26"))), "2026-11-23"); // Thu
});

Deno.test("mondayOf maps Sunday to the same week's Monday", () => {
  equal(toISODay(mondayOf(parseDay("2026-11-29"))), "2026-11-23");
});

Deno.test("mondayOf crosses a month boundary", () => {
  equal(toISODay(mondayOf(parseDay("2026-12-01"))), "2026-11-30"); // Tue
});

// ─── computeWeeklyAverages ───────────────────────────────────────────────────

Deno.test("computeWeeklyAverages averages a single week", () => {
  const out = computeWeeklyAverages({
    "2026-11-23": 160,
    "2026-11-24": 161,
    "2026-11-25": 162,
  });
  close(out["2026-11-23"], 161);
});

Deno.test("computeWeeklyAverages groups Sunday into the earlier week", () => {
  const out = computeWeeklyAverages({
    "2026-11-28": 160, // Sat
    "2026-11-29": 162, // Sun — still week of Nov 23
    "2026-11-30": 155, // next Monday
  });
  close(out["2026-11-23"], 161);
  close(out["2026-11-30"], 155);
});

Deno.test("computeWeeklyAverages handles sparse weeks", () => {
  const out = computeWeeklyAverages({ "2026-11-26": 170 });
  close(out["2026-11-23"], 170);
});

Deno.test("computeWeeklyAverages returns {} for no data", () => {
  equal(computeWeeklyAverages({}), {});
});

// ─── latestBodyweight ────────────────────────────────────────────────────────

Deno.test("latestBodyweight prefers the newest daily entry", () => {
  close(
    latestBodyweight(
      { "2026-11-20": 160, "2026-11-25": 158 },
      { "2026-11-23": 170 },
    ),
    158,
  );
});

Deno.test("latestBodyweight falls back to the newest weekly average", () => {
  close(latestBodyweight({}, { "2026-11-09": 165, "2026-11-16": 163 }), 163);
});

Deno.test("latestBodyweight returns null when empty", () => {
  equal(latestBodyweight({}, {}), null);
});

// ─── fourWeekRate ────────────────────────────────────────────────────────────

Deno.test("fourWeekRate telescopes over the available span", () => {
  const weekly = weeklyOf({
    "2026-10-26": 165,
    "2026-11-02": 164,
    "2026-11-09": 163,
    "2026-11-16": 162,
    "2026-11-23": 161, // current week — excluded
  });
  // (162 - 165) / 3 completed weeks
  close(fourWeekRate(weekly, TODAY), -1);
});

Deno.test("fourWeekRate works with only two completed weeks", () => {
  close(
    fourWeekRate(weeklyOf({ "2026-11-09": 163, "2026-11-16": 162 }), TODAY),
    -1,
  );
});

Deno.test("fourWeekRate returns null with one week", () => {
  equal(fourWeekRate(weeklyOf({ "2026-11-16": 162 }), TODAY), null);
});

Deno.test("fourWeekRate returns null when only the live week exists", () => {
  equal(fourWeekRate(weeklyOf({ "2026-11-23": 160 }), TODAY), null);
});

Deno.test("fourWeekRate clamps the span to `weeks`", () => {
  const weekly = weeklyOf({
    "2026-10-26": 170,
    "2026-11-02": 167,
    "2026-11-09": 164,
    "2026-11-16": 162,
  });
  // span=2 → 11-16 vs 11-02 over 2 weeks
  close(fourWeekRate(weekly, TODAY, 2), (162 - 167) / 2);
  // span=4 clamps to 3 → 11-16 vs 10-26 over 3 weeks
  close(fourWeekRate(weekly, TODAY, 4), (162 - 170) / 3);
});

// ─── targetRateLbs ───────────────────────────────────────────────────────────

Deno.test("targetRateLbs gives the exact cut band (0.5%–1%/wk)", () => {
  // -1%..-0.5%/wk of 164 lb = [-1.64, -0.82]
  const [min, max] = targetRateLbs("cut", 164);
  close(min, -1.64);
  close(max, -0.82);
});

Deno.test("targetRateLbs returns the bulk range", () => {
  // +0.125%..+0.25%/wk of 160 lb → [0.2, 0.4]
  const [min, max] = targetRateLbs("bulk", 160);
  close(min, 0.2);
  close(max, 0.4);
});

// ─── checkStatus ─────────────────────────────────────────────────────────────

Deno.test("checkStatus cut: in-band is on_track", () => {
  equal(checkStatus("cut", 164, -0.85), "on_track"); // band [-1.64, -0.82]
  equal(checkStatus("cut", 164, -0.8), "too_slow"); // just under 0.5%/wk
  equal(checkStatus("cut", 164, -1.5), "on_track"); // up to ~1%/wk is fine
});

Deno.test("checkStatus cut: not losing enough is too_slow", () => {
  equal(checkStatus("cut", 164, -0.5), "too_slow");
  equal(checkStatus("cut", 164, 0.2), "too_slow"); // gaining on a cut
});

Deno.test("checkStatus cut: losing too much is too_fast", () => {
  equal(checkStatus("cut", 164, -1.7), "too_fast"); // beyond 1%/wk
});

Deno.test("checkStatus bulk: in-band is on_track", () => {
  equal(checkStatus("bulk", 160, 0.3), "on_track"); // band [0.2, 0.4]
});

Deno.test("checkStatus bulk: not gaining enough is too_slow", () => {
  equal(checkStatus("bulk", 160, 0.1), "too_slow");
  equal(checkStatus("bulk", 160, -0.5), "too_slow"); // losing on a bulk
});

Deno.test("checkStatus bulk: gaining too much is too_fast", () => {
  equal(checkStatus("bulk", 160, 1.0), "too_fast");
});

Deno.test("checkStatus returns null without a rate or bodyweight", () => {
  equal(checkStatus("cut", null, -0.85), null);
  equal(checkStatus("cut", 164, null), null);
  equal(checkStatus("cut", null, null), null);
});

// ─── weeksSinceChange ────────────────────────────────────────────────────────

Deno.test("weeksSinceChange returns completed weeks on/after the change week", () => {
  const weekly = weeklyOf({
    "2026-10-26": 170, // before the change — excluded
    "2026-11-02": 169,
    "2026-11-09": 168,
    "2026-11-16": 167,
    "2026-11-23": 166, // live week — excluded
  });
  const out = weeksSinceChange(weekly, [hist("2026-11-05", 2200)], TODAY);
  equal(out, ["2026-11-02", "2026-11-09", "2026-11-16"]);
});

Deno.test("weeksSinceChange includes the change week itself", () => {
  const weekly = weeklyOf({ "2026-11-16": 167 });
  equal(weeksSinceChange(weekly, [hist("2026-11-16", 2200)], TODAY), [
    "2026-11-16",
  ]);
});

Deno.test("weeksSinceChange returns [] without history", () => {
  equal(weeksSinceChange(weeklyOf({ "2026-11-16": 167 }), [], TODAY), []);
});

Deno.test("weeksSinceChange uses the latest change when several exist", () => {
  const weekly = weeklyOf({
    "2026-11-02": 169,
    "2026-11-09": 168,
    "2026-11-16": 167,
  });
  const h = [hist("2026-11-02", 2500), hist("2026-11-12", 2200)];
  equal(weeksSinceChange(weekly, h, TODAY), ["2026-11-09", "2026-11-16"]);
});

// ─── isPendingReevaluation ───────────────────────────────────────────────────

Deno.test("isPendingReevaluation is false without history", () => {
  equal(isPendingReevaluation({}, [], TODAY), false);
});

Deno.test("isPendingReevaluation is true within 14 days of a change", () => {
  const weekly = weeklyOf({ "2026-11-16": 167, "2026-11-09": 168 });
  equal(isPendingReevaluation(weekly, [hist("2026-11-20", 2200)], TODAY), true);
});

Deno.test("isPendingReevaluation is true past 14d but <2 completed weeks", () => {
  const weekly = weeklyOf({ "2026-10-26": 170 });
  equal(isPendingReevaluation(weekly, [hist("2026-10-28", 2200)], TODAY), true);
});

Deno.test("isPendingReevaluation is false with 14d + 2 completed weeks", () => {
  const weekly = weeklyOf({
    "2026-10-26": 170,
    "2026-11-02": 169,
    "2026-11-16": 168,
  });
  equal(isPendingReevaluation(weekly, [hist("2026-10-28", 2200)], TODAY), false);
});

// ─── ratesSinceChange ────────────────────────────────────────────────────────

Deno.test("ratesSinceChange computes the 2/3-week rates and their median", () => {
  const weekly = weeklyOf({
    "2026-10-26": 170,
    "2026-11-02": 168,
    "2026-11-09": 167,
    "2026-11-16": 166,
  });
  const r = ratesSinceChange(weekly, [hist("2026-10-26", 2200)], TODAY);
  close(r.w2, (166 - 168) / 2); // 11-16 vs 11-02
  close(r.w3, (166 - 170) / 3); // 11-16 vs 10-26
  equal(r.w4, null); // only 4 weeks
  close(r.evaluation, ((166 - 168) / 2 + (166 - 170) / 3) / 2);
});

Deno.test("ratesSinceChange fills w4 with five post-change weeks", () => {
  const weekly = weeklyOf({
    "2026-10-19": 172,
    "2026-10-26": 170,
    "2026-11-02": 168,
    "2026-11-09": 167,
    "2026-11-16": 166,
  });
  const r = ratesSinceChange(weekly, [hist("2026-10-19", 2500)], TODAY);
  close(r.w4, (166 - 172) / 4); // -1.5
  // median of {-1, -4/3, -1.5} → -4/3
  close(r.evaluation, -4 / 3);
});

Deno.test("ratesSinceChange returns nulls with too little data", () => {
  const weekly = weeklyOf({ "2026-11-16": 166 });
  const r = ratesSinceChange(weekly, [hist("2026-11-16", 2200)], TODAY);
  equal(r.w2, null);
  equal(r.w3, null);
  equal(r.w4, null);
  equal(r.evaluation, null);
});

// ─── estimateMaintenance ─────────────────────────────────────────────────────

Deno.test("estimateMaintenance adds back the deficit", () => {
  // losing 1 lb/wk at 2300 kcal → maintenance 2800
  close(estimateMaintenance(-1, 2300), 2800);
});

Deno.test("estimateMaintenance subtracts a surplus", () => {
  close(estimateMaintenance(0.5, 3000), 2750);
});

Deno.test("estimateMaintenance returns intake at zero rate", () => {
  close(estimateMaintenance(0, 2400), 2400);
});

// ─── intakeDuringTrend ───────────────────────────────────────────────────────

Deno.test("intakeDuringTrend picks the latest change before the last completed week ends", () => {
  const weekly = weeklyOf({ "2026-11-09": 168, "2026-11-16": 166 });
  const h = [hist("2026-11-01", 2500), hist("2026-11-20", 2200)];
  // cutoff = Sunday of the 11-16 week = 11-22 → the 11-20 change counts
  close(intakeDuringTrend(h, weekly, 2300, TODAY), 2200);
});

Deno.test("intakeDuringTrend ignores changes after the trend window", () => {
  const weekly = weeklyOf({ "2026-11-09": 168, "2026-11-16": 166 });
  const h = [hist("2026-11-01", 2500), hist("2026-11-24", 2100)];
  close(intakeDuringTrend(h, weekly, 2300, TODAY), 2500);
});

Deno.test("intakeDuringTrend falls back with no history or no completed weeks", () => {
  close(intakeDuringTrend([], { "2026-11-16": 166 }, 2300, TODAY), 2300);
  close(
    intakeDuringTrend([hist("2026-11-01", 2500)], {}, 2300, TODAY),
    2300,
  );
});

Deno.test("averageIntakeOverTrend day-weights a diet change inside the trend window", () => {
  const weekly = weeklyOf({ "2026-10-26": 170, "2026-11-02": 169, "2026-11-09": 168, "2026-11-16": 167 });
  const h = [hist("2026-10-01", 2500), hist("2026-11-12", 2000)];
  // mid-week window 10-29..11-19: 14 days at 2500 + 8 days at 2000
  close(averageIntakeOverTrend(h, weekly, 1800, TODAY), (14 * 2500 + 8 * 2000) / 22, 1e-6);
});

Deno.test("averageIntakeOverTrend falls back without history or enough weeks", () => {
  close(averageIntakeOverTrend([], { "2026-11-09": 168 }, 1800, TODAY), 1800);
  close(averageIntakeOverTrend([hist("2026-11-01", 2500)], { "2026-11-09": 168 }, 1800, TODAY), 1800);
});

Deno.test("intakeDuringTrend ignores the live week even if logged", () => {
  const weekly = weeklyOf({ "2026-11-16": 166, "2026-11-23": 165 });
  const h = [hist("2026-11-24", 2100)];
  // cutoff stays 11-22 (Sunday of last *completed* week) → 11-24 change out
  close(intakeDuringTrend(h, weekly, 2300, TODAY), 2300);
});

// ─── entryMaintenance ────────────────────────────────────────────────────────

Deno.test("entryMaintenance estimates maintenance over an entry's window", () => {
  const weekly = weeklyOf({
    "2026-10-26": 170,
    "2026-11-02": 169,
    "2026-11-09": 168,
    "2026-11-16": 167,
  });
  const h = [hist("2026-10-26", 2500), hist("2026-11-16", 2200)];
  // entry 0 active for weeks 10-26, 11-02, 11-09 → rate (168-170)/2 = -1
  close(entryMaintenance(weekly, h, 0, TODAY), 2500 + 500);
});

Deno.test("entryMaintenance returns null under 2 completed weeks", () => {
  const weekly = weeklyOf({ "2026-11-16": 167 });
  equal(entryMaintenance(weekly, [hist("2026-11-16", 2200)], 0, TODAY), null);
});

Deno.test("entryMaintenance returns null for a missing index", () => {
  equal(
    entryMaintenance(weeklyOf({ "2026-11-16": 167 }), [], 0, TODAY),
    null,
  );
});

Deno.test("entryMaintenance excludes the live week", () => {
  const weekly = weeklyOf({ "2026-11-16": 167, "2026-11-23": 166 });
  // only one completed week → still null even though two keys exist
  equal(entryMaintenance(weekly, [hist("2026-11-16", 2200)], 0, TODAY), null);
});

// ─── enforceMacroFloors ──────────────────────────────────────────────────────

Deno.test("enforceMacroFloors leaves a compliant plan untouched", () => {
  const p = enforceMacroFloors(3000, 1.15, 80, 160);
  close(p.protein_per_lb, 1.15);
  close(p.protein_g, 184);
  close(p.fat_g, 80);
  close(p.carbs_g, (3000 - 184 * 4 - 80 * 9) / 4); // 386
});

Deno.test("enforceMacroFloors raises protein to the 1 g/lb floor", () => {
  const p = enforceMacroFloors(3000, 0.8, 80, 160);
  close(p.protein_per_lb, 1);
  close(p.protein_g, 160);
  close(p.carbs_g, (3000 - 640 - 720) / 4); // 410
});

Deno.test("enforceMacroFloors trims protein only as far as needed when carbs run short", () => {
  // 2300 kcal, 1.15 g/lb, 94 g fat → carbs would fall under 35% (201.25 g)
  const p = enforceMacroFloors(2300, 1.15, 94, 160);
  close(p.protein_g, (2300 - 94 * 9) / 4 - 201.25); // 162.25 — just above the floor
  close(p.protein_per_lb, 162.25 / 160);
  close(p.fat_g, 94);
  close(p.carbs_g, 201.25); // exactly 35%
});

Deno.test("enforceMacroFloors raises fat typed below its floor", () => {
  const p = enforceMacroFloors(3000, 1.15, 20, 160);
  close(p.fat_g, 48); // 0.3 × 160
});

Deno.test("enforceMacroFloors clamps fat to its floor on very low calories", () => {
  const p = enforceMacroFloors(1500, 1, 90, 160);
  close(p.fat_g, 48); // 0.3 g/lb floor wins over the 37g carb cap
  close(p.carbs_g, (1500 - 640 - 48 * 9) / 4); // 107
});

Deno.test("enforceMacroFloors handles zero calories without dividing by zero", () => {
  const p = enforceMacroFloors(0, 1.15, 94, 160);
  close(p.protein_g, 184);
  close(p.carbs_g, 0);
});

Deno.test("enforceMacroFloors never returns negative macros", () => {
  const p = enforceMacroFloors(800, 1, 90, 200);
  if (p.protein_g < 0 || p.fat_g < 0 || p.carbs_g < 0) {
    throw new Error(`negative macro: ${JSON.stringify(p)}`);
  }
  close(p.protein_g, 200); // floor still honored
  close(p.fat_g, 60); // 0.3*200
});

// ─── recommend ───────────────────────────────────────────────────────────────

Deno.test("recommend raises calories when a cut loses too fast", () => {
  const s = settings({ calorie_intake: 2500 });
  const r = recommend(s, 164, -1.2, 2500);
  // maintenance = 2500 + 1.2*500 = 3100; aim 0.5%/wk = −0.82 lb/wk → −410 kcal
  close(r.maintenance_estimate, 3100);
  close(r.calorie_intake, 2690);
  // cut macros: 1.3 g/lb protein, fat 94 (no height → settings fat), rest carbs
  close(r.protein_g, 1.3 * 164);
  close(r.fat_g, 94);
  close(r.carbs_g, (2690 - 1.3 * 164 * 4 - 94 * 9) / 4);
});

Deno.test("recommend suggests a surplus sized to the bulk target", () => {
  const s = settings({
    phase: "bulk",
    calorie_intake: 2800,
    fat_g: 94,
  });
  const r = recommend(s, 160, 0.4, 2800);
  // maintenance = 2800 - 0.4*500 = 2600; target mid (0.2+0.4)/2 = 0.3 → +150
  close(r.maintenance_estimate, 2600);
  close(r.calorie_intake, 2750);
  close(r.carbs_g, (2750 - 184 * 4 - 94 * 9) / 4); // 292
});

Deno.test("recommend keeps macro floors when the suggested intake is low", () => {
  const s = settings({ calorie_intake: 2300, protein_per_lb: 1.15, fat_g: 94 });
  const r = recommend(s, 160, -0.1, 2300); // barely cutting → small suggestion
  const plan = planMacros("cut", r.calorie_intake, 160, 94);
  close(r.protein_g, plan.protein_g);
  close(r.carbs_g, plan.carbs_g);
  if (r.protein_g < 160) throw new Error("protein dropped below floor");
});

// ─── planMacros (per-phase) ──────────────────────────────────────────────────

Deno.test("planMacros cut: protein 1.3 g/lb, recommended fat, rest carbs when everything fits", () => {
  const p = planMacros("cut", 3000, 160, 80);
  close(p.protein_g, 208);
  close(p.fat_g, 80);
  close(p.carbs_g, (3000 - 208 * 4 - 80 * 9) / 4);
});

Deno.test("planMacros cut: trims protein (not fat) to keep carbs at 35%", () => {
  const p = planMacros("cut", 2200, 160, 80);
  close(p.carbs_g * 4, 0.35 * 2200);
  close(p.fat_g, 80);
  close(p.protein_g, (2200 - 720) / 4 - 192.5); // 177.5
});

Deno.test("planMacros cut: at the protein floor, fat is lowered toward automatic", () => {
  const p = planMacros("cut", 1947, 155.7, 80);
  close(p.protein_g, 155.7);
  close(p.carbs_g * 4, 0.35 * 1947, 1e-6);
  if (p.fat_g >= 80 || p.fat_g < 0.3 * 155.7) throw new Error(`bad fat ${p.fat_g}`);
});

Deno.test("planMacros maintenance/bulk: protein 1.15 g/lb and recommended fat", () => {
  for (const ph of ["maintenance", "bulk"] as const) {
    const p = planMacros(ph, 2800, 160, 80);
    close(p.protein_per_lb, 1.15);
    close(p.fat_g, 80);
    close(p.carbs_g, (2800 - 184 * 4 - 80 * 9) / 4);
  }
});

Deno.test("planMacros never goes under any minimum when it can be avoided", () => {
  for (const ph of ["cut", "maintenance", "bulk"] as const) {
    for (const kcal of [1800, 2000, 2400, 3200]) {
      const p = planMacros(ph, kcal, 160, 80);
      if (p.protein_g < 160 - 1e-6) throw new Error(`${ph}/${kcal} protein ${p.protein_g}`);
      if (p.fat_g < 48 - 1e-6) throw new Error(`${ph}/${kcal} fat ${p.fat_g}`);
      if (p.carbs_g * 4 < 0.35 * kcal - 1e-6) throw new Error(`${ph}/${kcal} carbs ${p.carbs_g}`);
    }
  }
});

// ─── validateTargets ─────────────────────────────────────────────────────────

Deno.test("validateTargets passes a compliant plan", () => {
  equal(validateTargets({ calories: 2800, protein_g: 184, fat_g: 80, carbs_g: 331 }, 160), []);
});

Deno.test("validateTargets flags each broken minimum", () => {
  equal(validateTargets({ calories: 2800, protein_g: 150, fat_g: 80, carbs_g: 400 }, 160), ["protein"]);
  equal(validateTargets({ calories: 2800, protein_g: 184, fat_g: 40, carbs_g: 400 }, 160), ["fat"]);
  equal(validateTargets({ calories: 2800, protein_g: 184, fat_g: 80, carbs_g: 100 }, 160), ["carbs"]);
});

// ─── calorieChanges / maintenanceCalories ────────────────────────────────────

Deno.test("calorieChanges ignores phase- or fat-only history rows", () => {
  const h = [hist("2026-10-01", 2300), hist("2026-10-20", 2300, "maintenance"), hist("2026-11-01", 2000)];
  equal(calorieChanges(h).map((r) => r.changed_on), ["2026-10-01", "2026-11-01"]);
});

Deno.test("maintenanceCalories computes fresh once 2+ weeks follow the last calorie change", () => {
  const weekly = weeklyOf({
    "2026-10-05": 170, "2026-10-12": 169.5, "2026-10-19": 169, "2026-10-26": 168.5,
    "2026-11-02": 168, "2026-11-09": 167.5, "2026-11-16": 167,
  });
  const m = maintenanceCalories(weekly, [hist("2026-10-01", 2500)], 168, 2500, TODAY)!;
  equal(m.source, "trend");
  close(m.kcal, 2750, 1); // steady −0.5 lb/wk at 2500 kcal
});

Deno.test("maintenanceCalories reuses the previous window while the latest change is under 2 weeks old", () => {
  const weekly = weeklyOf({
    "2026-10-05": 170, "2026-10-12": 169.5, "2026-10-19": 169, "2026-10-26": 168.5,
    "2026-11-02": 168, "2026-11-09": 167.5, "2026-11-16": 167,
  });
  const h = [hist("2026-10-01", 2500), hist("2026-11-20", 2200)];
  const m = maintenanceCalories(weekly, h, 168, 2200, TODAY)!;
  equal(m.source, "previous");
  close(m.kcal, 2750, 1);
});

Deno.test("maintenanceCalories skips implausible swings and returns null without usable data", () => {
  const weekly = weeklyOf({ "2026-11-02": 170, "2026-11-09": 160, "2026-11-16": 150 }); // −10 lb/wk
  equal(maintenanceCalories(weekly, [hist("2026-10-01", 2500)], 160, 2500, TODAY), null);
  equal(maintenanceCalories({}, [], 160, 2500, TODAY), null);
});

Deno.test("bulk band is exact: +0.125%..+0.25%/wk of 155.7 lb", () => {
  const [min, max] = targetRateLbs("bulk", 155.7);
  close(min, 0.1946, 1e-4);
  close(max, 0.3893, 1e-4);
  equal(checkStatus("bulk", 155.7, 0.15), "too_slow");
  equal(checkStatus("bulk", 155.7, 0.3), "on_track");
  equal(checkStatus("bulk", 155.7, 0.42), "too_fast");
});
