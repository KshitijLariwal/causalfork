import { CheckCircle2, Copy, Download, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import { useState } from 'react';
import { downloadRegressionFixture } from '../lib/fixtureExport.ts';
import { computeRoiMetrics } from '../lib/roi.ts';
import { useDebuggerStore } from '../store/useDebuggerStore.ts';
import type { InspectorTab } from '../types.ts';

function DiffTab() {
  const {
    activeTrace,
    analyzedSteps,
    selectedStepIdx,
    apiMode,
    liveAnalyzing,
    auditLog,
    branchOutcomes,
    lastDrillNote,
    runLiveAnalysis,
  } = useDebuggerStore();
  const step = analyzedSteps.find((s) => s.stepIdx === selectedStepIdx);
  if (!step || !activeTrace) {
    return <div className="p-3 text-xs text-[#94A3B8] font-mono">Select a step to inspect.</div>;
  }

  const latestOutcome = branchOutcomes[branchOutcomes.length - 1];

  const driftClass =
    step.schemaDriftStatus === 'drift_breaking'
      ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
      : step.schemaDriftStatus === 'drift_extra_keys'
        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
        : step.schemaDriftStatus === 'ok'
          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
          : 'border-[#1E293B] bg-[#0B1120] text-[#94A3B8]';

  const verdictClass =
    step.triage.epistemic_verdict === 'supported'
      ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
      : step.triage.epistemic_verdict === 'contradicted'
        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
        : 'border-amber-500/40 bg-amber-500/10 text-amber-300';

  return (
    <div className="p-3 space-y-3 text-xs min-w-0">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <div className="font-mono text-[#06B6D4] text-[11px]">
            Step {step.stepIdx} · {step.agentId}
          </div>
          <div className="text-[11px] text-[#94A3B8] font-mono mt-0.5">
            &lt;{step.triple.agent}, {step.triple.action}, {step.triple.state}&gt;
          </div>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${driftClass}`}>
            schema: {step.schemaDriftStatus}
          </span>
          <span className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${verdictClass}`}>
            verdict: {step.triage.epistemic_verdict}
          </span>
        </div>
      </div>

      {/* Metrics row */}
      <div className="grid grid-cols-3 gap-1.5 font-mono">
        <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2">
          <div className="text-[10px] text-[#94A3B8]">Severity</div>
          <div className="text-sm text-[#F8FAFC]">{step.triage.severity.toFixed(3)}</div>
        </div>
        <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2">
          <div className="text-[10px] text-[#94A3B8]">Suspicion</div>
          <div className="text-sm text-[#F8FAFC]">{step.triage.suspicionProb.toFixed(3)}</div>
        </div>
        <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2">
          <div className="text-[10px] text-[#94A3B8]">C_impact</div>
          <div className="text-sm text-[#F8FAFC]">{step.triage.causalImpact.toFixed(3)}</div>
        </div>
      </div>

      {step.isGroundTruth && activeTrace.mistake_reason && (
        <div className="rounded border border-rose-500/40 bg-rose-500/10 p-2">
          <div className="text-[10px] font-mono uppercase text-rose-300">
            Ground-Truth Fault Reason
          </div>
          <p className="text-[11px] text-[#F8FAFC] mt-0.5 leading-relaxed">
            {activeTrace.mistake_reason}
          </p>
        </div>
      )}

      {/* Live Analyze + Export Fixture action bar */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <button
          type="button"
          data-testid="run-live-analysis-btn"
          disabled={apiMode !== 'live' || liveAnalyzing}
          title={apiMode !== 'live' ? 'Connect Worker API' : 'Run live waterfall analysis'}
          onClick={() => void runLiveAnalysis()}
          className="px-2 py-1 rounded text-[11px] font-mono border border-[#06B6D4]/50 bg-[#06B6D4]/10 text-[#06B6D4] hover:bg-[#06B6D4]/20 disabled:opacity-40 disabled:cursor-not-allowed min-h-[36px] sm:min-h-[28px]"
        >
          {liveAnalyzing ? 'Analyzing...' : 'Run Live Analysis'}
        </button>
        <button
          type="button"
          data-testid="export-fixture-btn"
          onClick={() => downloadRegressionFixture(activeTrace, step)}
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-mono border border-[#1E293B] bg-[#0B1120] text-[#F8FAFC] hover:border-[#06B6D4] min-h-[36px] sm:min-h-[28px]"
        >
          <Download className="w-3 h-3" />
          Export Fixture
        </button>
        {auditLog.length > 0 && (
          <span
            data-testid="d1-audit-count"
            className="text-[10px] font-mono text-amber-300 border border-amber-500/40 bg-amber-500/10 rounded px-1.5 py-0.5"
          >
            D1 audit: {auditLog.length}
          </span>
        )}
      </div>

      {lastDrillNote && (
        <div className="rounded border border-[#06B6D4]/40 bg-[#06B6D4]/10 px-2 py-1.5 font-mono text-[10px] text-[#06B6D4] break-words">
          {lastDrillNote}
        </div>
      )}

      {/* Side-by-side Baseline vs Fork Preview Diff */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-2">
        <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2 min-w-0">
          <div className="text-[10px] font-mono uppercase text-[#94A3B8] mb-1">
            Baseline State
          </div>
          <pre className="text-[11px] font-mono text-[#F8FAFC] whitespace-pre-wrap break-words max-h-36 overflow-y-auto cf-scroll">
            {step.content}
          </pre>
        </div>
        <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2 min-w-0">
          <div className="text-[10px] font-mono uppercase text-[#06B6D4] mb-1">
            {latestOutcome ? `Completed Fork (${latestOutcome.branchId})` : 'Fork Preview'}
          </div>
          <pre className="text-[11px] font-mono text-[#94A3B8] whitespace-pre-wrap break-words max-h-36 overflow-y-auto cf-scroll">
            {JSON.stringify(
              latestOutcome
                ? {
                    branchId: latestOutcome.branchId,
                    recovery_uplift: latestOutcome.recoveryUplift,
                    before_score: latestOutcome.beforeScore,
                    after_score: latestOutcome.afterScore,
                    provenance: latestOutcome.provenance,
                  }
                : {
                    proposed_args_sha256: step.proposedArgsSha256.slice(0, 16) + '...',
                    cedar_decision: step.cedarDecision.decision,
                    live_replay_status: apiMode === 'live' ? 'ready' : 'connect_worker_api',
                  },
              null,
              2,
            )}
          </pre>
        </div>
      </div>

      {/* Raw Payload JSON */}
      <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2 min-w-0">
        <div className="text-[10px] font-mono uppercase text-[#94A3B8] mb-1">
          Canonical Request Payload
        </div>
        <pre className="text-[10px] font-mono text-[#94A3B8] whitespace-pre-wrap break-all max-h-40 overflow-y-auto cf-scroll">
          {JSON.stringify(step.cedarRequest, null, 2)}
        </pre>
      </div>
    </div>
  );
}

function CedarLabTab() {
  const {
    policyText,
    cedarResult,
    cedarEvaluating,
    selectedStepIdx,
    auditLog,
    setPolicyText,
    evaluateSelectedStepCedar,
  } = useDebuggerStore();

  return (
    <div className="p-3 space-y-2.5 text-xs min-w-0">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] text-[#94A3B8]">
          agent-baseline.cedar (lazy cedar-wasm)
        </span>
        <button
          type="button"
          data-testid="cedar-evaluate-btn"
          disabled={cedarEvaluating}
          onClick={() => void evaluateSelectedStepCedar()}
          className="px-2.5 py-1.5 rounded text-xs font-mono bg-[#06B6D4] text-[#0B1120] font-semibold hover:bg-cyan-300 disabled:opacity-50 min-h-[44px] sm:min-h-[30px]"
        >
          {cedarEvaluating ? 'Evaluating...' : `Evaluate Step #${selectedStepIdx}`}
        </button>
      </div>

      <textarea
        data-testid="cedar-policy-editor"
        value={policyText}
        onChange={(e) => setPolicyText(e.target.value)}
        spellCheck={false}
        rows={11}
        className="w-full min-w-0 bg-[#0B1120] border border-[#1E293B] rounded p-2 font-mono text-[16px] sm:text-[11px] text-[#F8FAFC] leading-relaxed focus:outline-none focus:border-[#06B6D4] resize-y"
      />

      {cedarResult && (
        <div
          data-testid="cedar-eval-result"
          className={`rounded border p-2.5 space-y-2 font-mono text-[11px] ${
            cedarResult.validationOk && cedarResult.parityMatch
              ? 'border-emerald-500/40 bg-emerald-500/10'
              : 'border-rose-500/40 bg-rose-500/10'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#F8FAFC] flex items-center gap-1.5">
              {cedarResult.validationOk && cedarResult.parityMatch ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  PARITY MATCH
                </>
              ) : (
                <>
                  <XCircle className="w-3.5 h-3.5 text-rose-400" />
                  {cedarResult.validationOk ? 'PARITY MISMATCH' : 'VALIDATION ERROR'}
                </>
              )}
            </span>
            <span className="text-[10px] text-[#94A3B8]">
              IR {cedarResult.irDurationUs}us · WASM {cedarResult.wasmDurationMs}ms
            </span>
          </div>

          {cedarResult.validationErrors.length > 0 && (
            <div className="text-rose-300 text-[10px] break-words">
              {cedarResult.validationErrors.join('\n')}
            </div>
          )}
          {cedarResult.parseErrors.length > 0 && (
            <div className="text-rose-300 text-[10px] break-words">
              {cedarResult.parseErrors.join('\n')}
            </div>
          )}

          {cedarResult.wasmDecision && cedarResult.irDecision && (
            <div className="grid grid-cols-2 gap-2 text-[10px]">
              <div className="bg-[#0B1120] border border-[#1E293B] rounded p-1.5">
                <div className="text-[#94A3B8] mb-0.5">cedar-wasm</div>
                <div className="text-[#F8FAFC] uppercase">{cedarResult.wasmDecision.decision}</div>
                <div className="text-[#94A3B8] break-all mt-0.5">
                  {cedarResult.wasmDecision.reasonPolicyIds.join(', ') || '(default deny)'}
                </div>
              </div>
              <div className="bg-[#0B1120] border border-[#1E293B] rounded p-1.5">
                <div className="text-[#94A3B8] mb-0.5">Edge Cedar-IR</div>
                <div className="text-[#F8FAFC] uppercase">{cedarResult.irDecision.decision}</div>
                <div className="text-[#94A3B8] break-all mt-0.5">
                  {cedarResult.irDecision.reasonPolicyIds.join(', ') || '(default deny)'}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {auditLog.length > 0 && (
        <div
          data-testid="cedar-d1-audit-list"
          className="bg-[#0B1120] border border-[#1E293B] rounded p-2 font-mono text-[10px] space-y-1 max-h-40 overflow-y-auto cf-scroll"
        >
          <div className="text-[#94A3B8] uppercase">Immutable D1 policy_audit_log ({auditLog.length})</div>
          {auditLog.map((row) => (
            <div key={row.audit_id} className="border-t border-[#1E293B] pt-1">
              <span className={row.decision === 'forbid' ? 'text-rose-300' : 'text-emerald-300'}>
                {row.decision.toUpperCase()}
              </span>{' '}
              step#{row.step_idx} {row.resource} — {row.reason_policy_ids.join(', ') || '(default deny)'}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function HitlTab() {
  const {
    activeTrace,
    analyzedSteps,
    selectedStepIdx,
    hitlDecisions,
    pendingHitl,
    branchOutcomes,
    hitlSubmitting,
    decideHitl,
    approveServerHitl,
  } = useDebuggerStore();
  const serverPending = pendingHitl[0];
  const step = analyzedSteps.find((s) => s.stepIdx === selectedStepIdx);

  if (serverPending) {
    let parsedArgs: unknown = serverPending.proposedArgsJson;
    try {
      parsedArgs = JSON.parse(serverPending.proposedArgsJson);
    } catch {
      // Keep raw JSON string.
    }
    return (
      <div data-testid="hitl-tab-content" className="p-3 space-y-3 text-xs min-w-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-mono text-[11px] text-[#F8FAFC]">
            <ShieldAlert className="w-4 h-4 text-amber-400" />
            Durable HITL Gate · {serverPending.branchId}
          </div>
          <span
            data-testid="hitl-status-badge"
            className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-300"
          >
            {serverPending.status}
          </span>
        </div>

        <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2 font-mono text-[10px] space-y-1">
          <div className="text-[#94A3B8]">workflow_id</div>
          <div className="text-[#F8FAFC] break-all">{serverPending.workflowId}</div>
          <div className="text-[#94A3B8] pt-1">proposed_args_sha256</div>
          <div data-testid="hitl-proposed-hash" className="text-[#06B6D4] break-all">
            {serverPending.proposedArgsSha256}
          </div>
        </div>

        <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2">
          <div className="text-[10px] font-mono uppercase text-[#94A3B8] mb-1">
            Mutating Action Arguments (awaiting approval)
          </div>
          <pre className="text-[10px] font-mono text-[#F8FAFC] whitespace-pre-wrap break-all max-h-40 overflow-y-auto cf-scroll">
            {JSON.stringify(parsedArgs, null, 2)}
          </pre>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="hitl-approve-btn"
            disabled={hitlSubmitting}
            onClick={() => void approveServerHitl(serverPending, true)}
            className="flex-1 px-3 py-2 rounded font-mono text-xs bg-emerald-600/20 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30 disabled:opacity-50 min-h-[44px] sm:min-h-[34px]"
          >
            {hitlSubmitting ? 'Resuming...' : 'Approve HITL'}
          </button>
          <button
            type="button"
            data-testid="hitl-reject-btn"
            disabled={hitlSubmitting}
            onClick={() => void approveServerHitl(serverPending, false)}
            className="flex-1 px-3 py-2 rounded font-mono text-xs bg-rose-600/20 border border-rose-500/50 text-rose-300 hover:bg-rose-600/30 disabled:opacity-50 min-h-[44px] sm:min-h-[34px]"
          >
            Reject HITL
          </button>
        </div>
      </div>
    );
  }

  if (!step) return null;

  const key = `${activeTrace?.id ?? 'none'}:${step.stepIdx}`;
  const decision = hitlDecisions[key];
  const isForbid = step.cedarDecision.decision === 'forbid';
  const latestOutcome = branchOutcomes[branchOutcomes.length - 1];

  return (
    <div data-testid="hitl-tab-content" className="p-3 space-y-3 text-xs min-w-0">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-mono text-[11px] text-[#F8FAFC]">
          {isForbid ? (
            <ShieldAlert className="w-4 h-4 text-amber-400" />
          ) : (
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
          )}
          HITL Approval Gate · Step #{step.stepIdx}
        </div>
        <span className="font-mono text-[10px] text-[#94A3B8]">
          {decision ? `status: ${decision}` : isForbid ? 'pending_review' : 'no_gate_required'}
        </span>
      </div>

      <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2 font-mono text-[10px] space-y-1">
        <div className="text-[#94A3B8]">proposed_args_sha256</div>
        <div className="text-[#06B6D4] break-all">{step.proposedArgsSha256}</div>
        <div className="text-[#94A3B8] pt-1">matching_policy_ids</div>
        <div className="text-[#F8FAFC] break-all">
          {step.cedarDecision.reasonPolicyIds.join(', ') || '(none — default deny)'}
        </div>
      </div>

      <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2">
        <div className="text-[10px] font-mono uppercase text-[#94A3B8] mb-1">
          Deterministic Action Arguments
        </div>
        <pre className="text-[10px] font-mono text-[#F8FAFC] whitespace-pre-wrap break-all max-h-40 overflow-y-auto cf-scroll">
          {JSON.stringify(
            {
              principal: step.cedarRequest.principal,
              resource: step.cedarRequest.resource,
              resourceGroups: step.cedarRequest.resourceGroups,
              proposedArgsSha256: step.proposedArgsSha256,
              hitlApprovalValid: step.cedarRequest.context.hitl_approval_valid,
            },
            null,
            2,
          )}
        </pre>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="hitl-approve-btn"
          onClick={() => decideHitl(step.stepIdx, 'approved')}
          className="flex-1 px-3 py-2 rounded font-mono text-xs bg-emerald-600/20 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30 min-h-[44px] sm:min-h-[34px]"
        >
          Approve (Sign Hash)
        </button>
        <button
          type="button"
          data-testid="hitl-reject-btn"
          onClick={() => decideHitl(step.stepIdx, 'rejected')}
          className="flex-1 px-3 py-2 rounded font-mono text-xs bg-rose-600/20 border border-rose-500/50 text-rose-300 hover:bg-rose-600/30 min-h-[44px] sm:min-h-[34px]"
        >
          Reject Action
        </button>
      </div>
      {latestOutcome && (
        <div
          data-testid="hitl-completed-outcome"
          className="rounded border border-emerald-500/40 bg-emerald-500/10 p-2 font-mono text-[10px] text-emerald-300"
        >
          status: completed · branch={latestOutcome.branchId} · recovery_uplift=
          {latestOutcome.recoveryUplift}
        </div>
      )}
    </div>
  );
}

export function EvalRoiTab() {
  const {
    roi,
    roiPermalink,
    sandboxBusy,
    sandboxReceipt,
    veriGapReceipt,
    updateRoi,
    copyRoiPermalink,
    runQuickJsEscapeTest,
    runQuickJsVeriGapAudit,
  } = useDebuggerStore();
  const [copied, setCopied] = useState(false);
  const metrics = computeRoiMetrics(roi);

  const handleCopy = () => {
    copyRoiPermalink();
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div data-testid="eval-roi-content" className="p-3 space-y-3 text-xs min-w-0">
      <div className="font-mono text-[11px] text-[#94A3B8]">
        GTM Reliability &amp; pass^k ROI Workbench
      </div>

      {/* Live pass^k headline */}
      <div className="grid grid-cols-2 gap-2 font-mono">
        <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2">
          <div className="text-[10px] text-[#94A3B8]">
            Baseline ({roi.p0.toFixed(2)}^{roi.k})
          </div>
          <div data-testid="roi-baseline-pct" className="text-lg font-semibold text-amber-300">
            {(metrics.baselineSuccessRate * 100).toFixed(1)}%
          </div>
        </div>
        <div className="bg-[#0B1120] border border-[#06B6D4]/40 rounded p-2">
          <div className="text-[10px] text-[#94A3B8]">
            Protected ({roi.p1.toFixed(2)}^{roi.k})
          </div>
          <div data-testid="roi-protected-pct" className="text-lg font-semibold text-[#06B6D4]">
            {(metrics.protectedSuccessRate * 100).toFixed(1)}%
          </div>
        </div>
      </div>

      {/* Outcome metrics */}
      <div className="grid grid-cols-3 gap-1.5 font-mono">
        <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2">
          <div className="text-[10px] text-[#94A3B8]">Cost/Success</div>
          <div className="text-xs text-[#F8FAFC]">
            ${metrics.protectedCostPerSuccess.toFixed(2)}
          </div>
          <div className="text-[9px] text-[#94A3B8]">
            vs ${metrics.baselineCostPerSuccess.toFixed(2)}
          </div>
        </div>
        <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2">
          <div className="text-[10px] text-[#94A3B8]">Monthly Save</div>
          <div className="text-xs text-emerald-300">
            ${Math.round(metrics.monthlySavings).toLocaleString()}
          </div>
        </div>
        <div className="bg-[#0B1120] border border-[#1E293B] rounded p-2">
          <div className="text-[10px] text-[#94A3B8]">MTTR Cut</div>
          <div className="text-xs text-[#06B6D4]">
            -{metrics.mttrReductionMinutes.toFixed(0)}m
          </div>
          <div className="text-[9px] text-[#94A3B8]">
            ({(metrics.mttrReductionPct * 100).toFixed(0)}%)
          </div>
        </div>
      </div>

      {/* Sliders / Numeric Controls */}
      <div className="space-y-2 font-mono">
        <label className="block">
          <span className="flex justify-between text-[10px] text-[#94A3B8]">
            <span>Baseline Reliability p0</span>
            <span className="text-[#F8FAFC]">{roi.p0.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min="0.50"
            max="0.99"
            step="0.01"
            value={roi.p0}
            onChange={(e) => updateRoi({ p0: Number(e.target.value) })}
            className="w-full accent-[#06B6D4] text-[16px]"
          />
        </label>

        <label className="block">
          <span className="flex justify-between text-[10px] text-[#94A3B8]">
            <span>Protected Reliability p1</span>
            <span className="text-[#F8FAFC]">{roi.p1.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min="0.50"
            max="0.99"
            step="0.01"
            value={roi.p1}
            onChange={(e) => updateRoi({ p1: Number(e.target.value) })}
            className="w-full accent-[#06B6D4] text-[16px]"
          />
        </label>

        <label className="block">
          <span className="flex justify-between text-[10px] text-[#94A3B8]">
            <span>Workflow Depth k</span>
            <span className="text-[#F8FAFC]">{roi.k}</span>
          </span>
          <input
            type="range"
            min="1"
            max="20"
            step="1"
            value={roi.k}
            onChange={(e) => updateRoi({ k: Number(e.target.value) })}
            className="w-full accent-[#06B6D4] text-[16px]"
          />
        </label>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="block min-w-0">
            <span className="text-[10px] text-[#94A3B8] block truncate">Monthly Runs</span>
            <input
              type="number"
              min={100}
              step={500}
              value={roi.monthlyRuns}
              onChange={(e) => updateRoi({ monthlyRuns: Number(e.target.value) || 1000 })}
              className="w-full min-w-0 bg-[#0B1120] border border-[#1E293B] rounded px-1.5 py-1 text-[16px] sm:text-xs text-[#F8FAFC] min-h-[44px] sm:min-h-[28px]"
            />
          </label>
          <label className="block min-w-0">
            <span className="text-[10px] text-[#94A3B8] block truncate">Cost / Run ($)</span>
            <input
              type="number"
              min={0.01}
              step={0.05}
              value={roi.costPerRun}
              onChange={(e) => updateRoi({ costPerRun: Number(e.target.value) || 0.1 })}
              className="w-full min-w-0 bg-[#0B1120] border border-[#1E293B] rounded px-1.5 py-1 text-[16px] sm:text-xs text-[#F8FAFC] min-h-[44px] sm:min-h-[28px]"
            />
          </label>
          <label className="block min-w-0">
            <span className="text-[10px] text-[#94A3B8] block truncate">MTTR (min)</span>
            <input
              type="number"
              min={1}
              step={5}
              value={roi.mttrMinutes}
              onChange={(e) => updateRoi({ mttrMinutes: Number(e.target.value) || 30 })}
              className="w-full min-w-0 bg-[#0B1120] border border-[#1E293B] rounded px-1.5 py-1 text-[16px] sm:text-xs text-[#F8FAFC] min-h-[44px] sm:min-h-[28px]"
            />
          </label>
        </div>
      </div>

      <button
        type="button"
        data-testid="copy-roi-permalink-btn"
        onClick={handleCopy}
        className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded font-mono text-xs border border-[#06B6D4]/50 bg-[#06B6D4]/10 text-[#06B6D4] hover:bg-[#06B6D4]/20 min-h-[44px] sm:min-h-[32px]"
      >
        <Copy className="w-3.5 h-3.5" />
        {copied ? 'Permalink Copied' : 'Copy Shareable Permalink'}
      </button>

      {roiPermalink && (
        <div
          data-testid="roi-permalink-value"
          className="text-[10px] font-mono text-[#94A3B8] break-all bg-[#0B1120] border border-[#1E293B] rounded p-1.5"
        >
          {roiPermalink}
        </div>
      )}

      {/* Lazy QuickJS-WASM Sandbox & VeriGap Audit */}
      <div className="pt-2 border-t border-[#1E293B] space-y-2">
        <div className="font-mono text-[10px] uppercase tracking-wider text-[#94A3B8]">
          QuickJS-WASM Sandbox &amp; VeriGap Audit
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="quickjs-escape-btn"
            disabled={sandboxBusy}
            onClick={() => void runQuickJsEscapeTest()}
            className="flex-1 px-2 py-1.5 rounded font-mono text-[10px] border border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 disabled:opacity-50 min-h-[44px] sm:min-h-[30px]"
          >
            Test Sandbox Escape (ASI05)
          </button>
          <button
            type="button"
            data-testid="quickjs-verigap-btn"
            disabled={sandboxBusy}
            onClick={() => void runQuickJsVeriGapAudit()}
            className="flex-1 px-2 py-1.5 rounded font-mono text-[10px] border border-[#06B6D4]/40 bg-[#06B6D4]/10 text-[#06B6D4] hover:bg-[#06B6D4]/20 disabled:opacity-50 min-h-[44px] sm:min-h-[30px]"
          >
            Run VeriGap Check
          </button>
        </div>
        {sandboxReceipt && (
          <div
            data-testid="quickjs-escape-receipt"
            className="bg-[#0B1120] border border-rose-500/40 rounded p-1.5 font-mono text-[10px] text-rose-300 break-words"
          >
            {sandboxReceipt}
          </div>
        )}
        {veriGapReceipt && (
          <div
            data-testid="quickjs-verigap-receipt"
            className="bg-[#0B1120] border border-emerald-500/40 rounded p-1.5 font-mono text-[10px] text-emerald-300 break-words"
          >
            {veriGapReceipt}
          </div>
        )}
      </div>
    </div>
  );
}

const TABS: Array<{ id: InspectorTab; label: string }> = [
  { id: 'diff', label: 'Diff' },
  { id: 'cedar', label: 'Cedar Lab' },
  { id: 'hitl', label: 'HITL Gate' },
  { id: 'eval', label: 'Eval & ROI' },
];

export function InspectorPane() {
  const { inspectorTab, setInspectorTab } = useDebuggerStore();

  return (
    <section
      data-testid="inspector-pane"
      className="h-full w-full min-w-0 min-h-0 flex flex-col bg-[#111827] border-l border-[#1E293B] overflow-hidden"
    >
      <div className="shrink-0 flex border-b border-[#1E293B] bg-[#0B1120] overflow-x-auto">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            data-testid={`inspector-tab-${tab.id}`}
            onClick={() => setInspectorTab(tab.id)}
            className={`flex-1 min-w-[68px] px-2 py-2 text-[11px] font-mono whitespace-nowrap border-b-2 transition-colors min-h-[44px] sm:min-h-[34px] ${
              inspectorTab === tab.id
                ? 'border-[#06B6D4] text-[#06B6D4] bg-[#111827]'
                : 'border-transparent text-[#94A3B8] hover:text-[#F8FAFC]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="flex-1 min-h-0 min-w-0 overflow-y-auto cf-scroll">
        {inspectorTab === 'diff' && <DiffTab />}
        {inspectorTab === 'cedar' && <CedarLabTab />}
        {inspectorTab === 'hitl' && <HitlTab />}
        {inspectorTab === 'eval' && <EvalRoiTab />}
      </div>
    </section>
  );
}
