"use client";

import { useCallback, useEffect, useState } from "react";
import { Equal, Languages, TrendingDown, TrendingUp } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createClient } from "@/lib/supabase/client";
import {
  computeWeeklyAverages,
  enforceMacroFloors,
  FAT_MIN_PER_LB,
  KCAL_PER_LB,
  latestBodyweight,
  maintenanceCalories,
  planMacros,
  PROTEIN_DEFAULT_PER_LB,
  aimRateLbs,
  toISODay,
} from "@/lib/diet-engine";
import {
  DEFAULT_DIET,
  type DietHistoryEntry,
  type DietPhase,
  type DietSettings,
} from "@/lib/types";
import { setLang, useT, type Lang } from "@/lib/lang";
import { cn } from "@/lib/utils";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: string;
}

type FatMode = "min" | "recommended" | "auto" | "custom";

const recommendedFat = (heightCm: number) => Math.round(heightCm / 2.2);
const minimumFat = (bodyweight: number) => Math.ceil(FAT_MIN_PER_LB * bodyweight);

/** Grams of fat each choice resolves to. "auto" is the most fat that fits the
 *  calories (carbs ≥ 35%), up to the recommended amount, never below minimum. */
function fatFor(
  mode: FatMode,
  heightCm: number | null,
  bodyweight: number | null,
  calories: number | null,
  proteinPerLb: number,
): number | null {
  const rec = heightCm ? recommendedFat(heightCm) : null;
  const min = bodyweight !== null ? minimumFat(bodyweight) : null;
  if (mode === "min") return min;
  if (mode === "recommended") return rec;
  if (mode === "auto") {
    if (rec === null || bodyweight === null || !calories) return null;
    const fit = enforceMacroFloors(calories, proteinPerLb, rec, bodyweight).fat_g;
    return Math.max(min ?? 0, Math.floor(fit));
  }
  return null;
}

/** Recommended that doesn't fit the calories falls back to automatic. */
function resolveMode(
  mode: FatMode,
  heightCm: number | null,
  bodyweight: number | null,
  calories: number | null,
  proteinPerLb: number,
): FatMode {
  if (mode !== "recommended") return mode;
  const rec = fatFor("recommended", heightCm, bodyweight, calories, proteinPerLb);
  const auto = fatFor("auto", heightCm, bodyweight, calories, proteinPerLb);
  return rec !== null && auto !== null && auto < rec ? "auto" : mode;
}

export function SettingsDialog({ open, onOpenChange, userId }: Props) {
  const supabase = createClient();
  const { lang, t } = useT();
  const [settings, setSettings] = useState<DietSettings | null>(null);
  const [phase, setPhase] = useState<DietPhase>("cut");
  const [heightCm, setHeightCm] = useState("");
  const [fatG, setFatG] = useState("");
  const [fatMode, setFatMode] = useState<FatMode>("recommended");
  const [latestWeight, setLatestWeight] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data } = await supabase
      .from("diet_settings")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle();
    const s = (data as DietSettings | null) ?? null;
    setSettings(s);
    setPhase(s?.phase ?? "cut");
    setHeightCm(s?.height_cm != null ? String(s.height_cm) : "");
    setFatG(s != null ? String(s.fat_g) : "");
    setNote(null);
    const { data: lw } = await supabase
      .from("weight_entries")
      .select("weight_lb")
      .order("entry_date", { ascending: false })
      .limit(1)
      .maybeSingle();
    const bw = (lw?.weight_lb as number | undefined) ?? null;
    setLatestWeight(bw);
    const h0 = s?.height_cm ?? null;
    const cal0 = s?.calorie_intake ?? null;
    const ppl0 = PROTEIN_DEFAULT_PER_LB[s?.phase ?? "cut"];
    const known = (["recommended", "min", "auto"] as FatMode[]).find(
      (m) => s && fatFor(m, h0, bw, cal0, ppl0) === s.fat_g,
    );
    setFatMode(s ? (known ?? "custom") : resolveMode("recommended", h0, bw, cal0, ppl0));
  }, [supabase, userId]);

  useEffect(() => {
    if (open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- async data fetch; setState happens after await
      void load();
      setSaved(false);
    }
  }, [open, load]);

  function onHeightChange(v: string) {
    setHeightCm(v);
    const h = parseFloat(v);
    if ((fatMode === "recommended" || fatMode === "auto") && Number.isFinite(h) && h > 0) {
      const m = resolveMode("recommended", h, latestWeight, settings?.calorie_intake ?? null, pplFor(phase));
      const g = fatFor(m, h, latestWeight, settings?.calorie_intake ?? null, pplFor(phase));
      setFatMode(m);
      if (g !== null) setFatG(String(g));
    }
  }

  async function save() {
    setSaving(true);
    const base = settings ?? { ...DEFAULT_DIET, user_id: userId };
    const h = parseFloat(heightCm);
    const heightVal = Number.isFinite(h) && h > 0 ? h : null;
    const f = parseFloat(fatG);
    const [{ data: weights }, { data: hist }] = await Promise.all([
      supabase.from("weight_entries").select("entry_date,weight_lb").order("entry_date"),
      supabase.from("diet_history").select("*").eq("user_id", userId).order("changed_on"),
    ]);
    const daily: Record<string, number> = {};
    for (const w of weights ?? []) daily[w.entry_date as string] = w.weight_lb as number;
    const weekly = computeWeeklyAverages(daily);
    const bw = latestBodyweight(daily, weekly);
    const history = (hist ?? []) as DietHistoryEntry[];

    // 1) Calories. Maintenance always recalculates; cut/bulk only when the
    //    phase changes (so hand-tuned calories survive an unrelated save).
    const phaseChanged = phase !== base.phase;
    const recalc = phase === "maintenance" || phaseChanged;
    let cal = base.calorie_intake;
    let note: string | null = null;
    if (recalc && bw !== null) {
      const est = maintenanceCalories(weekly, history, bw, base.calorie_intake);
      const lastMaint = [...history].reverse().find((r) => r.phase === "maintenance");
      const maint = est?.kcal ?? lastMaint?.calorie_intake ?? null;
      if (maint !== null) {
        cal = Math.round(maint + aimRateLbs(phase, bw) * KCAL_PER_LB);
        const m = Math.round(maint);
        note =
          est?.source === "trend"
            ? t(`Maintenance estimated from your recent trend: ${m} kcal.`, `Mantenimiento estimado de tu tendencia reciente: ${m} kcal.`)
            : est?.source === "previous"
              ? t(
                  `Less than 2 weeks since your last calorie change — reused your previous maintenance estimate: ${m} kcal.`,
                  `Menos de 2 semanas desde tu último cambio de calorías — se reutilizó tu mantenimiento anterior: ${m} kcal.`,
                )
              : t(
                  `Not enough weight data — reused your last maintenance log: ${m} kcal.`,
                  `Faltan datos de peso — se reutilizó tu último registro de mantenimiento: ${m} kcal.`,
                );
        if (phase !== "maintenance")
          note += ` ${t(`${phase} target: ${cal} kcal.`, `Objetivo de ${phase}: ${cal} kcal.`)}`;
      } else {
        note = t(
          "Not enough weight data to estimate maintenance — calories unchanged.",
          "Faltan datos de peso para estimar el mantenimiento — calorías sin cambios.",
        );
      }
    }

    // 2) Macros from those calories, with the fat choice applied last.
    const recFat = heightVal ? recommendedFat(heightVal) : base.fat_g;
    const fatTarget =
      fatMode === "min" && bw !== null
        ? minimumFat(bw)
        : fatMode === "custom" && Number.isFinite(f)
          ? f
          : fatMode === "custom"
            ? base.fat_g
            : recFat;
    const proteinPerLb = recalc ? PROTEIN_DEFAULT_PER_LB[phase] : base.protein_per_lb;
    const macros =
      bw !== null && cal > 0
        ? planMacros(phase, cal, bw, fatTarget, proteinPerLb)
        : {
            protein_per_lb: proteinPerLb,
            protein_g: base.protein_g,
            fat_g: fatTarget,
            carbs_g: Math.max(0, (cal - base.protein_g * 4 - fatTarget * 9) / 4),
          };
    if (macros.fat_g < fatTarget - 0.5) {
      const capped = t(
        `Fat was capped at ${Math.round(macros.fat_g)} g (target ${Math.round(fatTarget)} g) so carbs stay at least 35% of your calories.`,
        `La grasa quedó en ${Math.round(macros.fat_g)} g (objetivo ${Math.round(fatTarget)} g) para que los carbs sean al menos 35% de tus calorías.`,
      );
      note = note ? `${note} ${capped}` : capped;
    }
    setNote(note);
    const next = {
      phase,
      calorie_intake: cal,
      protein_per_lb: Math.round(macros.protein_per_lb * 100) / 100,
      protein_g: Math.round(macros.protein_g),
      fat_g: Math.round(macros.fat_g * 10) / 10,
      carbs_g: Math.round(macros.carbs_g),
    };
    await supabase.from("diet_settings").upsert({
      ...base,
      ...next,
      height_cm: Number.isFinite(h) && h > 0 ? h : null,
      user_id: userId,
    });
    setFatG(String(next.fat_g));
    const todayStr = toISODay(new Date());
    const { data: recent } = await supabase
      .from("diet_history")
      .select("changed_on,phase,calorie_intake,protein_g,carbs_g,fat_g")
      .eq("user_id", userId)
      .order("changed_on", { ascending: false })
      .limit(5);
    const matches = (r: {
      phase: string;
      calorie_intake: number;
      protein_g: number;
      carbs_g: number;
      fat_g: number;
    }) =>
      r.phase === next.phase &&
      Math.round(r.calorie_intake) === Math.round(next.calorie_intake) &&
      Math.round(r.protein_g) === Math.round(next.protein_g) &&
      Math.round(r.carbs_g) === Math.round(next.carbs_g) &&
      Math.round(r.fat_g) === Math.round(next.fat_g);
    const rows = recent ?? [];
    const unchanged =
      (rows.length > 0 && matches(rows[0])) ||
      rows.some((r) => r.changed_on === todayStr && matches(r));
    if (!unchanged) {
      await supabase.from("diet_history").insert({
        user_id: userId,
        changed_on: todayStr,
        phase: next.phase,
        calorie_intake: next.calorie_intake,
        protein_g: next.protein_g,
        carbs_g: next.carbs_g,
        fat_g: next.fat_g,
      });
    }
    setSaving(false);
    setSaved(true);
  }

  const heightNum = parseFloat(heightCm);
  const fatNum = parseFloat(fatG);
  function pplFor(ph: DietPhase) {
    return settings && ph === settings.phase && ph !== "maintenance"
      ? settings.protein_per_lb
      : PROTEIN_DEFAULT_PER_LB[ph];
  }
  const preview =
    settings && latestWeight !== null && Number.isFinite(fatNum) && settings.calorie_intake > 0
      ? (() => {
          const m = enforceMacroFloors(settings.calorie_intake, pplFor(phase), fatNum, latestWeight);
          return { protein: Math.round(m.protein_g), carbs: Math.round(m.carbs_g), fat: Math.round(m.fat_g) };
        })()
      : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("Settings", "Ajustes")}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 py-2">
          <div className="grid gap-1.5">
            <Label>{t("Language", "Idioma")}</Label>
            <div className="mt-1 flex gap-2">
              {(
                [
                  ["en", "English"],
                  ["es", "Español"],
                ] as [Lang, string][]
              ).map(([l, name]) => (
                <button
                  key={l}
                  onClick={() => setLang(l)}
                  className={cn(
                    "flex flex-1 items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm",
                    lang === l
                      ? "border-emerald-500/60 bg-emerald-500/10 text-foreground"
                      : "border-border text-muted-foreground hover:bg-accent",
                  )}
                >
                  <Languages className="size-4" />
                  {name}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label>{t("Diet phase", "Fase de dieta")}</Label>
            <div className="mt-1 flex gap-2">
              {(["cut", "maintenance", "bulk"] as DietPhase[]).map((p) => (
                <button
                  key={p}
                  onClick={() => setPhase(p)}
                  className={cn(
                    "flex flex-1 items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm capitalize",
                    phase === p
                      ? "border-emerald-500/60 bg-emerald-500/10 text-foreground"
                      : "border-border text-muted-foreground hover:bg-accent",
                  )}
                >
                  {p === "cut" ? (
                    <TrendingDown className="size-4" />
                  ) : p === "maintenance" ? (
                    <Equal className="size-4" />
                  ) : (
                    <TrendingUp className="size-4" />
                  )}
                  {p === "maintenance" ? t("Maintenance", "Mantenimiento") : p}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="set-height">{t("Height (cm)", "Altura (cm)")}</Label>
              <Input
                id="set-height"
                value={heightCm}
                onChange={(e) => onHeightChange(e.target.value)}
                inputMode="decimal"
                placeholder="175"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="set-fat">{t("Fat (g)", "Grasa (g)")}</Label>
              <Input
                id="set-fat"
                value={fatG}
                onChange={(e) => {
                  setFatMode("custom");
                  setFatG(e.target.value);
                }}
                inputMode="decimal"
              />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label>{t("Fat target", "Objetivo de grasa")}</Label>
            <div className="flex gap-2">
              {(
                [
                  ["min", t("Minimum", "Mínimo")],
                  ["recommended", t("Recommended", "Recomendado")],
                  ["auto", t("Automatic", "Automático")],
                ] as [FatMode, string][]
              ).map(([m, name]) => {
                const grams = fatFor(m, Number.isFinite(heightNum) && heightNum > 0 ? heightNum : null, latestWeight, settings?.calorie_intake ?? null, pplFor(phase));
                return (
                  <button
                    key={m}
                    disabled={grams === null}
                    onClick={() => {
                      if (grams === null) return;
                      const h = Number.isFinite(heightNum) && heightNum > 0 ? heightNum : null;
                      const next = resolveMode(m, h, latestWeight, settings?.calorie_intake ?? null, pplFor(phase));
                      setFatMode(next);
                      setFatG(String(fatFor(next, h, latestWeight, settings?.calorie_intake ?? null, pplFor(phase)) ?? grams));
                    }}
                    className={cn(
                      "flex flex-1 flex-col items-center rounded-md border px-2 py-1.5 text-sm disabled:opacity-40",
                      fatMode === m
                        ? "border-emerald-500/60 bg-emerald-500/10 text-foreground"
                        : "border-border text-muted-foreground hover:bg-accent",
                    )}
                  >
                    {name}
                    <span className="text-[11px]">{grams !== null ? `${grams} g` : "—"}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {t(
                "Minimum = 0.3 g per lb of bodyweight. Recommended = height (cm) ÷ 2.2. If your calories are too low for the recommended amount, Automatic picks the most fat that fits (never below minimum). Protein and carbs are calculated from it.",
                "Mínimo = 0.3 g por lb de peso. Recomendado = altura (cm) ÷ 2.2. Si tus calorías son muy bajas para lo recomendado, Automático elige la mayor grasa que cabe (nunca bajo el mínimo). La proteína y los carbs se calculan a partir de ahí.",
              )}
            </p>
            {preview && Number.isFinite(fatNum) && preview.fat < Math.round(fatNum) && (
              <p className="text-xs text-amber-400">
                {t(
                  `${Math.round(fatNum)} g of fat doesn't fit in ${Math.round(settings!.calorie_intake)} kcal — carbs must stay at least 35% of calories, so fat is capped at ${preview.fat} g. Raise your calories to keep more fat.`,
                  `${Math.round(fatNum)} g de grasa no caben en ${Math.round(settings!.calorie_intake)} kcal — los carbs deben ser al menos 35% de las calorías, así que la grasa queda en ${preview.fat} g. Sube las calorías para mantener más grasa.`,
                )}
              </p>
            )}
            {preview && (
              <p className="text-xs text-foreground">
                {t("Protein", "Proteína")} <b>{preview.protein} g</b> · {t("Carbs", "Carbs")}{" "}
                <b>{preview.carbs} g</b> · {t("Fat", "Grasa")} <b>{preview.fat} g</b>{" "}
                <span className="text-muted-foreground">
                  ({Math.round(settings!.calorie_intake)} kcal)
                </span>
              </p>
            )}
          </div>
        </div>
        {saved && note && <p className="text-xs text-emerald-400">{note}</p>}
        <div className="flex items-center justify-end gap-3">
          {saved && (
            <span className="text-xs text-emerald-400">
              {t("Saved", "Guardado")}
            </span>
          )}
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? t("Saving…", "Guardando…") : t("Save", "Guardar")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
