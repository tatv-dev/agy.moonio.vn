import { useEffect, useId, useRef, useState } from 'react';
import { Bot, Check, ChevronRight, Cpu, Gauge, RefreshCw, Search, Sparkles, X } from 'lucide-react';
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

type Provider = 'acp' | 'codex';
type ModelRow = ChoiceOption & { provider: Provider; selected: boolean; reasoning?: SelectionGroup };

interface UnifiedModelMenuProps {
  selectedProvider: Provider;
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
  onSelectModel: (provider: Provider, modelId: string, reasoningId?: string) => void;
  onRefresh: () => void;
  onOpenAccounts?: () => void;
  onClose: () => void;
}

function ModelIcon({ provider, name }: { provider: Provider; name: string }) {
  if (provider === 'codex') return <Bot size={15} className="composer-provider-icon codex" aria-hidden="true" />;
  if (/gemini|orchestrator/i.test(name)) return <Sparkles size={15} className="composer-provider-icon gemini" aria-hidden="true" />;
  return <Cpu size={15} className="composer-provider-icon" aria-hidden="true" />;
}

export function UnifiedModelMenu({
  selectedProvider, agyModels, codexModels, activeCodexModelId, activeCodexReasoningId,
  codexConnected, loading, canViewQuota, quotaRevision, quotaUsage, onQuotaUsage,
  onSelectModel, onRefresh, onOpenAccounts, onClose,
}: UnifiedModelMenuProps) {
  const [query, setQuery] = useState('');
  const [usageOpen, setUsageOpen] = useState(false);
  const [reasoningKey, setReasoningKey] = useState<string>();
  const reasoningId = useId();
  const usageId = useId();
  const reasoningTrigger = useRef<HTMLButtonElement>(null);
  const reasoningPanel = useRef<HTMLElement>(null);
  const usageTrigger = useRef<HTMLButtonElement>(null);
  const usagePanel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (usageOpen) usagePanel.current?.focus();
  }, [usageOpen]);

  const agyOptions = agyModels?.options ?? [];
  const models: ModelRow[] = [
    ...agyOptions.map(model => ({
      ...model, provider: 'acp' as const,
      selected: selectedProvider === 'acp' && agyModels?.currentId === model.id,
      // ACP advertises a session-level selector, not a separate catalog per model.
      reasoning: agyModels?.reasoning && {
        ...agyModels.reasoning,
        currentId: agyModels.currentId === model.id ? agyModels.reasoning.currentId : null,
      },
    })),
    ...codexModels.map(model => {
      const selected = selectedProvider === 'codex' && activeCodexModelId === model.id;
      return {
        ...model, provider: 'codex' as const, selected,
        reasoning: { options: model.efforts ?? [], currentId: (selected ? activeCodexReasoningId : null) ?? model.defaultEffort ?? null },
      };
    }),
  ];
  const keyOf = (model: ModelRow) => `${model.provider}-${model.id}`;
  const term = query.trim().toLowerCase();
  const filtered = term ? models.filter(model => model.name.toLowerCase().includes(term) || model.description?.toLowerCase().includes(term)) : models;
  const target = filtered.find(model => keyOf(model) === reasoningKey && model.reasoning?.options.length);

  function select(provider: Provider, id: string, level?: string) {
    onSelectModel(provider, id, level);
    onClose();
  }

  function closeReasoning(restoreFocus = false) {
    setReasoningKey(undefined);
    if (restoreFocus) reasoningTrigger.current?.focus();
  }

  function closeUsage() {
    setUsageOpen(false);
    // Restore focus after React removes inert from the underlying menu.
    requestAnimationFrame(() => usageTrigger.current?.focus());
  }

  return <div className="composer-model-layers" onKeyDown={event => {
    if (event.key !== 'Escape' || (!usageOpen && !target)) return;
    event.preventDefault();
    event.stopPropagation();
    if (usageOpen) closeUsage();
    else closeReasoning(Boolean(reasoningPanel.current?.contains(document.activeElement)));
  }}>
    <div className="composer-picker composer-model-picker">
      <header className="composer-menu-header">
        <strong>Model</strong>
        <button type="button" className="ui-button composer-menu-icon quota-refresh" title="Refresh models" aria-label="Refresh models" disabled={loading} data-refreshing={loading} onClick={() => { closeReasoning(); onRefresh(); }}>
          <RefreshCw size={14} aria-hidden="true" />
        </button>
      </header>
      {models.length > 5 && <label className="composer-search">
        <Search size={14} aria-hidden="true" />
        <input type="search" aria-label="Search models" placeholder="Search models…" value={query} onChange={event => {
          closeReasoning(); setQuery(event.target.value);
          if (list.current) list.current.scrollTop = 0;
        }} />
      </label>}
      <div className="composer-model-list" ref={list} role="group" aria-label="Available models" onScroll={() => closeReasoning()}>
        {filtered.map(model => {
          const key = keyOf(model);
          const level = model.reasoning?.options.find(option => option.id === model.reasoning?.currentId);
          return <div className="composer-model-row" key={key}>
            <button type="button" className="composer-option composer-model-main" aria-pressed={model.selected} title={model.name} onClick={() => select(model.provider, model.id)}>
              <ModelIcon provider={model.provider} name={model.name} />
              <span className="composer-model-text"><strong>{model.name}</strong>{level && <small className="composer-model-sub">{level.name}</small>}</span>
              {model.selected && <Check size={15} aria-hidden="true" />}
            </button>
            {!!model.reasoning?.options.length && <button type="button" className="ui-button composer-menu-subbtn" title="Choose reasoning level" aria-label={`Reasoning level for ${model.name}`} aria-expanded={target === model} aria-controls={target === model ? reasoningId : undefined}
              onPointerEnter={event => {
                if (event.pointerType !== 'mouse') return;
                setUsageOpen(false);
                reasoningTrigger.current = event.currentTarget;
                setReasoningKey(key);
              }}
              onClick={event => {
                setUsageOpen(false);
                reasoningTrigger.current = event.currentTarget;
                setReasoningKey(key);
                requestAnimationFrame(() => reasoningPanel.current?.querySelector<HTMLButtonElement>('.composer-option')?.focus());
              }}><ChevronRight size={14} aria-hidden="true" /></button>}
          </div>;
        })}
        {!agyOptions.length && !term && <button type="button" className="composer-option composer-model-main composer-model-fallback" onClick={() => select('acp', '')}>
          <Sparkles size={15} className="composer-provider-icon gemini" aria-hidden="true" /><span><strong>Antigravity</strong><small>{loading ? 'Loading models…' : 'Load Antigravity models'}</small></span>
          {selectedProvider === 'acp' && <Check size={15} aria-hidden="true" />}
        </button>}
        {term && !filtered.length && <p className="composer-popover-heading" role="status">No matching models.</p>}
      </div>
      {!codexConnected && onOpenAccounts && !term && <button type="button" className="composer-option" onClick={() => { onClose(); onOpenAccounts(); }}>
        <Bot size={15} className="composer-provider-icon codex" aria-hidden="true" /><span><strong>ChatGPT · Codex</strong><small>Connect account to list GPT models</small></span>
      </button>}
      {canViewQuota && <div className="composer-menu-footer">
        <button
          ref={usageTrigger}
          type="button"
          className="composer-option"
          aria-haspopup="dialog"
          aria-expanded={usageOpen}
          aria-controls={usageOpen ? usageId : undefined}
          onPointerEnter={event => {
            if (event.pointerType !== 'mouse') return;
            closeReasoning();
            setUsageOpen(true);
          }}
          onClick={() => {
            closeReasoning();
            setUsageOpen(v => !v);
          }}
        >
          <Gauge size={15} aria-hidden="true" /><span><strong>View Usage</strong></span><ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>}
    </div>
    {((target?.reasoning && !usageOpen) || (canViewQuota && usageOpen)) && (
      <div
        className="composer-sheet-backdrop"
        onClick={() => {
          if (usageOpen) closeUsage();
          else closeReasoning(true);
        }}
      />
    )}
    {target?.reasoning && !usageOpen && <section ref={reasoningPanel} id={reasoningId} className="composer-reasoning-popup" aria-label={`Reasoning level for ${target.name}`}>
      <header className="composer-menu-header"><strong className="truncate">{target.name}</strong><button type="button" className="ui-button composer-menu-icon" aria-label="Close reasoning levels" onClick={() => closeReasoning(true)}><X size={14} /></button></header>
      {target.reasoning.options.map(level => <button key={level.id} type="button" className="composer-option" aria-pressed={level.id === target.reasoning?.currentId} onClick={() => select(target.provider, target.id, level.id)}>
        <span><strong>{level.name}</strong>{level.description && <small>{level.description}</small>}</span>
        {level.id === target.reasoning?.currentId && <Check size={15} aria-hidden="true" />}
      </button>)}
    </section>}
    {canViewQuota && usageOpen && (
      <div id={usageId} ref={usagePanel} className="composer-usage-popup" role="dialog" aria-label="Usage" tabIndex={-1}>
        <AgyQuota embedded revision={quotaRevision} usage={quotaUsage} onUsage={onQuotaUsage} onClose={closeUsage} />
      </div>
    )}
  </div>;
}
