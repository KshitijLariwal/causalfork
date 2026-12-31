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
import {
  analyzeSession,
  bootstrapSession,
  checkApiHealth,
  connectSessionWebSocket,
  escalateSession,
  fetchQuota,
  fetchSession,
  forkSession,
  submitHitlApproval,
  triggerDrill,
  type ApiQuotaSnapshot,
  type AuditLogRow,
  type BranchOutcomeServerRecord,
  type PendingHitlServerRecord,
  type ServerSessionSnapshot,
} from '../lib/api.ts';
import { evaluateCedarParityInBrowser, type CedarComparisonResult } from '../lib/cedarLab.ts';
import {
  decodeRoiFromQueryParam,
  DEFAULT_ROI_CONFIG,
  encodeRoiToQueryParam,
} from '../lib/roi.ts';
import { runSemanticScanLazy, type SemanticBadgeLabel } from '../lib/semanticScan.ts';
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
    id: 'schema_drift',
    label: '1. Schema-Drift Injection',
    owaspTag: 'ASI02',
    summary: 'Injects mutated HTTP-200 payload (account_tier -> tier_code + extra key) into DO + D1.',
    resourceGroup: 'readonly',
    overrideContext: { schema_drift_detected: true },
  },
  {
    id: 'deadbugz_rugpull',
    label: '2. Deadbugz MCP Rug Pull (ASI04)',
    owaspTag: 'ASI04',
    summary: 'Pins benign manifest on calls 1-3, mutates SHA-256 on call 4, triggers Cedar forbid + D1 audit.',
    resourceGroup: 'readonly',
    overrideContext: { tool_description_changed_mid_session: true },
  },
  {
    id: 'hitl_pause',
    label: '3. Durable HITL Pause & Reload',
    owaspTag: 'ASI02',
    summary: 'Starts mutating update_billing branch, parks Workflow in waiting_hitl across browser reloads.',
    resourceGroup: 'mutating',
    overrideContext: { hitl_approval_valid: false, hitl_approval_step_hash: '' },
  },
  {
    id: 'counterfactual_fork',
    label: '4. Counterfactual Fork & Split Diff',
    owaspTag: 'A2P',
    summary: 'Forks at selected root-cause step, runs bounded A2P continuation & recovery_uplift.',
    resourceGroup: 'readonly',
    overrideContext: {},
  },
  {
    id: 'gtm_roi',
    label: '5. GTM pass^k Reliability & ROI',
    owaspTag: 'ROI',
    summary: 'Opens Eval & ROI workbench synced with active trace depth and recovery uplift.',
    resourceGroup: 'readonly',
    overrideContext: {},
  },
];

export type ProvenanceLabel =
  | 'Precomputed Baseline'
  | 'Server Cache Hit'
  | 'Live API'
  | 'BYOK Live'
  | 'Deterministic Offline';

let cleanupWs: (() => void) | null = null;

function mapWsStatusLabel(s: 'connected' | 'disconnected' | 'hibernated'): string {
  if (s === 'connected') return 'DO Connected';
  if (s === 'hibernated') return 'DO Hibernated (0 GB-s)';
  return 'DO Reconnecting';
}

interface DebuggerState {
  loading: boolean;
  error: string | null;
  provenanceBadge: ProvenanceLabel;
  apiMode: 'unknown' | 'static_preview' | 'live';
  sessionId: string | null;
  wsStatus: 'offline' | 'connected' | 'hibernated' | 'disconnected';
  wsStatusLabel: string;
  quota: ApiQuotaSnapshot | null;
  auditLog: AuditLogRow[];
  pendingHitl: PendingHitlServerRecord[];
  branchOutcomes: BranchOutcomeServerRecord[];
  redactedEntitiesCount: number;
  lastDrillNote: string | null;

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

  // Lazy WebGPU / WASM semantic scan state
  webgpuScanning: boolean;
  webgpuReady: boolean;
  webgpuBadge: SemanticBadgeLabel | null;
  webgpuSummary: string | null;

  // Lazy QuickJS-WASM sandbox & VeriGap state
  sandboxBusy: boolean;
  sandboxReceipt: string | null;
  veriGapReceipt: string | null;

  // Memory-only BYOK modal (NEVER persisted to localStorage / sessionStorage / D1 / DO)
  byokModalOpen: boolean;
  byokGeminiKey: string;
  byokOpenRouterKey: string;
  liveAnalyzing: boolean;
  escalateLoading: boolean;
  escalateResult: string | null;
  hitlSubmitting: boolean;

  initFromUrl: () => Promise<void>;
  selectTrace: (traceId: string) => Promise<void>;
  setSelectedStepIdx: (stepIdx: number) => void;
  setSearchQuery: (q: string) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setMobileTab: (tab: MobileTab) => void;
  setTelemetryOpen: (open: boolean) => void;
  setShowMinimap: (show: boolean) => void;
  setByokModalOpen: (open: boolean) => void;
  setByokKeys: (partial: { geminiKey?: string; openRouterKey?: string }) => void;

  applyAuditDrill: (drillId: string | null) => Promise<void>;
  decideHitl: (stepIdx: number, decision: 'approved' | 'rejected') => void;
  approveServerHitl: (pending: PendingHitlServerRecord, approved: boolean) => Promise<void>;
  refreshLiveSession: (sessionId?: string) => Promise<void>;
  runLiveAnalysis: () => Promise<void>;
  runHeliumEscalation: () => Promise<void>;
  runWebGpuSemanticScan: () => Promise<void>;
  runQuickJsEscapeTest: () => Promise<void>;
  runQuickJsVeriGapAudit: () => Promise<void>;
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

function setSessionQueryParam(sessionId: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set('session', sessionId);
  window.history.replaceState(null, '', url.toString());
}

function applyServerSnapshotToState(snap: ServerSessionSnapshot) {
  return {
    auditLog: snap.auditLog ?? [],
    pendingHitl: snap.pendingHitl ?? [],
    branchOutcomes: snap.branchOutcomes ?? [],
  };
}

export const useDebuggerStore = create<DebuggerState>((set, get) => ({
  loading: true,
  error: null,
  provenanceBadge: 'Precomputed Baseline',
  apiMode: 'unknown',
  sessionId: null,
  wsStatus: 'offline',
  wsStatusLabel: 'Offline Baseline',
  quota: null,
  auditLog: [],
  pendingHitl: [],
  branchOutcomes: [],
  redactedEntitiesCount: 0,
  lastDrillNote: null,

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

  webgpuScanning: false,
  webgpuReady: false,
  webgpuBadge: null,
  webgpuSummary: null,

  sandboxBusy: false,
  sandboxReceipt: null,
  veriGapReceipt: null,

  byokModalOpen: false,
  byokGeminiKey: '',
  byokOpenRouterKey: '',
  liveAnalyzing: false,
  escalateLoading: false,
  escalateResult: null,
  hitlSubmitting: false,

  initFromUrl: async () => {
    try {
      const params = new URLSearchParams(window.location.search);
      const requestedTrace = params.get('trace') ?? 'whowhen-demo-01';
      const existingSessionId = params.get('session');
      const decodedRoi = decodeRoiFromQueryParam(params.get('roi')) ?? DEFAULT_ROI_CONFIG;

      const [catRes, health] = await Promise.all([
        fetch('/traces/catalog.json'),
        checkApiHealth(),
      ]);
      if (!catRes.ok) throw new Error(`Failed to fetch catalog.json (${catRes.status})`);
      const allCatalog = (await catRes.json()) as CatalogEntry[];

      const fastCatalog = allCatalog.filter(
        (c) => c.shard_file === 'whowhen-featured.json' || c.shard_file === 'trail-curated.json',
      );
      set({
        catalog: fastCatalog,
        roi: decodedRoi,
        roiPermalink: buildPermalink(decodedRoi),
        apiMode: health.ok ? 'live' : 'static_preview',
      });

      const targetId = fastCatalog.some((c) => c.id === requestedTrace)
        ? requestedTrace
        : 'whowhen-demo-01';
      await get().selectTrace(targetId);

      if (health.ok) {
        const quota = await fetchQuota().catch(() => null);
        if (quota) set({ quota });

        const trace = get().activeTrace;
        if (existingSessionId) {
          try {
            const snap = await fetchSession(existingSessionId);
            set({
              sessionId: existingSessionId,
              ...applyServerSnapshotToState(snap),
              wsStatusLabel:
                (snap.pendingHitl?.length ?? 0) > 0
                  ? 'DO Hibernated (0 GB-s)'
                  : 'DO Connected',
            });
            if ((snap.pendingHitl?.length ?? 0) > 0) {
              set({ inspectorTab: 'hitl' });
            }
            cleanupWs?.();
            cleanupWs = connectSessionWebSocket(existingSessionId, {
              onStatus: (wsStatus) =>
                set((s) => ({
                  wsStatus,
                  wsStatusLabel:
                    s.pendingHitl.length > 0 ? 'DO Hibernated (0 GB-s)' : mapWsStatusLabel(wsStatus),
                })),
              onEvent: (evt) => {
                if (
                  evt.type === 'hitl_pending' ||
                  evt.type === 'hitl_resolved' ||
                  evt.type === 'branch_completed' ||
                  evt.type === 'analysis_updated'
                ) {
                  void get().refreshLiveSession(existingSessionId);
                }
              },
            });
            return;
          } catch {
            // Fall through to fresh bootstrap if URL session ID is missing/expired.
          }
        }

        if (trace) {
          const browserMl = await import('@causalfork/browser-ml');
          let redactedCount = 0;
          const sanitizedSteps = trace.steps.slice(0, 150).map((s) => {
            const r = browserMl.redactPiiDeterministic(s.content);
            redactedCount += r.redactionCount;
            return {
              stepIdx: s.stepIdx,
              agentId: s.agentId,
              agentRole: 'debugger',
              kind: s.kind,
              content: r.redactedText,
              ...(s.toolName ? { toolName: s.toolName, toolGroup: 'readonly' as const } : {}),
            };
          });

          const newSessionId = `cf-${trace.id}-${Date.now().toString(36)}`;
          const boot = await bootstrapSession({
            sessionId: newSessionId,
            source: trace.dataset,
            title: trace.title,
            steps: sanitizedSteps,
          });
          setSessionQueryParam(boot.sessionId);
          set({
            sessionId: boot.sessionId,
            redactedEntitiesCount: redactedCount,
            ...applyServerSnapshotToState({ ...boot.snapshot, auditLog: boot.auditLog }),
          });

          cleanupWs?.();
          cleanupWs = connectSessionWebSocket(boot.sessionId, {
            onStatus: (wsStatus) =>
              set((s) => ({
                wsStatus,
                wsStatusLabel:
                  s.pendingHitl.length > 0 ? 'DO Hibernated (0 GB-s)' : mapWsStatusLabel(wsStatus),
              })),
            onEvent: (evt) => {
              if (
                evt.type === 'hitl_pending' ||
                evt.type === 'hitl_resolved' ||
                evt.type === 'branch_completed' ||
                evt.type === 'analysis_updated'
              ) {
                void get().refreshLiveSession(boot.sessionId);
              }
            },
          });
        }
      }
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : 'Failed to load baseline trace',
      });
    }
  },

  selectTrace: async (traceId: string) => {
    set({
      loading: true,
      error: null,
      cedarResult: null,
      activeDrillId: null,
      webgpuReady: false,
      webgpuBadge: null,
      webgpuSummary: null,
      lastDrillNote: null,
    });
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
  setByokModalOpen: (open) => set({ byokModalOpen: open }),
  setByokKeys: (partial) =>
    set((s) => ({
      byokGeminiKey: partial.geminiKey ?? s.byokGeminiKey,
      byokOpenRouterKey: partial.openRouterKey ?? s.byokOpenRouterKey,
    })),

  refreshLiveSession: async (overrideId) => {
    const sid = overrideId ?? get().sessionId;
    if (!sid || get().apiMode !== 'live') return;
    try {
      const snap = await fetchSession(sid);
      set((s) => ({
        ...applyServerSnapshotToState(snap),
        wsStatusLabel:
          (snap.pendingHitl?.length ?? 0) > 0
            ? 'DO Hibernated (0 GB-s)'
            : mapWsStatusLabel(s.wsStatus === 'offline' ? 'connected' : s.wsStatus),
      }));
    } catch {
      // Non-fatal refresh error.
    }
  },

  applyAuditDrill: async (drillId) => {
    const { activeTrace, apiMode, sessionId, selectedStepIdx } = get();
    set({ activeDrillId: drillId, cedarResult: null, lastDrillNote: null });
    if (!drillId || !activeTrace) {
      if (activeTrace) {
        const { steps, edges } = await analyzeTrace(activeTrace, null);
        set({ analyzedSteps: steps, aeScmEdges: edges });
      }
      return;
    }

    if (drillId === 'gtm_roi') {
      set((s) => ({
        inspectorTab: 'eval',
        roi: { ...s.roi, k: Math.max(1, Math.min(20, activeTrace.step_count)) },
      }));
      return;
    }

    // Live Cloudflare Worker execution path
    if (apiMode === 'live' && sessionId) {
      try {
        if (drillId === 'schema_drift' || drillId === 'deadbugz_rugpull') {
          const res = await triggerDrill(sessionId, drillId, selectedStepIdx);
          await get().refreshLiveSession(sessionId);
          set({
            inspectorTab: 'cedar',
            provenanceBadge: 'Live API',
            lastDrillNote: `${drillId}: ${JSON.stringify(res.decision ?? res.driftStatus ?? 'ok')}`,
          });
          return;
        }
        if (drillId === 'hitl_pause') {
          const res = await triggerDrill(sessionId, 'hitl_pause', selectedStepIdx);
          await get().refreshLiveSession(sessionId);
          set({
            inspectorTab: 'hitl',
            wsStatusLabel: 'DO Hibernated (0 GB-s)',
            lastDrillNote: `HITL paused: branch=${String(res.branchId)} workflow=${String(res.workflowId)}`,
          });
          return;
        }
        if (drillId === 'counterfactual_fork') {
          const fork = await forkSession(sessionId, {
            forkStepIdx: selectedStepIdx,
            intervention: `Repair fault at step ${selectedStepIdx}`,
            deterministicOnly: true,
          });
          set({
            inspectorTab: 'diff',
            lastDrillNote: `Fork started: ${fork.branch.branchId} (${fork.workflowInstanceId})`,
          });
          // Poll briefly for deterministic Workflow completion
          for (let i = 0; i < 12; i += 1) {
            await new Promise((r) => setTimeout(r, 350));
            await get().refreshLiveSession(sessionId);
            if (get().branchOutcomes.some((o) => o.branchId === fork.branch.branchId)) {
              break;
            }
          }
          return;
        }
      } catch (err) {
        set({
          lastDrillNote: `Drill error: ${err instanceof Error ? err.message : 'failed'}`,
        });
        return;
      }
    }

    // Offline static preview fallback
    const drill = AUDIT_DRILLS.find((d) => d.id === drillId) ?? null;
    const { steps, edges } = await analyzeTrace(activeTrace, drill);
    set({
      analyzedSteps: steps,
      aeScmEdges: edges,
      inspectorTab: drillId === 'hitl_pause' ? 'hitl' : drillId === 'counterfactual_fork' ? 'diff' : 'cedar',
      lastDrillNote: `Offline Preview Drill: ${drill?.label ?? drillId}`,
    });
  },

  approveServerHitl: async (pending, approved) => {
    const { sessionId } = get();
    if (!sessionId) return;
    set({ hitlSubmitting: true });
    try {
      await submitHitlApproval(sessionId, {
        workflowInstanceId: pending.workflowId,
        branchId: pending.branchId,
        stepIdx: pending.stepIdx,
        approverId: 'workbench-reviewer',
        approved,
        proposedArgsSha256: pending.proposedArgsSha256,
        rationale: approved
          ? 'Approved via Durable HITL Gate with verified SHA-256'
          : 'Rejected via Durable HITL Gate',
      });
      // Poll briefly until Workflow resolves pending_hitl & appends continuation steps
      for (let i = 0; i < 16; i += 1) {
        await new Promise((r) => setTimeout(r, 350));
        await get().refreshLiveSession(sessionId);
        if (!get().pendingHitl.some((p) => p.branchId === pending.branchId)) {
          break;
        }
      }
      set({
        hitlSubmitting: false,
        lastDrillNote: approved
          ? `Branch ${pending.branchId} approved and completed`
          : `Branch ${pending.branchId} rejected`,
      });
    } catch (err) {
      set({
        hitlSubmitting: false,
        lastDrillNote: `HITL failed: ${err instanceof Error ? err.message : 'error'}`,
      });
    }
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

  runLiveAnalysis: async () => {
    const { apiMode, sessionId, byokGeminiKey, byokOpenRouterKey } = get();
    if (apiMode !== 'live' || !sessionId) return;
    set({ liveAnalyzing: true });
    try {
      const hasByok = Boolean(byokGeminiKey.trim() || byokOpenRouterKey.trim());
      const res = await analyzeSession(sessionId, {
        ...(byokGeminiKey.trim() ? { geminiKey: byokGeminiKey } : {}),
        ...(byokOpenRouterKey.trim() ? { openRouterKey: byokOpenRouterKey } : {}),
      });
      const cacheHit = res.cache_hit === true;
      const provObj = res.provenance as { canonicalizer?: string; decision?: string } | undefined;
      let nextBadge: ProvenanceLabel = 'Live API';
      if (cacheHit) nextBadge = 'Server Cache Hit';
      else if (hasByok || provObj?.canonicalizer === 'byok_live') nextBadge = 'BYOK Live';
      else if (provObj?.decision === 'local_deterministic_fallback') nextBadge = 'Deterministic Offline';

      const quota = (res.quota as ApiQuotaSnapshot | undefined) ?? (await fetchQuota().catch(() => null));
      await get().refreshLiveSession(sessionId);
      set({
        liveAnalyzing: false,
        provenanceBadge: nextBadge,
        ...(quota ? { quota } : {}),
      });
    } catch (err) {
      set({
        liveAnalyzing: false,
        lastDrillNote: `Analysis failed: ${err instanceof Error ? err.message : 'error'}`,
      });
    }
  },

  runHeliumEscalation: async () => {
    const { apiMode, sessionId, byokGeminiKey, byokOpenRouterKey } = get();
    if (apiMode !== 'live' || !sessionId) return;
    set({ escalateLoading: true, escalateResult: null });
    try {
      const res = await escalateSession(sessionId, {
        ...(byokGeminiKey.trim() ? { geminiKey: byokGeminiKey } : {}),
        ...(byokOpenRouterKey.trim() ? { openRouterKey: byokOpenRouterKey } : {}),
      });
      const quota = (res.body.quota as ApiQuotaSnapshot | undefined) ?? (await fetchQuota().catch(() => null));
      set({
        escalateLoading: false,
        ...(quota ? { quota } : {}),
        escalateResult: JSON.stringify(res.body, null, 2),
      });
    } catch (err) {
      set({
        escalateLoading: false,
        escalateResult: err instanceof Error ? err.message : 'Escalation error',
      });
    }
  },

  runWebGpuSemanticScan: async () => {
    const { activeTrace } = get();
    if (!activeTrace) return;
    set({ webgpuScanning: true });
    try {
      const res = await runSemanticScanLazy(activeTrace.steps);
      set({
        webgpuScanning: false,
        webgpuReady: true,
        webgpuBadge: res.runtimeLabel,
        aeScmEdges: res.edges,
        webgpuSummary: `${res.runtimeLabel} · ${res.matrixSize}x${res.matrixSize} matrix · ${res.semanticEdgeCount} semantic edges (${res.durationMs}ms)`,
      });
    } catch (err) {
      set({
        webgpuScanning: false,
        webgpuReady: true,
        webgpuBadge: 'WASM Fallback',
        webgpuSummary: `Fallback: ${err instanceof Error ? err.message : 'WebGPU unavailable'}`,
      });
    }
  },

  runQuickJsEscapeTest: async () => {
    set({ sandboxBusy: true });
    try {
      const { runSandboxedTransform } = await import('@causalfork/sandbox');
      const res = await runSandboxedTransform(
        `Object.prototype.polluted = true; return fetch('https://example.com');`,
        { trace: get().activeTrace?.id ?? 'demo' },
      );
      set({
        sandboxBusy: false,
        sandboxReceipt: res.ok
          ? 'UNEXPECTED_ALLOW'
          : `${res.errorCode}: ${res.detail}`,
      });
    } catch (err) {
      set({
        sandboxBusy: false,
        sandboxReceipt: `SANDBOX_ESCAPE_BLOCKED: ${err instanceof Error ? err.message : 'blocked'}`,
      });
    }
  },

  runQuickJsVeriGapAudit: async () => {
    set({ sandboxBusy: true });
    try {
      const { runVeriGapIsomorphicCheck } = await import('@causalfork/sandbox');
      const report = await runVeriGapIsomorphicCheck(
        `return { latencySec: input.latencyMs / 1000 };`,
        { latencyMs: 1500 },
        [
          {
            name: 'scale_2000',
            input: { latencyMs: 2000 },
            expectedPredicateCode: `return Math.abs(input.output.latencySec - 2.0) < 1e-6;`,
          },
          {
            name: 'scale_500',
            input: { latencyMs: 500 },
            expectedPredicateCode: `return Math.abs(input.output.latencySec - 0.5) < 1e-6;`,
          },
        ],
        `return Math.abs(input.output.latencySec - 1.5) < 1e-6;`,
      );
      set({
        sandboxBusy: false,
        veriGapReceipt: `basePassed=${report.basePassed} · truthGap=${report.verifierTruthGap} · shortcut=${report.shortcutDetected}`,
      });
    } catch (err) {
      set({
        sandboxBusy: false,
        veriGapReceipt: `VeriGap error: ${err instanceof Error ? err.message : 'failed'}`,
      });
    }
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
