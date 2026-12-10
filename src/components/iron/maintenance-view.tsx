"use client";

import { useEffect, useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { parseDay, toISODay } from "@/lib/diet-engine";
import { readJsonCache, writeJsonCache } from "@/lib/local-cache";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/lang";

const CARD = "#262a33";
const MUTED_CARD = "#1d2027";
const GREEN = "#3fb97f";
const AMBER = "#e0a84a";
const ACCENT = "#7fbab0";
const WEEKS_SHOWN = 12;

type Goal = { target: number; tol: number };

export function MaintenanceView({
  userId,
  daily,
  weekly,
}: {
  userId: string;
  daily: Record<string, number>;
  weekly: Record<string, number>;
}) {
  const { t, locale } = useT();
  const key = `iron:maintenance:${userId}`;
  const [goal, setGoal] = useState<Goal | null>(null);
  const [editing, setEditing] = useState(false);
  const [targetDraft, setTargetDraft] = useState("");
  const [tolDraft, setTolDraft] = useState("2");

  useEffect(() => {
    const g = readJsonCache<Goal>(key);
    if (g) queueMicrotask(() => setGoal(g));
  }, [key]);

  const latest = useMemo(() => {
    const days = Object.keys(daily).sort();
    return days.length ? { iso: days[days.length - 1], v: daily[days[days.length - 1]] } : null;
  }, [daily]);
  const weeks = useMemo(() => Object.entries(weekly).sort().slice(-WEEKS_SHOWN), [weekly]);
  const trend = weeks.length ? weeks[weeks.length - 1][1] : latest?.v;

  const points = useMemo(
    () =>
      weeks.map(([monday, v]) => {
        const sun = parseDay(monday);
        sun.setDate(sun.getDate() + 6);
        return { iso: toISODay(sun), v };
      }),
    [weeks],
  );

  function startEdit() {
    setTargetDraft(String(goal?.target ?? (trend !== undefined ? trend.toFixed(1) : "")));
    setTolDraft(String(goal?.tol ?? 2));
    setEditing(true);
  }

  function save() {
    const target = parseFloat(targetDraft);
    const tol = parseFloat(tolDraft);
    if (!(target > 0) || !(tol > 0)) return;
    const next = { target, tol };
    setGoal(next);
    writeJsonCache(key, next);
    setEditing(false);
  }

  const showForm = editing || !goal;
  const diff = goal && trend !== undefined ? trend - goal.target : null;
  const inRange = diff !== null && goal ? Math.abs(diff) <= goal.tol : false;
  const weeksInRange = goal ? points.filter((p) => Math.abs(p.v - goal.target) <= goal.tol).length : 0;
  const statusColor = inRange ? GREEN : AMBER;
  const status =
    diff === null
      ? t("No weight data yet", "Aún no hay datos de peso")
      : inRange
        ? t("On target — keep it up", "En objetivo — sigue así")
        : diff > 0
          ? t("Above range — ease back", "Por encima del rango — modera")
          : t("Below range — eat a bit more", "Por debajo del rango — come un poco más");

  const label = (iso: string) =>
    parseDay(iso).toLocaleDateString(locale, { month: "short", day: "2-digit" });
  const input =
    "h-8 w-24 rounded-md bg-[#262a33] px-2 text-sm text-[#e7e9ee] outline-none placeholder:text-[#6b7280]";

  const lo = goal ? goal.target - goal.tol : 0;
  const hi = goal ? goal.target + goal.tol : 0;
  const vals = points.map((p) => p.v);
  const yMin = goal ? Math.min(lo, ...vals) - 1 : 0;
  const yMax = goal ? Math.max(hi, ...vals) + 1 : 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl p-3" style={{ backgroundColor: CARD }}>
        {showForm ? (
          <>
            <label className="text-xs text-[#9aa0ab]">{t("Goal weight (lb)", "Peso objetivo (lb)")}</label>
            <input
              value={targetDraft}
              onChange={(e) => setTargetDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && save()}
              onFocus={() => !editing && !goal && startEdit()}
              inputMode="decimal"
              placeholder={trend !== undefined ? trend.toFixed(1) : "lb"}
              className={input}
            />
            <label className="text-xs text-[#9aa0ab]">±</label>
            <input
              value={tolDraft}
              onChange={(e) => setTolDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && save()}
              inputMode="decimal"
              className={cn(input, "w-16")}
            />
            <button
              onClick={save}
              className="h-8 rounded-md px-3 text-sm text-white"
              style={{ backgroundColor: ACCENT }}
            >
              {t("Save goal", "Guardar objetivo")}
            </button>
            {goal && (
              <button onClick={() => setEditing(false)} className="h-8 rounded-md bg-[#3a3d44] px-3 text-sm text-[#e7e9ee]">
                {t("Cancel", "Cancelar")}
              </button>
            )}
          </>
        ) : (
          <>
            <span className="text-sm text-[#e7e9ee]">
              {t("Maintain", "Mantener")} <b>{goal!.target.toFixed(1)} lb</b> ± {goal!.tol} lb
            </span>
            <button onClick={startEdit} className="ml-auto h-8 rounded-md bg-[#3a3d44] px-3 text-sm text-[#e7e9ee]">
              {t("Edit goal", "Editar objetivo")}
            </button>
          </>
        )}
      </div>

      {goal && (
        <>
          <div
            className="rounded-xl px-4 py-3.5 text-center text-base font-bold"
            style={{ backgroundColor: MUTED_CARD, color: statusColor }}
          >
            {status}
            {diff !== null && (
              <span className="ml-2 text-sm font-normal text-[#c7cbd3]">
                ({diff > 0 ? "+" : ""}
                {diff.toFixed(1)} lb {t("vs goal", "vs objetivo")})
              </span>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2">
            {[
              [t("Latest", "Último"), latest ? `${latest.v.toFixed(1)} lb` : "–"],
              [t("Weekly avg", "Prom. semanal"), trend !== undefined ? `${trend.toFixed(1)} lb` : "–"],
              [
                t("Weeks in range", "Semanas en rango"),
                points.length ? `${weeksInRange}/${points.length}` : "–",
              ],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl p-3 text-center" style={{ backgroundColor: CARD }}>
                <div className="text-xs text-[#9aa0ab]">{k}</div>
                <div className="mt-1 text-lg font-bold text-[#e7e9ee]">{v}</div>
              </div>
            ))}
          </div>

          <div className="h-[300px] rounded-md p-3 md:h-[380px]" style={{ backgroundColor: MUTED_CARD }}>
            {points.length < 2 ? (
              <div className="flex h-full items-center justify-center text-sm text-[#c7cbd3]">
                {t("Not enough data yet", "Aún no hay suficientes datos")}
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={points} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                  <CartesianGrid stroke="#3a3f4b" strokeOpacity={0.6} />
                  <XAxis dataKey="iso" tickFormatter={label} tick={{ fill: "#c7cbd3", fontSize: 11 }} stroke="#3a3f4b" />
                  <YAxis
                    domain={[yMin, yMax]}
                    allowDataOverflow
                    tick={{ fill: "#c7cbd3", fontSize: 11 }}
                    stroke="#3a3f4b"
                    tickFormatter={(v) => Number(v).toFixed(1)}
                  />
                  <ReferenceArea y1={lo} y2={hi} fill={GREEN} fillOpacity={0.15} />
                  <ReferenceLine y={goal.target} stroke={GREEN} strokeDasharray="4 4" />
                  <Tooltip
                    labelFormatter={(l) => label(String(l))}
                    formatter={(v) => [`${Number(v).toFixed(1)} lb`, t("Weekly average", "Promedio semanal")]}
                    contentStyle={{ background: CARD, border: `1px solid ${GREEN}`, borderRadius: 8, fontSize: 12 }}
                  />
                  <Line
                    type="linear"
                    dataKey="v"
                    stroke={GREEN}
                    strokeWidth={2.5}
                    dot={{ r: 3.5, fill: GREEN, stroke: GREEN }}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </>
      )}
    </div>
  );
}
