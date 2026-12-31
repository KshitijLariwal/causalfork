import { X } from 'lucide-react';
import { useDebuggerStore } from '../store/useDebuggerStore.ts';

export function TelemetryDrawer() {
  const {
    activeTrace,
    analyzedSteps,
    aeScmEdges,
    provenanceBadge,
    apiMode,
    sessionId,
    wsStatusLabel,
    auditLog,
    redactedEntitiesCount,
    webgpuSummary,
    lastDrillNote,
    setTelemetryOpen,
  } = useDebuggerStore();

  const forbidCount = analyzedSteps.filter((s) => s.cedarDecision.decision === 'forbid').length;

  return (
    <div
      data-testid="telemetry-drawer"
      className="absolute inset-x-0 bottom-0 h-44 bg-[#111827] border-t border-[#1E293B] z-20 flex flex-col overflow-hidden"
    >
      <div className="shrink-0 flex items-center justify-between px-3 py-1.5 border-b border-[#1E293B] bg-[#0B1120]">
        <span className="font-mono text-[11px] text-[#94A3B8] uppercase tracking-wider">
          Telemetry &amp; Trace Provenance
        </span>
        <button
          type="button"
          data-testid="telemetry-close-btn"
          onClick={() => setTelemetryOpen(false)}
          className="inline-flex items-center justify-center w-6 h-6 rounded hover:bg-[#1E293B] text-[#94A3B8] hover:text-[#F8FAFC]"
          aria-label="Close telemetry drawer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto cf-scroll p-3 font-mono text-[11px] space-y-1 text-[#94A3B8]">
        <div>
          runtime_provenance: <span className="text-[#06B6D4]">{provenanceBadge}</span> · api_mode:{' '}
          <span className="text-[#F8FAFC]">{apiMode}</span> · ws:{' '}
          <span className="text-emerald-300">{wsStatusLabel}</span>
        </div>
        <div>
          session_id: <span className="text-[#F8FAFC]">{sessionId ?? 'local-only'}</span> ·
          d1_audit_rows: <span className="text-[#F8FAFC]">{auditLog.length}</span> ·
          pii_redacted_before_egress: <span className="text-[#06B6D4]">{redactedEntitiesCount}</span>
        </div>
        <div>
          source_provenance:{' '}
          <span className="text-[#F8FAFC]">{activeTrace?.source_provenance ?? '—'}</span>
        </div>
        <div>
          steps={analyzedSteps.length} · ae_scm_edges={aeScmEdges.length} · local_forbids=
          {forbidCount}
        </div>
        {webgpuSummary && (
          <div>
            semantic_scan: <span className="text-amber-300">{webgpuSummary}</span>
          </div>
        )}
        {lastDrillNote && (
          <div>
            last_event: <span className="text-[#06B6D4]">{lastDrillNote}</span>
          </div>
        )}
      </div>
    </div>
  );
}
