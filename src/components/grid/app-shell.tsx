import { Link, useRouterState } from "@tanstack/react-router";
import {
  Activity,
  Globe2,
  FlaskConical,
  BrainCircuit,
  Snowflake,
  ClipboardCheck,
  BellRing,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { formatDashboardClock } from "@/lib/time-format";

const NAV = [
  { to: "/", label: "Command Center", icon: Activity, code: "01" },
  { to: "/digital-twin", label: "Digital Twin · N-1", icon: ShieldCheck, code: "02" },
  { to: "/grid-overview", label: "Grid Overview", icon: Globe2, code: "03" },
  { to: "/pre-crisis-alerts", label: "Alerts & Actions", icon: BellRing, code: "04" },
  { to: "/simulation", label: "Crisis Lab · simulation", icon: FlaskConical, code: "05" },
  { to: "/texas-2021", label: "Texas replay", icon: Snowflake, code: "06" },
  { to: "/control-room", label: "AI analysis", icon: BrainCircuit, code: "07" },
  { to: "/evidence-room", label: "Evidence & provenance", icon: ClipboardCheck, code: "08" },
] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  return (
    <div className="min-h-screen flex flex-col">
      <header className="sticky top-0 z-40 border-b border-cyan-200/10 bg-[#070B14]/95 backdrop-blur-xl">
        <div className="mx-auto flex w-full max-w-[1720px] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 sm:px-6">
          <Link to="/" className="order-1 flex items-center gap-3 shrink-0">
            <div className="relative w-9 h-9">
              <div className="absolute inset-0 rounded-md bg-[oklch(0.72_0.18_245)]/20 border border-[oklch(0.72_0.18_245)]/60" />
              <div className="absolute inset-1 rounded-sm bg-cyan-200/15" />
              <div className="absolute inset-0 grid place-items-center font-display font-bold text-sm text-[oklch(0.85_0.21_145)]">
                G
              </div>
            </div>
            <div className="leading-tight">
              <div className="text-[10px] font-mono text-muted-foreground tracking-[0.25em]">
                GRID SENTINEL
              </div>
              <div className="font-display font-semibold text-sm">
                CRISIS COORDINATION PROTOTYPE
              </div>
            </div>
          </Link>

          <nav
            aria-label="Primary navigation"
            className="order-3 flex w-full min-w-0 items-center gap-0.5 overflow-x-auto overscroll-x-contain pb-0.5"
          >
            {NAV.map((n) => {
              const active = pathname === n.to;
              return (
                <Link
                  key={n.to}
                  to={n.to}
                  aria-current={active ? "page" : undefined}
                  className={`group relative flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${active ? "text-foreground bg-[oklch(0.72_0.18_245/0.12)]" : "text-muted-foreground hover:text-foreground hover:bg-[oklch(0.72_0.18_245/0.06)]"}`}
                >
                  <span className="font-mono text-[10px] text-muted-foreground">{n.code}</span>
                  <n.icon size={15} />
                  {n.label}
                  {active && (
                    <span className="absolute -bottom-px left-2 right-2 h-px bg-[oklch(0.72_0.18_245)] shadow-[0_0_10px_oklch(0.72_0.18_245)]" />
                  )}
                </Link>
              );
            })}
          </nav>

          <div className="order-2 ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            <StatusPill label="GRID DATA ·" value="MODEL-BASED" tone="primary" />
            <StatusPill label="WEATHER INPUTS" value="ON-DEMAND" tone="primary" />
            <div className="font-mono text-[11px] text-muted-foreground">
              <DashboardClock />
            </div>
          </div>
        </div>
      </header>

      <main className="min-w-0 flex-1">{children}</main>

      <footer className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-t border-cyan-200/10 px-4 py-3 text-[10px] font-mono text-muted-foreground sm:px-6">
        <span>GRID SENTINEL AI · CRISIS OPERATING-PICTURE PROTOTYPE</span>
        <span>WEATHER-INFORMED ESTIMATES · NO LIVE GRID TELEMETRY</span>
        <span>POWER-GRID EMERGENCY-RESPONSE PILOT</span>
      </footer>
    </div>
  );
}

function StatusPill({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "primary" | "accent" | "warning";
}) {
  const colors = {
    primary: "oklch(0.72 0.18 245)",
    accent: "oklch(0.85 0.21 145)",
    warning: "oklch(0.82 0.17 75)",
  } as const;
  const c = colors[tone];
  return (
    <div className="hidden md:flex items-center gap-2 px-2.5 py-1 rounded border border-[oklch(0.72_0.18_245/0.15)] bg-[oklch(0.16_0.028_260/0.6)]">
      <span className="w-1.5 h-1.5 rounded-full" style={{ background: c }} />
      <span className="hud-label">{label}</span>
      <span className="text-[11px] font-mono" style={{ color: c }}>
        {value}
      </span>
    </div>
  );
}

function DashboardClock() {
  const [t, setT] = useState("--:--:--");
  useEffect(() => {
    setT(formatDashboardClock(new Date()));
    const i = setInterval(() => setT(formatDashboardClock(new Date())), 1000);
    return () => clearInterval(i);
  }, []);
  return <span>{t} IST</span>;
}
