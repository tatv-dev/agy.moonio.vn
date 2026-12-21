import { useState } from 'react';
import { ArrowLeft, Bot, Check, ChevronRight, Cpu, Gauge, RefreshCw, Search, Sparkles } from 'lucide-react';
import { AgyQuota, type AgyQuotaUsage } from './AgyQuota';

export type ChoiceOption = { id: string; name: string; description?: string };
export type SelectionGroup = { options: ChoiceOption[]; currentId: string | null };
export type AgyModelsState = SelectionGroup & { reasoning?: SelectionGroup };
export type CodexCatalogModel = {
  id: string;
  name: string;
  isDefault?: boolean;
  efforts?: ChoiceOption[];
  defaultEffort?: string | null;
};

interface UnifiedModelMenuProps {
  selectedProvider: 'acp' | 'codex';
  agyModels: AgyModelsState | undefined;
  codexModels: CodexCatalogModel[];
  activeCodexModelId: string | null;
  activeCodexReasoningId: string | null;
  codexConnected: boolean;
  loading: boolean;
  canViewQuota: boolean;
  quotaRevision: number;
  quotaUsage: AgyQuotaUsage | undefined;
  onQuotaUsage: (usage: AgyQuotaUsage) => void;
  onSelectModel: (provider: 'acp' | 'codex', modelId: string, reasoningId?: string) => void;
  onRefresh: () => void;
  onOpenAccounts?: () => void;
  onClose: () => void;
}

function ModelIcon({ provider, name }: { provider: 'acp' | 'codex'; name: string }) {
  if (provider === 'codex') return <Bot size={15} className="composer-provider-icon codex" aria-hidden="true" />;
  if (/gemini|orchestrator/i.test(name)) return <Sparkles size={15} className="composer-provider-icon gemini" aria-hidden="true" />;
  return <Cpu size={15} className="composer-provider-icon" aria-hidden="true" />;
}

export function UnifiedModelMenu({
  selectedProvider,
  agyModels,
  codexModels,
  activeCodexModelId,
  activeCodexReasoningId,
  codexConnected,
  loading,
  canViewQuota,
  quotaRevision,
  quotaUsage,
  onQuotaUsage,
  onSelectModel,
  onRefresh,
  onOpenAccounts,
  onClose,
}: UnifiedModelMenuProps) {
  const [view, setView] = useState<'models' | 'reasoning' | 'usage'>('models');
  const [query, setQuery] = useState('');
  const [reasoningTarget, setReasoningTarget] = useState<{
    provider: 'acp' | 'codex';
    modelId: string;
    modelName: string;
    options: ChoiceOption[];
    currentId: string | null;
  } | null>(null);

  if (view === 'usage') {
    return (
      <AgyQuota
        embedded
        revision={quotaRevision}
        usage={quotaUsage}
        onUsage={onUsage => onQuotaUsage(onUsage)}
        onBack={() => setView('models')}
        onClose={onClose}
      />
    );
  }

  if (view === 'reasoning' && reasoningTarget) {
    return (
      <div className="composer-picker">
        <header className="composer-menu-header">
          <button type="button" className="ui-button composer-menu-icon" aria-label="Back to models" onClick={() => setView('models')}>
            <ArrowLeft size={15} />
          </button>
          <strong className="truncate">{reasoningTarget.modelName}</strong>
        </header>
        {reasoningTarget.options.map((level) => {
          const active = level.id === reasoningTarget.currentId;
          return (
            <button
              key={level.id}
              type="button"
              className="composer-option"
              aria-pressed={active}
              onClick={() => {
                onSelectModel(reasoningTarget.provider, reasoningTarget.modelId, level.id);
                onClose();
              }}
            >
              <span>
                <strong>{level.name}</strong>
                {level.description && <small>{level.description}</small>}
              </span>
              {active && <Check size={15} />}
            </button>
          );
        })}
      </div>
    );
  }

  const agyOptions = agyModels?.options ?? [];
  const totalCount = agyOptions.length + codexModels.length;
  const term = query.trim().toLowerCase();
  const filteredAgy = term
    ? agyOptions.filter(m => m.name.toLowerCase().includes(term) || m.description?.toLowerCase().includes(term))
    : agyOptions;
  const filteredCodex = term
    ? codexModels.filter(m => m.name.toLowerCase().includes(term))
    : codexModels;

  const activeAgyReasoning = agyModels?.reasoning?.options.find(r => r.id === agyModels.reasoning?.currentId)?.name;

  return (
    <div className="composer-picker">
      <header className="composer-menu-header">
        <strong>Model</strong>
        <button
          type="button"
          className="ui-button composer-menu-icon quota-refresh"
          title="Refresh models"
          aria-label="Refresh models"
          disabled={loading}
          data-refreshing={loading}
          onClick={onRefresh}
        >
          <RefreshCw size={14} aria-hidden="true" />
        </button>
      </header>

      {totalCount > 8 && (
        <label className="composer-search">
          <Search size={14} />
          <input
            type="search"
            aria-label="Search models"
            placeholder="Search models…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      )}

      {filteredAgy.length > 0 && filteredAgy.map((model) => {
        const isSelected = selectedProvider === 'acp' && agyModels?.currentId === model.id;
        const reasoningChoices = isSelected ? agyModels?.reasoning?.options : undefined;
        const sub = isSelected && activeAgyReasoning ? activeAgyReasoning : undefined;
        return (
          <div className="composer-model-row" key={`acp-${model.id}`}>
            <button
              type="button"
              className="composer-option composer-model-main"
              aria-pressed={isSelected}
              onClick={() => {
                onSelectModel('acp', model.id);
                onClose();
              }}
            >
              <ModelIcon provider="acp" name={model.name} />
              <span className="composer-model-text">
                <strong>{model.name}</strong>
                {sub && <small className="composer-model-sub">{sub}</small>}
              </span>
              {isSelected && <Check size={15} />}
            </button>
            {reasoningChoices && reasoningChoices.length > 0 && (
              <button
                type="button"
                className="ui-button composer-menu-subbtn"
                title="Choose reasoning level"
                aria-label={`Reasoning level for ${model.name}`}
                onClick={() => {
                  setReasoningTarget({
                    provider: 'acp',
                    modelId: model.id,
                    modelName: model.name,
                    options: reasoningChoices,
                    currentId: agyModels?.reasoning?.currentId ?? null,
                  });
                  setView('reasoning');
                }}
              >
                <ChevronRight size={14} />
              </button>
            )}
          </div>
        );
      })}

      {!agyOptions.length && !term && (
        <button
          type="button"
          className="composer-option"
          onClick={() => {
            onSelectModel('acp', '');
            onClose();
          }}
        >
          <Sparkles size={15} className="composer-provider-icon gemini" />
          <span>
            <strong>Antigravity</strong>
            <small>{loading ? 'Loading models…' : 'Load Antigravity models'}</small>
          </span>
          {selectedProvider === 'acp' && <Check size={15} />}
        </button>
      )}

      {filteredCodex.length > 0 && filteredCodex.map((model) => {
        const isSelected = selectedProvider === 'codex' && activeCodexModelId === model.id;
        const efforts = model.efforts ?? [];
        const currentEffortId = isSelected ? (activeCodexReasoningId ?? model.defaultEffort ?? null) : (model.defaultEffort ?? null);
        const effortName = efforts.find(e => e.id === currentEffortId)?.name;
        return (
          <div className="composer-model-row" key={`codex-${model.id}`}>
            <button
              type="button"
              className="composer-option composer-model-main"
              aria-pressed={isSelected}
              onClick={() => {
                onSelectModel('codex', model.id);
                onClose();
              }}
            >
              <ModelIcon provider="codex" name={model.name} />
              <span className="composer-model-text">
                <strong>{model.name}</strong>
                {effortName && <small className="composer-model-sub">{effortName}</small>}
              </span>
              {isSelected && <Check size={15} />}
            </button>
            {efforts.length > 0 && (
              <button
                type="button"
                className="ui-button composer-menu-subbtn"
                title="Choose reasoning level"
                aria-label={`Reasoning level for ${model.name}`}
                onClick={() => {
                  setReasoningTarget({
                    provider: 'codex',
                    modelId: model.id,
                    modelName: model.name,
                    options: efforts,
                    currentId: currentEffortId,
                  });
                  setView('reasoning');
                }}
              >
                <ChevronRight size={14} />
              </button>
            )}
          </div>
        );
      })}

      {!codexConnected && onOpenAccounts && !term && (
        <button
          type="button"
          className="composer-option"
          onClick={() => {
            onClose();
            onOpenAccounts();
          }}
        >
          <Bot size={15} className="composer-provider-icon codex" />
          <span>
            <strong>ChatGPT · Codex</strong>
            <small>Connect account to list GPT models</small>
          </span>
        </button>
      )}

      {term && !filteredAgy.length && !filteredCodex.length && (
        <p className="composer-popover-heading" role="status">No matching models.</p>
      )}

      {canViewQuota && (
        <div className="composer-menu-footer">
          <button
            type="button"
            className="composer-option"
            onClick={() => setView('usage')}
          >
            <Gauge size={15} />
            <span><strong>View Usage</strong></span>
            <ChevronRight size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
