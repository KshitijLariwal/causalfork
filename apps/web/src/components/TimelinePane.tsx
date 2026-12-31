import { Search } from 'lucide-react';
import { useDebuggerStore } from '../store/useDebuggerStore.ts';

function verdictBadgeClass(verdict: string): string {
  if (verdict === 'supported') return 'border-rose-500/40 bg-rose-500/10 text-rose-300';
  if (verdict === 'contradicted') return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300';
  return 'border-amber-500/40 bg-amber-500/10 text-amber-300';
}

export function TimelinePane() {
  const {
    analyzedSteps,
    selectedStepIdx,
    searchQuery,
    setSelectedStepIdx,
    setSearchQuery,
  } = useDebuggerStore();

  const q = searchQuery.trim().toLowerCase();
  const filtered = [...analyzedSteps]
    .filter((s) => {
      if (!q) return true;
      return (
        s.agentId.toLowerCase().includes(q) ||
        s.content.toLowerCase().includes(q) ||
        (s.toolName ?? '').toLowerCase().includes(q) ||
        `step ${s.stepIdx}`.includes(q)
      );
    })
    .sort((a, b) => b.triage.severity - a.triage.severity || a.stepIdx - b.stepIdx);

  return (
    <aside
      data-testid="timeline-pane"
      className="h-full w-full min-w-0 min-h-0 flex flex-col bg-[#111827] border-r border-[#1E293B] overflow-hidden"
    >
      <div className="shrink-0 p-2.5 border-b border-[#1E293B]">
        <div className="flex items-center justify-between mb-1.5">
          <h2 className="text-[11px] font-mono uppercase tracking-wider text-[#94A3B8]">
            TRIAGE Leaderboard
          </h2>
          <span className="text-[11px] font-mono text-[#94A3B8]">
            {filtered.length}/{analyzedSteps.length}
          </span>
        </div>
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            data-testid="timeline-search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter step, agent, tool..."
            className="w-full min-w-0 bg-[#0B1120] border border-[#1E293B] rounded pl-7 pr-2 py-1.5 text-[16px] sm:text-xs text-[#F8FAFC] placeholder:text-[#94A3B8]/60 focus:outline-none focus:border-[#06B6D4] min-h-[44px] sm:min-h-[30px]"
          />
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto cf-scroll divide-y divide-[#1E293B]">
        {filtered.map((step) => {
          const isSelected = step.stepIdx === selectedStepIdx;
          const pct = Math.round(step.triage.severity * 100);
          const barColor =
            pct >= 60 ? 'bg-rose-500' : pct >= 30 ? 'bg-amber-400' : 'bg-[#06B6D4]';

          return (
            <button
              key={step.stepIdx}
              type="button"
              data-testid={`timeline-step-${step.stepIdx}`}
              onClick={() => setSelectedStepIdx(step.stepIdx)}
              className={`w-full min-w-0 text-left px-2.5 py-2 transition-colors min-h-[44px] ${
                isSelected
                  ? 'bg-[#06B6D4]/12 border-l-2 border-l-[#06B6D4]'
                  : 'hover:bg-[#1E293B]/50 border-l-2 border-l-transparent'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5 min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-mono text-[11px] text-[#06B6D4] shrink-0">
                    #{step.stepIdx}
                  </span>
                  <span className="text-xs font-medium text-[#F8FAFC] truncate">
                    {step.agentId}
                  </span>
                </div>
                <span className="font-mono text-[11px] text-[#F8FAFC] shrink-0">
                  {step.triage.severity.toFixed(2)}
                </span>
              </div>

              {/* Severity Bar */}
              <div className="mt-1.5 h-1 w-full bg-[#0B1120] rounded overflow-hidden">
                <div className={`h-full ${barColor}`} style={{ width: `${Math.max(4, pct)}%` }} />
              </div>

              <div className="mt-1.5 flex items-center justify-between gap-1 text-[10px] font-mono text-[#94A3B8]">
                <span className="truncate">
                  p={step.triage.suspicionProb.toFixed(2)} · c={step.triage.causalImpact.toFixed(2)}
                </span>
                <span
                  className={`px-1.5 py-0.2 rounded border shrink-0 ${verdictBadgeClass(
                    step.triage.epistemic_verdict,
                  )}`}
                >
                  {step.triage.epistemic_verdict}
                </span>
              </div>

              <div className="mt-1 flex items-center gap-1 flex-wrap">
                {step.isGroundTruth && (
                  <span className="text-[9px] font-mono uppercase px-1 rounded border border-rose-500/50 bg-rose-500/15 text-rose-300">
                    GT Mistake
                  </span>
                )}
                {step.cedarDecision.decision === 'forbid' && (
                  <span className="text-[9px] font-mono uppercase px-1 rounded border border-rose-500/50 bg-rose-500/15 text-rose-300">
                    Forbid
                  </span>
                )}
                <span className="text-[9px] font-mono text-[#94A3B8] truncate">
                  {step.triple.action}:{step.triple.state}
                </span>
              </div>
            </button>
          );
        })}
        {filtered.length === 0 && (
          <div className="p-4 text-xs text-[#94A3B8] text-center font-mono">
            No matching steps.
          </div>
        )}
      </div>
    </aside>
  );
}
