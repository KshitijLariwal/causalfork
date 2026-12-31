import { Activity, ChevronDown, ShieldAlert, ShieldCheck, Terminal } from 'lucide-react';
import { useState } from 'react';
import { AUDIT_DRILLS, useDebuggerStore } from '../store/useDebuggerStore.ts';

function datasetLabel(ds: string): string {
  if (ds === 'whowhen_ag') return 'Who&When AG';
  if (ds === 'whowhen_hc') return 'Who&When HC';
  return 'TRAIL Curated';
}

export function TopBar() {
  const {
    catalog,
    activeTrace,
    analyzedSteps,
    provenanceBadge,
    activeDrillId,
    telemetryOpen,
    selectTrace,
    applyAuditDrill,
    setTelemetryOpen,
  } = useDebuggerStore();
  const [drillMenuOpen, setDrillMenuOpen] = useState(false);

  const forbidCount = analyzedSteps.filter((s) => s.cedarDecision.decision === 'forbid').length;
  const hitlCount = analyzedSteps.filter((s) => s.cedarDecision.hitlRequired).length;

  return (
    <header
      data-testid="top-bar"
      className="h-12 shrink-0 min-w-0 w-full bg-[#111827] border-b border-[#1E293B] px-3 flex items-center justify-between gap-2 z-30"
    >
      {/* Brand + Trace Selector */}
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="w-6 h-6 rounded bg-[#06B6D4]/15 border border-[#06B6D4]/50 flex items-center justify-center">
            <Activity className="w-3.5 h-3.5 text-[#06B6D4]" />
          </div>
          <span className="font-semibold tracking-tight text-sm text-[#F8FAFC]">
            Causal<span className="text-[#06B6D4]">Fork</span>
          </span>
        </div>

        <div className="h-4 w-px bg-[#1E293B] shrink-0 hidden sm:block" />

        <div className="min-w-0 flex-1 max-w-[340px]">
          <label htmlFor="trace-select" className="sr-only">
            Select trace
          </label>
          <select
            id="trace-select"
            data-testid="trace-selector"
            value={activeTrace?.id ?? ''}
            onChange={(e) => void selectTrace(e.target.value)}
            className="w-full min-w-0 bg-[#0B1120] border border-[#1E293B] rounded px-2 py-1 text-[16px] sm:text-xs font-mono text-[#F8FAFC] focus:outline-none focus:border-[#06B6D4] truncate min-h-[44px] sm:min-h-[30px]"
          >
            {catalog.map((entry) => (
              <option key={entry.id} value={entry.id}>
                [{datasetLabel(entry.dataset)}] {entry.id} ({entry.step_count} steps)
              </option>
            ))}
          </select>
        </div>

        {activeTrace && (
          <span
            data-testid="dataset-provenance-pill"
            className={`hidden xl:inline-flex items-center shrink-0 px-2 py-0.5 rounded text-[11px] font-mono border ${
              activeTrace.dataset === 'trail_curated'
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                : 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300'
            }`}
          >
            {datasetLabel(activeTrace.dataset)}
          </span>
        )}
      </div>

      {/* Right Status Pills + Enterprise Audit Drill + Telemetry Toggle */}
      <div className="flex items-center gap-2 shrink-0">
        <span
          data-testid="provenance-badge"
          className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono border border-[#06B6D4]/40 bg-[#06B6D4]/10 text-[#06B6D4]"
        >
          {provenanceBadge}
        </span>

        <span
          className="hidden lg:inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono border border-[#1E293B] bg-[#0B1120] text-[#94A3B8]"
          title="Live API routes connect in Sprint 3B"
        >
          API Mode (Sprint 3B)
        </span>

        <span
          data-testid="cedar-status-pill"
          className={`hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono border ${
            forbidCount > 0
              ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
              : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
          }`}
        >
          {forbidCount > 0 ? (
            <ShieldAlert className="w-3 h-3" />
          ) : (
            <ShieldCheck className="w-3 h-3" />
          )}
          {forbidCount > 0
            ? `${forbidCount} Blocked${hitlCount > 0 ? ` · ${hitlCount} HITL` : ''}`
            : 'Cedar OK'}
        </span>

        {/* Enterprise Audit Drill Dropdown */}
        <div className="relative hidden md:block">
          <button
            type="button"
            data-testid="audit-drill-button"
            onClick={() => setDrillMenuOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs border transition-colors ${
              activeDrillId
                ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                : 'border-[#1E293B] bg-[#0B1120] text-[#F8FAFC] hover:border-[#06B6D4]'
            }`}
          >
            <span>Enterprise Audit Drill</span>
            <ChevronDown className="w-3.5 h-3.5 text-[#94A3B8]" />
          </button>

          {drillMenuOpen && (
            <div
              data-testid="audit-drill-menu"
              className="absolute right-0 mt-1.5 w-80 bg-[#111827] border border-[#1E293B] rounded-md p-1.5 z-50"
            >
              <div className="px-2 py-1 text-[10px] font-mono uppercase tracking-wider text-[#94A3B8]">
                Local Preview Drills (Live Worker Hooks in 3B)
              </div>
              {AUDIT_DRILLS.map((drill) => (
                <button
                  key={drill.id}
                  type="button"
                  onClick={() => {
                    applyAuditDrill(drill.id);
                    setDrillMenuOpen(false);
                  }}
                  className={`w-full text-left px-2 py-1.5 rounded text-xs hover:bg-[#1E293B] transition-colors ${
                    activeDrillId === drill.id ? 'bg-[#06B6D4]/15 border border-[#06B6D4]/40' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#F8FAFC] font-medium">{drill.label}</span>
                    <span className="font-mono text-[10px] text-amber-300">{drill.owaspTag}</span>
                  </div>
                  <p className="text-[11px] text-[#94A3B8] mt-0.5 leading-snug">{drill.summary}</p>
                </button>
              ))}
              {activeDrillId && (
                <button
                  type="button"
                  onClick={() => {
                    applyAuditDrill(null);
                    setDrillMenuOpen(false);
                  }}
                  className="w-full mt-1 px-2 py-1 rounded text-xs text-[#06B6D4] border border-[#1E293B] hover:bg-[#1E293B]"
                >
                  Reset Drill Override
                </button>
              )}
            </div>
          )}
        </div>

        {/* Bottom Telemetry Drawer Toggle */}
        <button
          type="button"
          data-testid="telemetry-toggle"
          onClick={() => setTelemetryOpen(!telemetryOpen)}
          title="Toggle Telemetry Drawer"
          className={`inline-flex items-center justify-center rounded border px-2 py-1 text-xs min-h-[36px] min-w-[36px] sm:min-h-[30px] sm:min-w-[30px] ${
            telemetryOpen
              ? 'border-[#06B6D4] bg-[#06B6D4]/15 text-[#06B6D4]'
              : 'border-[#1E293B] bg-[#0B1120] text-[#94A3B8] hover:text-[#F8FAFC]'
          }`}
        >
          <Terminal className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
}
