import { KeyRound, Sparkles, X } from 'lucide-react';
import { useDebuggerStore } from '../store/useDebuggerStore.ts';

export function ByokModal() {
  const {
    byokModalOpen,
    byokGeminiKey,
    byokOpenRouterKey,
    apiMode,
    quota,
    escalateLoading,
    escalateResult,
    setByokModalOpen,
    setByokKeys,
    runHeliumEscalation,
  } = useDebuggerStore();

  if (!byokModalOpen) return null;

  const isLive = apiMode === 'live';
  const heliumRemaining = quota?.heliumRemaining ?? 0;
  const heliumCap = quota?.heliumCap ?? 15;
  const canEscalate = isLive && heliumRemaining > 0 && !escalateLoading;

  return (
    <div
      data-testid="byok-modal-backdrop"
      className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4"
    >
      <div
        data-testid="byok-modal"
        className="w-full max-w-lg bg-[#111827] border border-[#1E293B] rounded-md overflow-hidden text-xs"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#1E293B] bg-[#0B1120]">
          <div className="flex items-center gap-2 font-mono text-[#F8FAFC] font-semibold">
            <KeyRound className="w-4 h-4 text-[#06B6D4]" />
            Session Keys (Memory Only) &amp; Quota
          </div>
          <button
            type="button"
            data-testid="byok-modal-close"
            onClick={() => setByokModalOpen(false)}
            className="p-1 rounded hover:bg-[#1E293B] text-[#94A3B8] hover:text-[#F8FAFC]"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {/* Quota summary */}
          <div className="bg-[#0B1120] border border-[#1E293B] rounded p-3 font-mono space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#94A3B8]">Edge Worker Status</span>
              <span className={isLive ? 'text-emerald-300' : 'text-amber-300'}>
                {isLive ? 'Live API Connected' : 'Static Preview (Offline)'}
              </span>
            </div>

            {isLive && quota ? (
              <>
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#94A3B8]">Gemini Helium Reserve</span>
                  <span className="text-[#06B6D4]">
                    {heliumRemaining} / {heliumCap} remaining
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#94A3B8]">Workers AI Neurons</span>
                  <span className="text-[#F8FAFC]">
                    {quota.workersAiNeuronsUsed} / {quota.workersAiNeuronsCap}
                  </span>
                </div>
                <div className="text-[10px] text-[#94A3B8] pt-1 border-t border-[#1E293B]">
                  Reset Windows: Google AI Studio 08:00 UTC · CF/OpenRouter/Groq 00:00 UTC
                </div>
              </>
            ) : (
              <div className="text-[10px] text-[#94A3B8]">
                Connect to Wrangler / Cloudflare Worker API to view live D1 quota ledger.
              </div>
            )}
          </div>

          {/* Memory-only BYOK inputs */}
          <div className="space-y-2.5 font-mono">
            <div className="text-[10px] text-amber-300">
              BYOK keys live strictly in React memory for this tab. Never written to localStorage,
              sessionStorage, D1, or Durable Object SQLite.
            </div>

            <label className="block">
              <span className="text-[10px] text-[#94A3B8] block mb-1">
                Gemini API Key (optional · X-BYOK-Gemini-Key)
              </span>
              <input
                type="password"
                autoComplete="off"
                value={byokGeminiKey}
                onChange={(e) => setByokKeys({ geminiKey: e.target.value })}
                placeholder="Paste session-only AI Studio key"
                className="w-full bg-[#0B1120] border border-[#1E293B] rounded px-2.5 py-2 text-[16px] sm:text-xs text-[#F8FAFC] focus:outline-none focus:border-[#06B6D4]"
              />
            </label>

            <label className="block">
              <span className="text-[10px] text-[#94A3B8] block mb-1">
                OpenRouter API Key (optional · X-BYOK-OpenRouter-Key)
              </span>
              <input
                type="password"
                autoComplete="off"
                value={byokOpenRouterKey}
                onChange={(e) => setByokKeys({ openRouterKey: e.target.value })}
                placeholder="Paste session-only OpenRouter key"
                className="w-full bg-[#0B1120] border border-[#1E293B] rounded px-2.5 py-2 text-[16px] sm:text-xs text-[#F8FAFC] focus:outline-none focus:border-[#06B6D4]"
              />
            </label>
          </div>

          {/* Opt-in Helium Deep Escalation */}
          <div className="pt-2 border-t border-[#1E293B] space-y-2">
            <button
              type="button"
              data-testid="helium-escalate-btn"
              disabled={!canEscalate}
              title={!isLive ? 'Connect Worker API' : heliumRemaining <= 0 ? 'Daily Helium cap reached' : undefined}
              onClick={() => void runHeliumEscalation()}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded font-mono text-xs bg-[#06B6D4]/15 border border-[#06B6D4]/50 text-[#06B6D4] hover:bg-[#06B6D4]/25 disabled:opacity-40 disabled:cursor-not-allowed min-h-[44px] sm:min-h-[34px]"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {escalateLoading
                ? 'Escalating to Gemini Helium...'
                : `Deep Escalation (Helium) · ${heliumRemaining}/${heliumCap}`}
            </button>

            {escalateResult && (
              <pre className="text-[10px] font-mono bg-[#0B1120] border border-[#1E293B] rounded p-2 text-[#94A3B8] whitespace-pre-wrap break-words max-h-28 overflow-y-auto cf-scroll">
                {escalateResult}
              </pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
