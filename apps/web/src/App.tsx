import { Activity, BarChart3, GitBranch, ListOrdered } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { ByokModal } from './components/ByokModal.tsx';
import { CausalDagCanvas } from './components/CausalDagCanvas.tsx';
import { EvalRoiTab, InspectorPane } from './components/InspectorPane.tsx';
import { TimelinePane } from './components/TimelinePane.tsx';
import { TopBar } from './components/TopBar.tsx';
import { useDebuggerStore } from './store/useDebuggerStore.ts';
import type { MobileTab } from './types.ts';

type LayoutMode = 'desktop' | 'laptop' | 'tablet' | 'mobile';

function computeLayoutMode(width: number): LayoutMode {
  if (width >= 1360) return 'desktop';
  if (width >= 1024) return 'laptop';
  if (width >= 768) return 'tablet';
  return 'mobile';
}

const MOBILE_TABS: Array<{ id: MobileTab; label: string; icon: typeof ListOrdered }> = [
  { id: 'timeline', label: 'Timeline', icon: ListOrdered },
  { id: 'dag', label: 'DAG', icon: GitBranch },
  { id: 'inspector', label: 'Inspector', icon: Activity },
  { id: 'eval', label: 'Evals/ROI', icon: BarChart3 },
];

export function App() {
  const { loading, error, activeTrace, mobileTab, setMobileTab, initFromUrl } =
    useDebuggerStore();
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(() =>
    computeLayoutMode(typeof window !== 'undefined' ? window.innerWidth : 1440),
  );

  useEffect(() => {
    void initFromUrl();
  }, [initFromUrl]);

  useEffect(() => {
    const onResize = () => setLayoutMode(computeLayoutMode(window.innerWidth));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  if (error) {
    return (
      <div className="h-screen w-screen bg-[#0B1120] text-[#F8FAFC] flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-[#111827] border border-rose-500/50 rounded-md p-4 font-mono text-xs">
          <div className="text-rose-300 font-semibold mb-1">Failed to load baseline trace</div>
          <div className="text-[#94A3B8]">{error}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-dvh w-full max-w-full bg-[#0B1120] text-[#F8FAFC] flex flex-col overflow-hidden min-w-0 min-h-0">
      <TopBar />

      {loading && !activeTrace ? (
        <div className="flex-1 min-h-0 flex items-center justify-center font-mono text-xs text-[#94A3B8]">
          Loading Who&amp;When baseline trace...
        </div>
      ) : layoutMode === 'mobile' ? (
        <>
          <main
            data-testid="mobile-stage"
            className="flex-1 min-h-0 min-w-0 w-full overflow-hidden flex flex-col"
            style={{ height: 'calc(100dvh - 104px)' }}
          >
            {mobileTab === 'timeline' && <TimelinePane />}
            {mobileTab === 'dag' && <CausalDagCanvas />}
            {mobileTab === 'inspector' && <InspectorPane />}
            {mobileTab === 'eval' && (
              <div className="h-full w-full min-h-0 min-w-0 overflow-y-auto cf-scroll bg-[#111827]">
                <EvalRoiTab />
              </div>
            )}
          </main>

          <nav
            data-testid="mobile-tab-bar"
            className="h-[56px] shrink-0 w-full bg-[#111827] border-t border-[#1E293B] grid grid-cols-4 z-30"
          >
            {MOBILE_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = mobileTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`mobile-tab-${tab.id}`}
                  onClick={() => setMobileTab(tab.id)}
                  className={`min-h-[44px] min-w-[44px] h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-mono border-t-2 transition-colors ${
                    active
                      ? 'border-[#06B6D4] text-[#06B6D4] bg-[#0B1120]/60'
                      : 'border-transparent text-[#94A3B8]'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </>
      ) : layoutMode === 'tablet' ? (
        <main className="flex-1 min-h-0 min-w-0 w-full flex flex-col overflow-hidden">
          <div className="h-[52%] min-h-0 min-w-0 w-full border-b border-[#1E293B] overflow-hidden">
            <CausalDagCanvas />
          </div>
          <div className="h-[48%] min-h-0 min-w-0 w-full flex flex-row overflow-hidden">
            <div className="w-[40%] h-full min-w-0 min-h-0 overflow-hidden">
              <TimelinePane />
            </div>
            <div className="w-[60%] h-full min-w-0 min-h-0 overflow-hidden">
              <InspectorPane />
            </div>
          </div>
        </main>
      ) : (
        <main className="flex-1 min-h-0 min-w-0 w-full overflow-hidden">
          <Group
            key={layoutMode}
            orientation="horizontal"
            className="h-full w-full min-w-0 min-h-0"
          >
            <Panel
              id="timeline"
              defaultSize="22%"
              minSize="240px"
              className="min-w-0 min-h-0 overflow-hidden"
            >
              <TimelinePane />
            </Panel>
            <Separator className="w-1 bg-[#1E293B] hover:bg-[#06B6D4] transition-colors cursor-col-resize" />
            <Panel
              id="dag"
              defaultSize={layoutMode === 'desktop' ? '48%' : '46%'}
              minSize="440px"
              className="min-w-0 min-h-0 overflow-hidden"
            >
              <CausalDagCanvas />
            </Panel>
            <Separator className="w-1 bg-[#1E293B] hover:bg-[#06B6D4] transition-colors cursor-col-resize" />
            <Panel
              id="inspector"
              defaultSize={layoutMode === 'desktop' ? '30%' : '32%'}
              minSize="320px"
              className="min-w-0 min-h-0 overflow-hidden"
            >
              <InspectorPane />
            </Panel>
          </Group>
        </main>
      )}
      <ByokModal />
    </div>
  );
}
