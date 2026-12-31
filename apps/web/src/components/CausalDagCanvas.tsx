import dagre from '@dagrejs/dagre';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useEffect, useMemo, useState } from 'react';
import { useDebuggerStore } from '../store/useDebuggerStore.ts';
import type { AeScmEdge, AnalyzedStep } from '../types.ts';
import { TelemetryDrawer } from './TelemetryDrawer.tsx';

const NODE_WIDTH = 240;
const NODE_HEIGHT = 84;

const EDGE_COLOR_MAP: Record<AeScmEdge['type'], string> = {
  data_lineage: '#06B6D4',
  schema_cascade: '#F43F5E',
  delegation: '#94A3B8',
  semantic_webgpu: '#F59E0B',
};

interface CausalNodeData extends Record<string, unknown> {
  step: AnalyzedStep;
  selected: boolean;
}

function CausalStepNode({ data }: NodeProps<Node<CausalNodeData>>) {
  const { step, selected } = data;
  const isForbid = step.cedarDecision.decision === 'forbid';
  const isCritical = step.isGroundTruth || step.triage.severity >= 0.6;

  const borderClass = selected
    ? 'border-[#06B6D4] ring-1 ring-[#06B6D4]/60'
    : isForbid || isCritical
      ? 'border-rose-500/70'
      : 'border-[#1E293B]';

  return (
    <div
      style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
      className={`rounded-md bg-[#111827] border px-2.5 py-2 flex flex-col justify-between overflow-hidden ${borderClass}`}
    >
      <Handle type="target" position={Position.Top} className="!bg-[#06B6D4] !w-2 !h-2 !border-0" />

      <div className="flex items-center justify-between gap-1.5 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-mono text-[11px] font-semibold text-[#06B6D4] shrink-0">
            S{step.stepIdx}
          </span>
          <span className="text-xs font-medium text-[#F8FAFC] truncate">{step.agentId}</span>
        </div>
        <span
          className={`font-mono text-[9px] uppercase px-1.5 py-0.5 rounded border shrink-0 ${
            isForbid
              ? 'border-rose-500/50 bg-rose-500/15 text-rose-300'
              : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
          }`}
        >
          {isForbid ? 'forbid' : 'permit'}
        </span>
      </div>

      <div className="text-[10px] font-mono text-[#94A3B8] truncate">
        {step.toolName ? `tool:${step.toolName}` : `${step.triple.action}:${step.triple.state}`}
      </div>

      <div className="flex items-center justify-between text-[10px] font-mono">
        <span className="text-[#94A3B8]">
          sev <span className="text-[#F8FAFC]">{step.triage.severity.toFixed(2)}</span> · p{' '}
          <span className="text-[#F8FAFC]">{step.triage.suspicionProb.toFixed(2)}</span>
        </span>
        {step.isGroundTruth ? (
          <span className="text-rose-300">GT</span>
        ) : (
          <span className="text-[#94A3B8]">{step.triage.epistemic_verdict}</span>
        )}
      </div>

      <Handle type="source" position={Position.Bottom} className="!bg-[#06B6D4] !w-2 !h-2 !border-0" />
    </div>
  );
}

const NODE_TYPES = { causalStep: CausalStepNode };

function buildDagreLayout(
  steps: readonly AnalyzedStep[],
  edges: readonly AeScmEdge[],
  selectedStepIdx: number,
): { nodes: Node<CausalNodeData>[]; rfEdges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'TB', nodesep: 40, ranksep: 64, marginx: 24, marginy: 24 });

  for (const s of steps) {
    g.setNode(String(s.stepIdx), { width: NODE_WIDTH, height: NODE_HEIGHT });
  }

  // Ensure connected vertical backbone even when edges are sparse.
  const usedPairs = new Set<string>();
  const rfEdges: Edge[] = [];

  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i]!;
    const pairKey = `${e.sourceStepIdx}->${e.targetStepIdx}`;
    if (!usedPairs.has(pairKey)) {
      g.setEdge(String(e.sourceStepIdx), String(e.targetStepIdx));
      usedPairs.add(pairKey);
    }
    rfEdges.push({
      id: `e-${i}-${e.sourceStepIdx}-${e.targetStepIdx}-${e.type}`,
      source: String(e.sourceStepIdx),
      target: String(e.targetStepIdx),
      type: 'smoothstep',
      animated: false,
      style: {
        stroke: EDGE_COLOR_MAP[e.type],
        strokeWidth: e.type === 'schema_cascade' ? 2 : 1.4,
        strokeDasharray: e.type === 'semantic_webgpu' ? '5 4' : undefined,
      },
    });
  }

  for (let i = 1; i < steps.length; i += 1) {
    const src = steps[i - 1]!.stepIdx;
    const tgt = steps[i]!.stepIdx;
    const key = `${src}->${tgt}`;
    if (!usedPairs.has(key)) {
      g.setEdge(String(src), String(tgt));
      usedPairs.add(key);
      rfEdges.push({
        id: `seq-${src}-${tgt}`,
        source: String(src),
        target: String(tgt),
        type: 'smoothstep',
        animated: false,
        style: { stroke: '#334155', strokeWidth: 1.2 },
      });
    }
  }

  dagre.layout(g);

  const nodes: Node<CausalNodeData>[] = steps.map((s) => {
    const pos = g.node(String(s.stepIdx)) as { x: number; y: number };
    return {
      id: String(s.stepIdx),
      type: 'causalStep',
      position: { x: pos.x - NODE_WIDTH / 2, y: pos.y - NODE_HEIGHT / 2 },
      data: { step: s, selected: s.stepIdx === selectedStepIdx },
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    };
  });

  return { nodes, rfEdges };
}

function DagInner() {
  const {
    activeTrace,
    analyzedSteps,
    aeScmEdges,
    selectedStepIdx,
    setSelectedStepIdx,
    telemetryOpen,
    webgpuReady,
    webgpuBadge,
  } = useDebuggerStore();
  const { fitView } = useReactFlow();
  const [dagReady, setDagReady] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(
    typeof window !== 'undefined' ? window.innerWidth : 1440,
  );

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const { nodes, rfEdges } = useMemo(
    () => buildDagreLayout(analyzedSteps, aeScmEdges, selectedStepIdx),
    [analyzedSteps, aeScmEdges, selectedStepIdx],
  );

  useEffect(() => {
    if (nodes.length === 0) {
      setDagReady(false);
      return;
    }
    setDagReady(false);
    const raf = requestAnimationFrame(() => {
      void fitView({ padding: 0.18, duration: 0 }).then(() => {
        setDagReady(true);
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [activeTrace?.id, nodes.length, fitView, viewportWidth]);

  const showMinimap = viewportWidth >= 1360;

  return (
    <div
      data-testid="dag-canvas"
      data-dag-ready={dagReady ? '1' : '0'}
      data-webgpu-ready={webgpuReady ? '1' : '0'}
      className="relative h-full w-full min-w-0 min-h-0 bg-[#0B1120] overflow-hidden"
    >
      {/* Compact Edge Legend HUD (top-left safe area) */}
      <div className="pointer-events-none absolute top-2 left-2 z-10 flex items-center gap-2 flex-wrap px-2 py-1 rounded bg-[#111827]/90 border border-[#1E293B] text-[10px] font-mono text-[#94A3B8]">
        <span className="inline-flex items-center gap-1">
          <span className="w-2 h-0.5 bg-[#06B6D4] inline-block" /> data_lineage
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="w-2 h-0.5 bg-[#F43F5E] inline-block" /> schema_cascade
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="w-2 h-0.5 bg-[#94A3B8] inline-block" /> delegation
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="w-2 h-0.5 bg-[#F59E0B] inline-block" /> semantic
        </span>
        {webgpuBadge && (
          <span
            data-testid="webgpu-runtime-badge"
            className="text-[#06B6D4] border-l border-[#1E293B] pl-2"
          >
            {webgpuBadge}
          </span>
        )}
      </div>

      <ReactFlow
        nodes={nodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        onNodeClick={(_evt, node) => setSelectedStepIdx(Number(node.id))}
        nodesDraggable={false}
        nodesConnectable={false}
        minZoom={0.2}
        maxZoom={1.5}
        fitView
        fitViewOptions={{ padding: 0.18 }}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#1E293B" />
        <Controls showInteractive={false} position="bottom-left" />
        {showMinimap && (
          <MiniMap
            position="bottom-right"
            pannable
            zoomable
            nodeColor={(n) => {
              const d = n.data as CausalNodeData | undefined;
              if (d?.step.isGroundTruth) return '#F43F5E';
              if (d?.step.cedarDecision.decision === 'forbid') return '#F59E0B';
              return '#06B6D4';
            }}
            maskColor="rgba(11, 17, 32, 0.75)"
            style={{ backgroundColor: '#111827', border: '1px solid #1E293B' }}
          />
        )}
      </ReactFlow>

      {telemetryOpen && <TelemetryDrawer />}
    </div>
  );
}

export function CausalDagCanvas() {
  return (
    <ReactFlowProvider>
      <DagInner />
    </ReactFlowProvider>
  );
}
