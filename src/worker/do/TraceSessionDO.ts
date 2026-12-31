import { DurableObject } from 'cloudflare:workers';
import {
  canonicalJsonStringify,
  detectSchemaDrift,
  sha256Hex,
  type BranchRecord,
  type BranchStatus,
  type CausalEdge,
  type IngestTracePayload,
  type TraceStep,
} from '@causalfork/causal-core';
import type { Env } from '../env.ts';

export interface EvaluatedToolStepMetadata {
  stepIdx: number;
  agentId: string;
  agentRole: string;
  toolName: string;
  toolGroup: 'readonly' | 'mutating';
  manifestSha256Verified: boolean;
  schemaDriftDetected: boolean;
  toolChangedMidSession: boolean;
  promptInjectionScore: number;
  delegatedScopeSubsetOfRequester: boolean;
  proposedArgsSha256: string;
  canonicalInput: string;
}

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonPrimitive[] | { [key: string]: JsonPrimitive };

export type SnapshotStep = Omit<TraceStep, 'toolArgs' | 'expectedArgsSchema'> & {
  toolArgs?: Record<string, JsonValue>;
};

export interface BranchOutcomeRecord {
  branchId: string;
  recoveryUplift: number;
  beforeScore: number;
  afterScore: number;
  provenance: string;
  model: string;
  completedAt: string;
}

export interface PendingHitlRecord {
  branchId: string;
  workflowId: string;
  stepIdx: number;
  proposedArgsJson: string;
  proposedArgsSha256: string;
  status: string;
  createdAt: string;
}

export interface SessionSnapshot {
  sessionId: string | null;
  source: string | null;
  title: string | null;
  branches: BranchRecord[];
  steps: SnapshotStep[];
  edges: CausalEdge[];
  manifestPins: Array<{ toolName: string; manifestSha256: string; firstSeenStepIdx: number; pinnedAt: string }>;
  analysisJson?: string | null;
  branchOutcomes?: BranchOutcomeRecord[];
  pendingHitl?: PendingHitlRecord[];
}

interface BranchRow {
  [key: string]: SqlStorageValue;
  branch_id: string;
  session_id: string;
  parent_branch_id: string | null;
  fork_step_idx: number;
  intervention: string;
  pitr_bookmark: string | null;
  status: string;
  workflow_instance_id: string | null;
  created_at: string;
  updated_at: string;
}

interface StepRow {
  [key: string]: SqlStorageValue;
  branch_id: string;
  step_idx: number;
  agent_id: string;
  agent_role: string;
  kind: string;
  content: string;
  tool_name: string | null;
  tool_group: string | null;
  tool_args_json: string | null;
  manifest_sha256: string | null;
  manifest_sha256_verified: number | null;
  prompt_injection_score: number | null;
  delegated_scope_subset_of_requester: number | null;
  timestamp: string | null;
}

interface EdgeRow {
  [key: string]: SqlStorageValue;
  edge_id: string;
  branch_id: string;
  source_step_idx: number;
  target_step_idx: number;
  relation: string;
  weight: number | null;
}

interface ManifestPinRow {
  [key: string]: SqlStorageValue;
  tool_name: string;
  manifest_sha256: string;
  first_seen_step_idx: number;
  pinned_at: string;
}

interface MetaRow {
  [key: string]: SqlStorageValue;
  key: string;
  value: string;
}

/**
 * SQLite-backed Durable Object managing one trace session, its causal branches,
 * PITR bookmarks, mid-session tool manifest pins (OWASP ASI04), FTS5 search,
 * and hibernatable WebSocket subscribers (zero setInterval timers).
 */
export class TraceSessionDO extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;

    ctx.blockConcurrencyWhile(async () => {
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
      this.initSchema();
    });
  }

  private initSchema(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS session_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS branches (
        branch_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        parent_branch_id TEXT,
        fork_step_idx INTEGER NOT NULL,
        intervention TEXT NOT NULL,
        pitr_bookmark TEXT,
        status TEXT NOT NULL,
        workflow_instance_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS trace_steps (
        branch_id TEXT NOT NULL,
        step_idx INTEGER NOT NULL,
        agent_id TEXT NOT NULL,
        agent_role TEXT NOT NULL,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        tool_name TEXT,
        tool_group TEXT,
        tool_args_json TEXT,
        manifest_sha256 TEXT,
        manifest_sha256_verified INTEGER,
        prompt_injection_score INTEGER,
        delegated_scope_subset_of_requester INTEGER,
        timestamp TEXT,
        PRIMARY KEY (branch_id, step_idx)
      );

      CREATE TABLE IF NOT EXISTS causal_edges (
        edge_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        source_step_idx INTEGER NOT NULL,
        target_step_idx INTEGER NOT NULL,
        relation TEXT NOT NULL,
        weight REAL,
        PRIMARY KEY (branch_id, edge_id)
      );

      CREATE TABLE IF NOT EXISTS manifest_pins (
        tool_name TEXT PRIMARY KEY,
        manifest_sha256 TEXT NOT NULL,
        first_seen_step_idx INTEGER NOT NULL,
        pinned_at TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS trace_steps_fts USING fts5(
        branch_id UNINDEXED,
        step_idx UNINDEXED,
        agent_id,
        tool_name,
        content
      );

      CREATE TABLE IF NOT EXISTS branch_outcomes (
        branch_id TEXT PRIMARY KEY,
        recovery_uplift REAL NOT NULL,
        before_score REAL NOT NULL,
        after_score REAL NOT NULL,
        provenance TEXT NOT NULL,
        model TEXT NOT NULL,
        completed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pending_hitl (
        branch_id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        step_idx INTEGER NOT NULL,
        proposed_args_json TEXT NOT NULL,
        proposed_args_sha256 TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  private async captureBookmark(fallbackLabel: string): Promise<string> {
    const storageWithPitr = this.ctx.storage as DurableObjectStorage & {
      getCurrentBookmark?: () => Promise<string>;
    };
    if (typeof storageWithPitr.getCurrentBookmark === 'function') {
      try {
        return await storageWithPitr.getCurrentBookmark();
      } catch {
        return `local-fallback:${fallbackLabel}:${Date.now()}`;
      }
    }
    return `local-fallback:${fallbackLabel}:${Date.now()}`;
  }

  private broadcast(payload: Record<string, unknown>): void {
    const encoded = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(encoded);
      } catch {
        // Ignore stale hibernated sockets; runtime cleans them on close.
      }
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const upgrade = request.headers.get('upgrade');
    if (upgrade && upgrade.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response(JSON.stringify({ error: 'WebSocket upgrade required' }), {
      status: 426,
      headers: { 'content-type': 'application/json' },
    });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') {
      return;
    }
    try {
      const parsed = JSON.parse(message) as { type?: string; query?: string; branchId?: string };
      if (parsed.type === 'search' && typeof parsed.query === 'string') {
        const matches = await this.searchSteps(parsed.query, parsed.branchId);
        ws.send(JSON.stringify({ type: 'search_results', matches }));
      }
    } catch {
      ws.send(JSON.stringify({ type: 'error', message: 'Invalid WebSocket message format' }));
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }

  async pinOrVerifyManifest(
    toolName: string,
    manifestSha256: string,
    stepIdx: number,
  ): Promise<{ changed: boolean; pinnedSha256: string }> {
    const existing = this.sql
      .exec<ManifestPinRow>(
        'SELECT tool_name, manifest_sha256, first_seen_step_idx, pinned_at FROM manifest_pins WHERE tool_name = ?1',
        toolName,
      )
      .toArray();

    if (existing.length === 0) {
      this.sql.exec(
        'INSERT INTO manifest_pins (tool_name, manifest_sha256, first_seen_step_idx, pinned_at) VALUES (?1, ?2, ?3, ?4)',
        toolName,
        manifestSha256,
        stepIdx,
        new Date().toISOString(),
      );
      return { changed: false, pinnedSha256: manifestSha256 };
    }

    const pinned = existing[0]!.manifest_sha256;
    return { changed: pinned !== manifestSha256, pinnedSha256: pinned };
  }

  private insertStep(branchId: string, step: TraceStep): void {
    this.sql.exec(
      `INSERT OR REPLACE INTO trace_steps (
        branch_id, step_idx, agent_id, agent_role, kind, content,
        tool_name, tool_group, tool_args_json, manifest_sha256,
        manifest_sha256_verified, prompt_injection_score,
        delegated_scope_subset_of_requester, timestamp
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
      branchId,
      step.stepIdx,
      step.agentId,
      step.agentRole,
      step.kind,
      step.content,
      step.toolName ?? null,
      step.toolGroup ?? null,
      step.toolArgs ? canonicalJsonStringify(step.toolArgs) : null,
      step.manifestSha256 ?? null,
      step.manifestSha256Verified === undefined ? null : step.manifestSha256Verified ? 1 : 0,
      step.promptInjectionScore ?? null,
      step.delegatedScopeSubsetOfRequester === undefined
        ? null
        : step.delegatedScopeSubsetOfRequester
          ? 1
          : 0,
      step.timestamp ?? null,
    );

    this.sql.exec(
      'DELETE FROM trace_steps_fts WHERE branch_id = ?1 AND step_idx = ?2',
      branchId,
      step.stepIdx,
    );
    this.sql.exec(
      'INSERT INTO trace_steps_fts (branch_id, step_idx, agent_id, tool_name, content) VALUES (?1, ?2, ?3, ?4, ?5)',
      branchId,
      step.stepIdx,
      step.agentId,
      step.toolName ?? '',
      step.content,
    );
  }

  async initializeSession(payload: IngestTracePayload): Promise<{
    branch: BranchRecord;
    evaluatedToolSteps: EvaluatedToolStepMetadata[];
  }> {
    const now = new Date().toISOString();
    const bookmark = await this.captureBookmark(`${payload.sessionId}:main`);

    this.sql.exec(
      'INSERT OR REPLACE INTO session_meta (key, value) VALUES (?1, ?2)',
      'session_id',
      payload.sessionId,
    );
    this.sql.exec(
      'INSERT OR REPLACE INTO session_meta (key, value) VALUES (?1, ?2)',
      'source',
      payload.source,
    );
    this.sql.exec(
      'INSERT OR REPLACE INTO session_meta (key, value) VALUES (?1, ?2)',
      'title',
      payload.title,
    );

    this.sql.exec(
      `INSERT OR REPLACE INTO branches (
        branch_id, session_id, parent_branch_id, fork_step_idx,
        intervention, pitr_bookmark, status, workflow_instance_id,
        created_at, updated_at
      ) VALUES (?1, ?2, NULL, 0, 'baseline', ?3, 'active', NULL, ?4, ?5)`,
      'main',
      payload.sessionId,
      bookmark,
      now,
      now,
    );

    const evaluatedToolSteps: EvaluatedToolStepMetadata[] = [];

    for (const step of payload.steps) {
      const normalizedStep: TraceStep = { ...step, branchId: 'main' };
      this.insertStep('main', normalizedStep);

      if (step.kind === 'tool_call' && step.toolName) {
        let toolChangedMidSession = false;
        if (step.manifestSha256) {
          const pin = await this.pinOrVerifyManifest(
            step.toolName,
            step.manifestSha256,
            step.stepIdx,
          );
          toolChangedMidSession = pin.changed;
        }

        const driftStatus = detectSchemaDrift(step.expectedArgsSchema, step.toolArgs);
        const schemaDriftDetected = driftStatus === 'drift_breaking';
        const argsCanonical = canonicalJsonStringify(step.toolArgs ?? {});
        const proposedArgsSha256 = await sha256Hex(argsCanonical);

        evaluatedToolSteps.push({
          stepIdx: step.stepIdx,
          agentId: step.agentId,
          agentRole: step.agentRole,
          toolName: step.toolName,
          toolGroup: step.toolGroup ?? 'readonly',
          manifestSha256Verified: step.manifestSha256Verified ?? Boolean(step.manifestSha256),
          schemaDriftDetected,
          toolChangedMidSession,
          promptInjectionScore: step.promptInjectionScore ?? 0,
          delegatedScopeSubsetOfRequester: step.delegatedScopeSubsetOfRequester ?? true,
          proposedArgsSha256,
          canonicalInput: canonicalJsonStringify({
            sessionId: payload.sessionId,
            branchId: 'main',
            stepIdx: step.stepIdx,
            toolName: step.toolName,
            manifestSha256: step.manifestSha256 ?? null,
            toolChangedMidSession,
            schemaDriftDetected,
            proposedArgsSha256,
          }),
        });
      }
    }

    for (const edge of payload.edges ?? []) {
      this.sql.exec(
        `INSERT OR REPLACE INTO causal_edges (
          edge_id, branch_id, source_step_idx, target_step_idx, relation, weight
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
        edge.edgeId,
        'main',
        edge.sourceStepIdx,
        edge.targetStepIdx,
        edge.relation,
        edge.weight ?? null,
      );
    }

    const branch: BranchRecord = {
      branchId: 'main',
      sessionId: payload.sessionId,
      parentBranchId: null,
      forkStepIdx: 0,
      intervention: 'baseline',
      pitrBookmark: bookmark,
      status: 'active',
      workflowInstanceId: null,
      createdAt: now,
      updatedAt: now,
    };

    this.broadcast({ type: 'session_initialized', sessionId: payload.sessionId, branch });
    return { branch, evaluatedToolSteps };
  }

  async createBranch(params: {
    sessionId: string;
    branchId: string;
    parentBranchId?: string;
    forkStepIdx: number;
    intervention: string;
    workflowInstanceId?: string | null;
  }): Promise<BranchRecord> {
    const parentId = params.parentBranchId ?? 'main';
    const now = new Date().toISOString();
    const bookmark = await this.captureBookmark(`${params.sessionId}:${params.branchId}`);

    this.sql.exec(
      `INSERT INTO branches (
        branch_id, session_id, parent_branch_id, fork_step_idx,
        intervention, pitr_bookmark, status, workflow_instance_id,
        created_at, updated_at
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'active', ?7, ?8, ?9)`,
      params.branchId,
      params.sessionId,
      parentId,
      params.forkStepIdx,
      params.intervention,
      bookmark,
      params.workflowInstanceId ?? null,
      now,
      now,
    );

    const parentSteps = this.sql
      .exec<StepRow>(
        'SELECT * FROM trace_steps WHERE branch_id = ?1 AND step_idx <= ?2 ORDER BY step_idx ASC',
        parentId,
        params.forkStepIdx,
      )
      .toArray();

    for (const row of parentSteps) {
      this.insertStep(params.branchId, this.rowToStep(row, params.branchId));
    }

    const parentEdges = this.sql
      .exec<EdgeRow>(
        `SELECT * FROM causal_edges
         WHERE branch_id = ?1 AND source_step_idx <= ?2 AND target_step_idx <= ?2`,
        parentId,
        params.forkStepIdx,
      )
      .toArray();

    for (const edge of parentEdges) {
      this.sql.exec(
        `INSERT OR REPLACE INTO causal_edges (
          edge_id, branch_id, source_step_idx, target_step_idx, relation, weight
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
        edge.edge_id,
        params.branchId,
        edge.source_step_idx,
        edge.target_step_idx,
        edge.relation,
        edge.weight,
      );
    }

    const branch: BranchRecord = {
      branchId: params.branchId,
      sessionId: params.sessionId,
      parentBranchId: parentId,
      forkStepIdx: params.forkStepIdx,
      intervention: params.intervention,
      pitrBookmark: bookmark,
      status: 'active',
      workflowInstanceId: params.workflowInstanceId ?? null,
      createdAt: now,
      updatedAt: now,
    };

    this.broadcast({ type: 'branch_created', branch });
    return branch;
  }

  async updateBranchStatus(
    branchId: string,
    status: BranchStatus,
    workflowInstanceId?: string | null,
  ): Promise<void> {
    const now = new Date().toISOString();
    if (workflowInstanceId !== undefined) {
      this.sql.exec(
        'UPDATE branches SET status = ?1, workflow_instance_id = ?2, updated_at = ?3 WHERE branch_id = ?4',
        status,
        workflowInstanceId,
        now,
        branchId,
      );
    } else {
      this.sql.exec(
        'UPDATE branches SET status = ?1, updated_at = ?2 WHERE branch_id = ?3',
        status,
        now,
        branchId,
      );
    }
    this.broadcast({ type: 'branch_status', branchId, status, updatedAt: now });
  }

  async appendCounterfactualStep(branchId: string, step: TraceStep): Promise<void> {
    this.insertStep(branchId, { ...step, branchId });
    const now = new Date().toISOString();
    this.sql.exec('UPDATE branches SET updated_at = ?1 WHERE branch_id = ?2', now, branchId);
    this.broadcast({ type: 'step_appended', branchId, stepIdx: step.stepIdx });
  }

  /**
   * Persists the latest causal analysis summary and replaces main-branch causal_edges
   * with newly computed AE-SCM edges, broadcasting `analysis_updated` to hibernating WS clients.
   */
  async saveAnalysis(
    analysisJson: string,
    edges: readonly CausalEdge[],
    summary: { provenance: string; cache_hit: boolean; topStepIdx: number | null },
  ): Promise<void> {
    this.sql.exec(
      'INSERT OR REPLACE INTO session_meta (key, value) VALUES (?1, ?2)',
      'latest_analysis_json',
      analysisJson,
    );
    this.sql.exec("DELETE FROM causal_edges WHERE branch_id = 'main'");
    for (const edge of edges) {
      this.sql.exec(
        `INSERT OR REPLACE INTO causal_edges (
          edge_id, branch_id, source_step_idx, target_step_idx, relation, weight
        ) VALUES (?1, 'main', ?2, ?3, ?4, ?5)`,
        edge.edgeId,
        edge.sourceStepIdx,
        edge.targetStepIdx,
        edge.relation,
        edge.weight ?? null,
      );
    }
    this.broadcast({
      type: 'analysis_updated',
      provenance: summary.provenance,
      cache_hit: summary.cache_hit,
      topStepIdx: summary.topStepIdx,
      edgeCount: edges.length,
    });
  }

  /**
   * Stores the counterfactual recovery_uplift score for a completed branch and
   * broadcasts `branch_completed` to hibernating WebSocket subscribers.
   */
  async saveBranchOutcome(outcome: BranchOutcomeRecord): Promise<void> {
    this.sql.exec(
      `INSERT OR REPLACE INTO branch_outcomes (
        branch_id, recovery_uplift, before_score, after_score,
        provenance, model, completed_at
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      outcome.branchId,
      outcome.recoveryUplift,
      outcome.beforeScore,
      outcome.afterScore,
      outcome.provenance,
      outcome.model,
      outcome.completedAt,
    );
    this.broadcast({ type: 'branch_completed', ...outcome });
  }

  async savePendingHitl(record: PendingHitlRecord): Promise<void> {
    this.sql.exec(
      `INSERT OR REPLACE INTO pending_hitl (
        branch_id, workflow_id, step_idx, proposed_args_json,
        proposed_args_sha256, status, created_at
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      record.branchId,
      record.workflowId,
      record.stepIdx,
      record.proposedArgsJson,
      record.proposedArgsSha256,
      record.status,
      record.createdAt,
    );
    this.broadcast({ type: 'hitl_pending', ...record });
  }

  async clearPendingHitl(branchId: string): Promise<void> {
    this.sql.exec('DELETE FROM pending_hitl WHERE branch_id = ?1', branchId);
    this.broadcast({ type: 'hitl_resolved', branchId });
  }

  async appendStepDirect(branchId: string, step: TraceStep): Promise<void> {
    this.insertStep(branchId, { ...step, branchId });
    this.broadcast({ type: 'step_appended', branchId, stepIdx: step.stepIdx });
  }

  /**
   * Rewinds mutable branch workspace state back to fork_step_idx and records
   * the PITR bookmark metadata. Never touches D1 META_DB.policy_audit_log (OWASP ASI10).
   */
  async rollbackBranch(branchId: string): Promise<{
    branchId: string;
    forkStepIdx: number;
    pitrBookmark: string | null;
    removedStepCount: number;
    status: BranchStatus;
  }> {
    const rows = this.sql
      .exec<BranchRow>('SELECT * FROM branches WHERE branch_id = ?1', branchId)
      .toArray();
    if (rows.length === 0) {
      throw new Error(`Branch not found: ${branchId}`);
    }
    const branch = rows[0]!;
    const forkIdx = branch.fork_step_idx;

    const toRemove = this.sql
      .exec<{ count: number }>(
        'SELECT COUNT(*) as count FROM trace_steps WHERE branch_id = ?1 AND step_idx > ?2',
        branchId,
        forkIdx,
      )
      .one();

    this.sql.exec(
      'DELETE FROM trace_steps WHERE branch_id = ?1 AND step_idx > ?2',
      branchId,
      forkIdx,
    );
    this.sql.exec(
      'DELETE FROM trace_steps_fts WHERE branch_id = ?1 AND step_idx > ?2',
      branchId,
      forkIdx,
    );
    this.sql.exec(
      'DELETE FROM causal_edges WHERE branch_id = ?1 AND (source_step_idx > ?2 OR target_step_idx > ?2)',
      branchId,
      forkIdx,
    );

    const now = new Date().toISOString();
    this.sql.exec(
      "UPDATE branches SET status = 'rolled_back', updated_at = ?1 WHERE branch_id = ?2",
      now,
      branchId,
    );

    const result = {
      branchId,
      forkStepIdx: forkIdx,
      pitrBookmark: branch.pitr_bookmark,
      removedStepCount: Number(toRemove.count ?? 0),
      status: 'rolled_back' as const,
    };
    this.broadcast({ type: 'branch_rolled_back', ...result });
    return result;
  }

  async searchSteps(
    query: string,
    branchId?: string,
  ): Promise<Array<{ branchId: string; stepIdx: number; agentId: string; toolName: string; content: string }>> {
    const trimmed = query.trim();
    if (!trimmed) {
      return [];
    }
    // Wrap query terms safely as FTS5 prefix/phrase match tokens without raw syntax injection.
    const safeQuery = trimmed
      .split(/\s+/)
      .map((term) => `"${term.replace(/"/g, '""')}"`)
      .join(' ');

    const rows = branchId
      ? this.sql
          .exec<{
            [key: string]: SqlStorageValue;
            branch_id: string;
            step_idx: number;
            agent_id: string;
            tool_name: string;
            content: string;
          }>(
            `SELECT branch_id, step_idx, agent_id, tool_name, content
             FROM trace_steps_fts
             WHERE trace_steps_fts MATCH ?1 AND branch_id = ?2
             LIMIT 25`,
            safeQuery,
            branchId,
          )
          .toArray()
      : this.sql
          .exec<{
            [key: string]: SqlStorageValue;
            branch_id: string;
            step_idx: number;
            agent_id: string;
            tool_name: string;
            content: string;
          }>(
            `SELECT branch_id, step_idx, agent_id, tool_name, content
             FROM trace_steps_fts
             WHERE trace_steps_fts MATCH ?1
             LIMIT 25`,
            safeQuery,
          )
          .toArray();

    return rows.map((r) => ({
      branchId: r.branch_id,
      stepIdx: Number(r.step_idx),
      agentId: r.agent_id,
      toolName: r.tool_name,
      content: r.content,
    }));
  }

  async getSessionSnapshot(fallbackSessionId: string): Promise<SessionSnapshot> {
    const metaRows = this.sql.exec<MetaRow>('SELECT key, value FROM session_meta').toArray();
    const meta = new Map<string, string>();
    for (const r of metaRows) {
      meta.set(r.key, r.value);
    }

    const branchRows = this.sql
      .exec<BranchRow>('SELECT * FROM branches ORDER BY created_at ASC, branch_id ASC')
      .toArray();
    const stepRows = this.sql
      .exec<StepRow>('SELECT * FROM trace_steps ORDER BY branch_id ASC, step_idx ASC')
      .toArray();
    const edgeRows = this.sql
      .exec<EdgeRow>('SELECT * FROM causal_edges ORDER BY branch_id ASC, edge_id ASC')
      .toArray();
    const pinRows = this.sql
      .exec<ManifestPinRow>('SELECT * FROM manifest_pins ORDER BY tool_name ASC')
      .toArray();
    const outcomeRows = this.sql
      .exec<{
        [key: string]: SqlStorageValue;
        branch_id: string;
        recovery_uplift: number;
        before_score: number;
        after_score: number;
        provenance: string;
        model: string;
        completed_at: string;
      }>('SELECT * FROM branch_outcomes ORDER BY completed_at ASC')
      .toArray();
    const pendingRows = this.sql
      .exec<{
        [key: string]: SqlStorageValue;
        branch_id: string;
        workflow_id: string;
        step_idx: number;
        proposed_args_json: string;
        proposed_args_sha256: string;
        status: string;
        created_at: string;
      }>('SELECT * FROM pending_hitl ORDER BY created_at DESC')
      .toArray();

    return {
      sessionId: meta.get('session_id') ?? fallbackSessionId,
      source: meta.get('source') ?? null,
      title: meta.get('title') ?? null,
      branches: branchRows.map((b) => ({
        branchId: b.branch_id,
        sessionId: b.session_id,
        parentBranchId: b.parent_branch_id,
        forkStepIdx: Number(b.fork_step_idx),
        intervention: b.intervention,
        pitrBookmark: b.pitr_bookmark,
        status: b.status as BranchStatus,
        workflowInstanceId: b.workflow_instance_id,
        createdAt: b.created_at,
        updatedAt: b.updated_at,
      })),
      steps: stepRows.map((s) => this.rowToStep(s, s.branch_id)),
      edges: edgeRows.map((e) => ({
        edgeId: e.edge_id,
        branchId: e.branch_id,
        sourceStepIdx: Number(e.source_step_idx),
        targetStepIdx: Number(e.target_step_idx),
        relation: e.relation as CausalEdge['relation'],
        ...(e.weight !== null ? { weight: Number(e.weight) } : {}),
      })),
      manifestPins: pinRows.map((p) => ({
        toolName: p.tool_name,
        manifestSha256: p.manifest_sha256,
        firstSeenStepIdx: Number(p.first_seen_step_idx),
        pinnedAt: p.pinned_at,
      })),
      analysisJson: meta.get('latest_analysis_json') ?? null,
      branchOutcomes: outcomeRows.map((o) => ({
        branchId: o.branch_id,
        recoveryUplift: Number(o.recovery_uplift),
        beforeScore: Number(o.before_score),
        afterScore: Number(o.after_score),
        provenance: o.provenance,
        model: o.model,
        completedAt: o.completed_at,
      })),
      pendingHitl: pendingRows.map((p) => ({
        branchId: p.branch_id,
        workflowId: p.workflow_id,
        stepIdx: Number(p.step_idx),
        proposedArgsJson: p.proposed_args_json,
        proposedArgsSha256: p.proposed_args_sha256,
        status: p.status,
        createdAt: p.created_at,
      })),
    };
  }

  private rowToStep(row: StepRow, branchId: string): SnapshotStep {
    const step: SnapshotStep = {
      stepIdx: Number(row.step_idx),
      branchId,
      agentId: row.agent_id,
      agentRole: row.agent_role,
      kind: row.kind as TraceStep['kind'],
      content: row.content,
    };
    if (row.tool_name !== null) step.toolName = row.tool_name;
    if (row.tool_group !== null) step.toolGroup = row.tool_group as 'readonly' | 'mutating';
    if (row.tool_args_json !== null) {
      step.toolArgs = JSON.parse(row.tool_args_json) as Record<string, JsonValue>;
    }
    if (row.manifest_sha256 !== null) step.manifestSha256 = row.manifest_sha256;
    if (row.manifest_sha256_verified !== null) {
      step.manifestSha256Verified = row.manifest_sha256_verified === 1;
    }
    if (row.prompt_injection_score !== null) {
      step.promptInjectionScore = Number(row.prompt_injection_score);
    }
    if (row.delegated_scope_subset_of_requester !== null) {
      step.delegatedScopeSubsetOfRequester = row.delegated_scope_subset_of_requester === 1;
    }
    if (row.timestamp !== null) step.timestamp = row.timestamp;
    return step;
  }
}
