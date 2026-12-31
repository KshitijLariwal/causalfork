import type {
  AeScmEdge,
  CedarAuthRequest,
  CedarDecision,
  DtmcStepScore,
  ModCueTriple,
  SchemaDriftStatus,
  TriageRankedStep,
} from '@causalfork/causal-core';

export interface CatalogEntry {
  id: string;
  dataset: 'whowhen_ag' | 'whowhen_hc' | 'trail_curated';
  title: string;
  step_count: number;
  ground_truth_agent: string;
  ground_truth_step: number;
  shard_file: string;
  featured_demo: boolean;
  source_provenance: string;
}

export interface RawTraceStep {
  stepIdx: number;
  agentId: string;
  kind: 'thought' | 'tool_call' | 'tool_result' | 'message' | 'error';
  content: string;
  toolName?: string;
}

export interface LoadedTrace {
  id: string;
  dataset: 'whowhen_ag' | 'whowhen_hc' | 'trail_curated';
  source_provenance: string;
  question_id: string;
  title: string;
  question: string;
  ground_truth: string;
  ground_truth_agent: string;
  ground_truth_step: number;
  mistake_reason: string;
  mistake_type: string | null;
  secondary_error_step?: number;
  step_count: number;
  featured_demo: boolean;
  steps: RawTraceStep[];
}

export interface AnalyzedStep {
  stepIdx: number;
  agentId: string;
  kind: RawTraceStep['kind'];
  content: string;
  toolName?: string;
  triple: ModCueTriple;
  dtmc: DtmcStepScore;
  triage: TriageRankedStep;
  schemaDriftStatus: SchemaDriftStatus;
  cedarRequest: CedarAuthRequest;
  cedarDecision: CedarDecision;
  proposedArgsSha256: string;
  isGroundTruth: boolean;
  isTopBlame: boolean;
}

export interface RoiConfig {
  p0: number;
  p1: number;
  k: number;
  monthlyRuns: number;
  costPerRun: number;
  mttrMinutes: number;
}

export type InspectorTab = 'diff' | 'cedar' | 'hitl' | 'eval';
export type MobileTab = 'timeline' | 'dag' | 'inspector' | 'eval';

export interface AuditDrillDefinition {
  id: string;
  label: string;
  owaspTag: string;
  summary: string;
  overrideContext: Partial<CedarAuthRequest['context']>;
  resourceGroup: 'readonly' | 'mutating';
}

export type { AeScmEdge };
