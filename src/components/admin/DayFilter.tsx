import { cn } from "@/lib/utils";
import { Segmented, inputCls } from "@/components/admin/ui";
import { ghanaToday, singleDay, type DayMode } from "@/lib/dayFilter";

/* The dates behind an admin filter: one particular day, or a run of days.
   Both ways hand back the same { from, to } pair, so the query behind a screen never
   learns which one was picked — a single day is just a range whose ends are equal.
   Pass `onMode` to show the "One day / Date range" switch; screens whose own presets
   already carry that choice (Orders, Performance) leave it out. */
export default function DayFilter({ mode, from, to, onChange, onMode, max, className, inputClassName }: {
  mode: DayMode;
  from: string;
  to: string;
  onChange: (next: { from: string; to: string }) => void;
  onMode?: (mode: DayMode) => void;
  max?: string;
  className?: string;
  /** Screens that style their own inputs (the SMS filter) pass their class here. */
  inputClassName?: string;
}) {
  const latest = max || ghanaToday();
  const box = cn(inputClassName ?? inputCls, "w-auto");
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {onMode && (
        <div className="w-full sm:w-44">
          <Segmented<DayMode> value={mode} onChange={onMode} options={[{ value: "day", label: "One day" }, { value: "range", label: "Date range" }]} />
        </div>
      )}
      {mode === "day"
        ? <input type="date" aria-label="Day · Ghana time" value={from} max={latest} onChange={(e) => e.target.value && onChange(singleDay(e.target.value))} className={box} />
        : <div className="flex items-center gap-1.5">
            <input type="date" aria-label="From date" value={from} max={to || latest} onChange={(e) => e.target.value && onChange({ from: e.target.value, to })} className={box} />
            <span className="text-[11px] text-faint-foreground">to</span>
            <input type="date" aria-label="To date" value={to} min={from || undefined} max={latest} onChange={(e) => e.target.value && onChange({ from, to: e.target.value })} className={box} />
          </div>}
    </div>
  );
}
