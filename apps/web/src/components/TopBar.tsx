import { Activity, ChevronDown, Cpu, KeyRound, ShieldAlert, ShieldCheck, Terminal } from 'lucide-react';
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
    apiMode,
    wsStatusLabel,
    auditLog,
    pendingHitl,
    activeDrillId,
    telemetryOpen,
    webgpuScanning,
    webgpuBadge,
    selectTrace,
    applyAuditDrill,
    setTelemetryOpen,
    setByokModalOpen,
    runWebGpuSemanticScan,
  } = useDebuggerStore();
  const [drillMenuOpen, setDrillMenuOpen] = useState(false);

  const serverForbids = auditLog.filter((r) => r.decision === 'forbid').length;
  const localForbids = analyzedSteps.filter((s) => s.cedarDecision.decision === 'forbid').length;
  const forbidCount = Math.max(serverForbids, localForbids);
  const hitlCount = pendingHitl.length;

  return (
    <header
      data-testid="top-bar"
      className="h-12 shrink-0 min-w-0 w-full bg-[#111827] border-b border-[#1E293B] px-2.5 flex items-center justify-between gap-2 z-30"
    >
      {/* Brand + Trace Selector */}
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="w-6 h-6 rounded bg-[#06B6D4]/15 border border-[#06B6D4]/50 flex items-center justify-center">
            <Activity className="w-3.5 h-3.5 text-[#06B6D4]" />
          </div>
          <span className="font-semibold tracking-tight text-sm text-[#F8FAFC]">
            Causal<span className="text-[#06B6D4]">Fork</span>
          </span>
        </div>

        <div className="h-4 w-px bg-[#1E293B] shrink-0 hidden sm:block" />

        <div className="min-w-0 flex-1 max-w-[260px]">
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
      </div>

      {/* Right Status Pills + Actions */}
      <div className="flex items-center gap-1.5 shrink-0">
        <span
          data-testid="provenance-badge"
          className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono border border-[#06B6D4]/40 bg-[#06B6D4]/10 text-[#06B6D4] whitespace-nowrap"
        >
          {provenanceBadge}
        </span>

        {apiMode === 'live' && (
          <span
            data-testid="ws-status-pill"
            className="hidden xl:inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 whitespace-nowrap"
          >
            {wsStatusLabel}
          </span>
        )}

        <button
          type="button"
          data-testid="webgpu-scan-btn"
          disabled={webgpuScanning}
          onClick={() => void runWebGpuSemanticScan()}
          className="hidden lg:inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-mono border border-[#1E293B] bg-[#0B1120] text-[#F8FAFC] hover:border-[#06B6D4] disabled:opacity-50 whitespace-nowrap"
          title="Lazy WebGPU/WASM cosine similarity scan"
        >
          <Cpu className="w-3 h-3 text-[#06B6D4]" />
          {webgpuScanning ? 'Scanning...' : webgpuBadge ?? 'WebGPU Scan'}
        </button>

        <span
          data-testid="cedar-status-pill"
          className={`hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono border whitespace-nowrap ${
            forbidCount > 0 || hitlCount > 0
              ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
              : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
          }`}
        >
          {forbidCount > 0 || hitlCount > 0 ? (
            <ShieldAlert className="w-3 h-3" />
          ) : (
            <ShieldCheck className="w-3 h-3" />
          )}
          {forbidCount > 0 || hitlCount > 0
            ? `${forbidCount}D${hitlCount > 0 ? ` · ${hitlCount}H` : ''}`
            : 'Cedar OK'}
        </span>

        {/* Memory-only BYOK / Quota Modal Trigger */}
        <button
          type="button"
          data-testid="byok-open-btn"
          onClick={() => setByokModalOpen(true)}
          className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-mono border border-[#1E293B] bg-[#0B1120] text-[#94A3B8] hover:text-[#F8FAFC] hover:border-[#06B6D4] whitespace-nowrap"
          title="Session Keys & Quota"
        >
          <KeyRound className="w-3 h-3" />
          Keys / Quota
        </button>

        {/* Enterprise Audit Drill Dropdown */}
        <div className="relative hidden md:block">
          <button
            type="button"
            data-testid="audit-drill-button"
            onClick={() => setDrillMenuOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] border whitespace-nowrap transition-colors ${
              activeDrillId
                ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                : 'border-[#1E293B] bg-[#0B1120] text-[#F8FAFC] hover:border-[#06B6D4]'
            }`}
          >
            <span>Enterprise Audit Drill</span>
            <ChevronDown className="w-3 h-3 text-[#94A3B8]" />
          </button>

          {drillMenuOpen && (
            <div
              data-testid="audit-drill-menu"
              className="absolute right-0 mt-1.5 w-80 bg-[#111827] border border-[#1E293B] rounded-md p-1.5 z-50"
            >
              <div className="px-2 py-1 text-[10px] font-mono uppercase tracking-wider text-[#94A3B8]">
                {apiMode === 'live'
                  ? 'Live Durable Security Drills (DO + D1 + Workflow)'
                  : 'Offline Preview Drills (Connect Worker for Live)'}
              </div>
              {AUDIT_DRILLS.map((drill) => (
                <button
                  key={drill.id}
                  type="button"
                  data-testid={`drill-item-${drill.id}`}
                  onClick={() => {
                    void applyAuditDrill(drill.id);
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
                    void applyAuditDrill(null);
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
