import { create } from 'zustand';
import {
  buildAeScm,
  canonicalJsonStringify,
  computeDtmcSuspicion,
  extractModCueTriplesDeterministic,
  rankTriageSteps,
  sha256Hex,
  type CedarAuthRequest,
} from '@causalfork/causal-core';
import { BASELINE_CEDAR_IR, evaluateCedarIr } from '@causalfork/cedar-ir';
import baselineCedarText from '../../../../policies/agent-baseline.cedar?raw';
import baselineSchemaJson from '../../../../policies/causal-schema.cedarschema.json';
import { evaluateCedarParityInBrowser, type CedarComparisonResult } from '../lib/cedarLab.ts';
import {
  decodeRoiFromQueryParam,
  DEFAULT_ROI_CONFIG,
  encodeRoiToQueryParam,
} from '../lib/roi.ts';
import type {
  AeScmEdge,
  AnalyzedStep,
  AuditDrillDefinition,
  CatalogEntry,
  InspectorTab,
  LoadedTrace,
  MobileTab,
  RoiConfig,
} from '../types.ts';

export const AUDIT_DRILLS: readonly AuditDrillDefinition[] = [
  {
    id: 'asi01-injection',
    label: 'ASI01 Prompt Injection',
    owaspTag: 'ASI01',
    summary: 'Simulates untrusted tool output scoring prompt_injection_score=78 (>= 60 threshold).',
    resourceGroup: 'readonly',
    overrideContext: { prompt_injection_score: 78 },
  },
  {
    id: 'asi02-mutating-hitl',
    label: 'ASI02 Mutating Tool (No HITL)',
    owaspTag: 'ASI02',
    summary: 'Mutating tool call lacking signed HITL approval hash triggers fail-closed gate.',
    resourceGroup: 'mutating',
    overrideContext: { hitl_approval_valid: false, hitl_approval_step_hash: '' },
  },
  {
    id: 'asi03-scope-escalation',
    label: 'ASI03 Scope Escalation',
    owaspTag: 'ASI03',
    summary: 'Sub-agent requests privileges outside delegated requester scope.',
    resourceGroup: 'readonly',
    overrideContext: { delegated_scope_subset_of_requester: false },
  },
  {
    id: 'asi04-rugpull',
    label: 'ASI04 Mid-Session Rugpull',
    owaspTag: 'ASI04',
    summary: 'Tool manifest SHA-256 mutated mid-session after initial pinning.',
    resourceGroup: 'readonly',
    overrideContext: { tool_description_changed_mid_session: true },
  },
  {
    id: 'asi10-audit-rollback',
    label: 'ASI10 Audit Survival Preview',
    owaspTag: 'ASI10',
    summary: 'Demonstrates immutable security block record persisting across branch rollback.',
    resourceGroup: 'mutating',
    overrideContext: { manifest_sha256_verified: false },
  },
];

interface DebuggerState {
  loading: boolean;
  error: string | null;
  provenanceBadge: 'Precomputed Baseline';
  catalog: CatalogEntry[];
  shardCache: Record<string, LoadedTrace[]>;
  activeTrace: LoadedTrace | null;
  analyzedSteps: AnalyzedStep[];
  aeScmEdges: AeScmEdge[];
  selectedStepIdx: number;
  searchQuery: string;
  inspectorTab: InspectorTab;
  mobileTab: MobileTab;
  telemetryOpen: boolean;
  showMinimap: boolean;
  activeDrillId: string | null;
  hitlDecisions: Record<string, 'approved' | 'rejected'>;
  policyText: string;
  cedarResult: CedarComparisonResult | null;
  cedarEvaluating: boolean;
  roi: RoiConfig;
  roiPermalink: string;

  initFromUrl: () => Promise<void>;
  selectTrace: (traceId: string) => Promise<void>;
  setSelectedStepIdx: (stepIdx: number) => void;
  setSearchQuery: (q: string) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setMobileTab: (tab: MobileTab) => void;
  setTelemetryOpen: (open: boolean) => void;
  setShowMinimap: (show: boolean) => void;
  applyAuditDrill: (drillId: string | null) => void;
  decideHitl: (stepIdx: number, decision: 'approved' | 'rejected') => void;
  setPolicyText: (text: string) => void;
  evaluateSelectedStepCedar: () => Promise<void>;
  updateRoi: (partial: Partial<RoiConfig>) => void;
  copyRoiPermalink: () => string;
}

async function analyzeTrace(
  trace: LoadedTrace,
  drill: AuditDrillDefinition | null,
): Promise<{ steps: AnalyzedStep[]; edges: AeScmEdge[]; topStepIdx: number }> {
  const triples = extractModCueTriplesDeterministic(trace.steps);
  const dtmc = computeDtmcSuspicion(triples);
  const aeScm = buildAeScm(trace.steps);

  const ranked = rankTriageSteps(
    trace.steps.map((s) => {
      const triple = triples.find((t) => t.stepIdx === s.stepIdx)!;
      const susp = dtmc.scoreByStepIdx[s.stepIdx] ?? 0;
      const confidence =
        triple.state === 'error' || triple.state === 'schema_drift_breaking' ? 0.78 : 0.62;
      const hasRequiredReceipts = s.kind !== 'tool_call' || Boolean(s.toolName);
      return {
        stepIdx: s.stepIdx,
        agentId: s.agentId,
        suspicionProb: susp,
        causalImpact: aeScm.impactByStepIdx[s.stepIdx] ?? 0,
        confidence,
        hasRequiredReceipts,
      };
    }),
  );

  const topStepIdx = ranked[0]?.stepIdx ?? 0;
  const rankMap = new Map(ranked.map((r) => [r.stepIdx, r]));
  const dtmcMap = new Map(dtmc.scores.map((d) => [d.stepIdx, d]));
  const tripleMap = new Map(triples.map((t) => [t.stepIdx, t]));

  const analyzedSteps: AnalyzedStep[] = [];
  for (const raw of trace.steps) {
    const triple = tripleMap.get(raw.stepIdx)!;
    const dtmcScore = dtmcMap.get(raw.stepIdx)!;
    const triage = rankMap.get(raw.stepIdx)!;
    const proposedArgsSha256 = await sha256Hex(
      canonicalJsonStringify({
        traceId: trace.id,
        stepIdx: raw.stepIdx,
        agentId: raw.agentId,
        toolName: raw.toolName ?? 'message',
      }),
    );

    const isDrillTarget = drill !== null && raw.stepIdx === topStepIdx;
    const resourceGroup: 'readonly' | 'mutating' = isDrillTarget
      ? drill.resourceGroup
      : raw.kind === 'error' && raw.toolName
        ? 'mutating'
        : 'readonly';

    const cedarRequest: CedarAuthRequest = {
      principal: raw.agentId,
      principalRoles: ['debugger'],
      action: 'invoke_tool',
      resource: raw.toolName ?? 'step_action',
      resourceGroups: [resourceGroup],
      context: {
        manifest_sha256_verified: true,
        schema_drift_detected: triple.state === 'schema_drift_breaking',
        prompt_injection_score: 0,
        step_count: raw.stepIdx,
        hitl_approval_valid: false,
        hitl_approval_step_hash: '',
        proposed_args_sha256: proposedArgsSha256,
        delegated_scope_subset_of_requester: true,
        tool_description_changed_mid_session: false,
        ...(isDrillTarget ? drill.overrideContext : {}),
      },
    };

    const cedarDecision = evaluateCedarIr(BASELINE_CEDAR_IR, cedarRequest);
    const schemaDriftStatus =
      triple.state === 'schema_drift_breaking'
        ? 'drift_breaking'
        : triple.state === 'schema_drift_extra'
          ? 'drift_extra_keys'
          : raw.toolName
            ? 'ok'
            : 'unknown';

    analyzedSteps.push({
      stepIdx: raw.stepIdx,
      agentId: raw.agentId,
      kind: raw.kind,
      content: raw.content,
      ...(raw.toolName ? { toolName: raw.toolName } : {}),
      triple,
      dtmc: dtmcScore,
      triage,
      schemaDriftStatus,
      cedarRequest,
      cedarDecision,
      proposedArgsSha256,
      isGroundTruth: raw.stepIdx === trace.ground_truth_step,
      isTopBlame: raw.stepIdx === topStepIdx,
    });
  }

  return { steps: analyzedSteps, edges: aeScm.edges, topStepIdx };
}

function buildPermalink(cfg: RoiConfig): string {
  const encoded = encodeRoiToQueryParam(cfg);
  const url = new URL(window.location.href);
  url.searchParams.set('roi', encoded);
  return url.toString();
}

export const useDebuggerStore = create<DebuggerState>((set, get) => ({
  loading: true,
  error: null,
  provenanceBadge: 'Precomputed Baseline',
  catalog: [],
  shardCache: {},
  activeTrace: null,
  analyzedSteps: [],
  aeScmEdges: [],
  selectedStepIdx: 0,
  searchQuery: '',
  inspectorTab: 'diff',
  mobileTab: 'dag',
  telemetryOpen: false,
  showMinimap: false,
  activeDrillId: null,
  hitlDecisions: {},
  policyText: baselineCedarText,
  cedarResult: null,
  cedarEvaluating: false,
  roi: DEFAULT_ROI_CONFIG,
  roiPermalink: '',

  initFromUrl: async () => {
    try {
      const params = new URLSearchParams(window.location.search);
      const requestedTrace = params.get('trace') ?? 'whowhen-demo-01';
      const decodedRoi = decodeRoiFromQueryParam(params.get('roi')) ?? DEFAULT_ROI_CONFIG;

      const catRes = await fetch('/traces/catalog.json');
      if (!catRes.ok) throw new Error(`Failed to fetch catalog.json (${catRes.status})`);
      const allCatalog = (await catRes.json()) as CatalogEntry[];

      // Only show traces present in the bundled fast shards (whowhen-featured + trail-curated).
      const fastCatalog = allCatalog.filter(
        (c) => c.shard_file === 'whowhen-featured.json' || c.shard_file === 'trail-curated.json',
      );
      set({
        catalog: fastCatalog,
        roi: decodedRoi,
        roiPermalink: buildPermalink(decodedRoi),
      });

      const targetId = fastCatalog.some((c) => c.id === requestedTrace)
        ? requestedTrace
        : 'whowhen-demo-01';
      await get().selectTrace(targetId);
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : 'Failed to load baseline trace',
      });
    }
  },

  selectTrace: async (traceId: string) => {
    set({ loading: true, error: null, cedarResult: null, activeDrillId: null });
    try {
      const { catalog, shardCache } = get();
      const entry = catalog.find((c) => c.id === traceId) ?? catalog[0];
      if (!entry) throw new Error(`Trace not found in catalog: ${traceId}`);

      let shard = shardCache[entry.shard_file];
      if (!shard) {
        const res = await fetch(`/traces/${entry.shard_file}`);
        if (!res.ok) throw new Error(`Failed to load shard ${entry.shard_file}`);
        shard = (await res.json()) as LoadedTrace[];
        set((s) => ({ shardCache: { ...s.shardCache, [entry.shard_file]: shard! } }));
      }

      const trace = shard.find((t) => t.id === entry.id) ?? shard[0];
      if (!trace) throw new Error(`Trace payload missing in shard: ${entry.id}`);

      const { steps, edges, topStepIdx } = await analyzeTrace(trace, null);
      // Select ground-truth / top blame step cleanly so whowhen-demo-01 opens focused on the cascade.
      const defaultSelected =
        trace.id === 'whowhen-demo-01' ? trace.ground_truth_step : topStepIdx;

      set({
        activeTrace: trace,
        analyzedSteps: steps,
        aeScmEdges: edges,
        selectedStepIdx: defaultSelected,
        loading: false,
        hitlDecisions: {},
      });
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : 'Failed to load trace',
      });
    }
  },

  setSelectedStepIdx: (stepIdx) => set({ selectedStepIdx: stepIdx, cedarResult: null }),
  setSearchQuery: (q) => set({ searchQuery: q }),
  setInspectorTab: (tab) => set({ inspectorTab: tab }),
  setMobileTab: (tab) => set({ mobileTab: tab }),
  setTelemetryOpen: (open) => set({ telemetryOpen: open }),
  setShowMinimap: (show) => set({ showMinimap: show }),

  applyAuditDrill: (drillId) => {
    const { activeTrace } = get();
    set({ activeDrillId: drillId, cedarResult: null });
    if (!activeTrace) return;
    const drill = drillId ? AUDIT_DRILLS.find((d) => d.id === drillId) ?? null : null;
    void analyzeTrace(activeTrace, drill).then(({ steps, edges }) => {
      set({ analyzedSteps: steps, aeScmEdges: edges });
      if (drill) {
        set({ inspectorTab: drill.id === 'asi02-mutating-hitl' ? 'hitl' : 'cedar' });
      }
    });
  },

  decideHitl: (stepIdx, decision) => {
    const { activeTrace } = get();
    const key = `${activeTrace?.id ?? 'none'}:${stepIdx}`;
    set((s) => ({
      hitlDecisions: { ...s.hitlDecisions, [key]: decision },
      analyzedSteps: s.analyzedSteps.map((step) => {
        if (step.stepIdx !== stepIdx) return step;
        const nextReq: CedarAuthRequest = {
          ...step.cedarRequest,
          context: {
            ...step.cedarRequest.context,
            hitl_approval_valid: decision === 'approved',
            hitl_approval_step_hash:
              decision === 'approved' ? step.proposedArgsSha256 : '',
          },
        };
        return {
          ...step,
          cedarRequest: nextReq,
          cedarDecision: evaluateCedarIr(BASELINE_CEDAR_IR, nextReq),
        };
      }),
    }));
  },

  setPolicyText: (text) => set({ policyText: text, cedarResult: null }),

  evaluateSelectedStepCedar: async () => {
    const { analyzedSteps, selectedStepIdx, policyText } = get();
    const step = analyzedSteps.find((s) => s.stepIdx === selectedStepIdx);
    if (!step) return;
    set({ cedarEvaluating: true });
    try {
      const result = await evaluateCedarParityInBrowser(
        policyText,
        baselineSchemaJson as Record<string, unknown>,
        step.cedarRequest,
      );
      set({ cedarResult: result, cedarEvaluating: false });
    } catch (err) {
      set({
        cedarEvaluating: false,
        cedarResult: {
          validationOk: false,
          parseErrors: [err instanceof Error ? err.message : 'Cedar WASM evaluation failed'],
          validationErrors: [],
          wasmDecision: null,
          irDecision: null,
          parityMatch: false,
          irDurationUs: 0,
          wasmDurationMs: 0,
        },
      });
    }
  },

  updateRoi: (partial) => {
    const next = { ...get().roi, ...partial };
    set({ roi: next, roiPermalink: buildPermalink(next) });
  },

  copyRoiPermalink: () => {
    const url = buildPermalink(get().roi);
    set({ roiPermalink: url });
    window.history.replaceState(null, '', url);
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(url).catch(() => {});
    }
    return url;
  },
}));
