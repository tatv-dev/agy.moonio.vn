import { useEffect, useId, useRef, useState } from 'react';
import { Bot, Check, ChevronDown, ChevronRight, Cpu, Gauge, Globe, Network, RefreshCw, Search, Sparkles, Terminal, X } from 'lucide-react';
import { AgyQuota, CodexUsage, type AgyQuotaUsage } from './AgyQuota';
import type { ChatProvider as Provider, ExternalCatalogModel, LocalCatalogModel, OpenCodeCatalogModel } from '../lib/types';

export type ChoiceOption = { id: string; name: string; description?: string };
export type SelectionGroup = { options: ChoiceOption[]; currentId: string | null };
export type AgyModelsState = SelectionGroup & { reasoning?: SelectionGroup };
export type ChatCodexProfile = { id: string; name: string; connected: boolean; isDefault: boolean };
export type CodexCatalogModel = {
  id: string;
  name: string;
  isDefault?: boolean;
  efforts?: ChoiceOption[];
  defaultEffort?: string | null;
};

type LevelChoice = {
  id: string;
  label: string;
  description?: string;
  modelId: string;
  reasoningId?: string;
  isCurrent: boolean;
};

type SubModelChoice = {
  key: string;
  name: string;
  displayName?: string;
  description?: string;
  defaultModelId: string;
  activeSubLabel?: string;
  isCurrent: boolean;
  levels?: LevelChoice[];
};

type GroupedModelRow = {
  key: string;
  provider: Provider;
  name: string;
  description?: string;
  defaultModelId: string;
  activeSubLabel?: string;
  selected: boolean;
  levels?: LevelChoice[];
  subModels?: SubModelChoice[];
};

interface UnifiedModelMenuProps {
  cloudOnly?: boolean;
  orchestration?: {
    mode?: 'auto' | 'pipeline';
    savedMode?: 'auto' | 'pipeline';
    configure: () => void;
    enable?: () => void;
    disable: () => void;
  };
  selectedProvider: Provider;
  agyModels: AgyModelsState | undefined;
  codexModels: CodexCatalogModel[];
  externalModels?: ExternalCatalogModel[];
  activeExternalModelId?: string | null;
  opencodeModels?: OpenCodeCatalogModel[];
  activeOpenCodeModelId?: string | null;
  localModels: LocalCatalogModel[];
  activeLocalModelId: string | null;
  localCatalogStatus: string;
  activeCodexModelId: string | null;
  activeCodexReasoningId: string | null;
  codexProfiles?: ChatCodexProfile[];
  codexProfile?: ChatCodexProfile;
  onCodexProfileChange?: (id: string) => void;
  loading: boolean;
  canViewQuota: boolean;
  quotaRevision: number;
  quotaUsage: AgyQuotaUsage | undefined;
  onQuotaUsage: (usage: AgyQuotaUsage) => void;
  projectId?: string;
  sessionId?: string;
  onSelectModel: (provider: Provider, modelId: string, reasoningId?: string) => void;
  onRefresh: () => void;
  onOpenAccounts?: () => void;
  onClose: () => void;
}

const LEVEL_ORDER = ['minimal', 'brief', 'low', 'balanced', 'medium', 'high', 'deep', 'xhigh', 'extra', 'extra high'];

function levelRank(label: string): number {
  const idx = LEVEL_ORDER.indexOf(label.trim().toLowerCase());
  return idx === -1 ? 99 : idx;
}

function splitNameAndLevel(name: string): { base: string; level: string | null } {
  const parenMatch = name.match(/^(.+?)\s*\((Minimal|Brief|Low|Balanced|Medium|High|Deep|XHigh|Extra|Extra High)\)$/i);
  if (parenMatch) {
    return { base: parenMatch[1].trim(), level: parenMatch[2].trim() };
  }
  const spaceMatch = name.match(/^(.+?)\s+(Minimal|Brief|Low|Balanced|Medium|High|Deep|XHigh|Extra High)$/i);
  if (spaceMatch) {
    return { base: spaceMatch[1].trim(), level: spaceMatch[2].trim() };
  }
  return { base: name.trim(), level: null };
}

export function buildAgyModelRows(agyModels: AgyModelsState | undefined, selectedProvider: Provider): GroupedModelRow[] {
  const options = agyModels?.options ?? [];
  if (!options.length) return [];

  const sessionReasoning = agyModels?.reasoning;
  const currentId = selectedProvider === 'acp' ? (agyModels?.currentId ?? null) : null;

  const sessionLevelChoices = (modelId: string, isModelSelected: boolean): LevelChoice[] | undefined => {
    if (!sessionReasoning?.options.length) return undefined;
    return sessionReasoning.options.map((r) => ({
      id: r.id,
      label: r.name,
      description: r.description,
      modelId,
      reasoningId: r.id,
      isCurrent: isModelSelected && sessionReasoning.currentId === r.id,
    }));
  };

  const orchestratorEntries: Array<{ option: ChoiceOption; innerName: string; innerLevel: string | null }> = [];
  const regularGroups = new Map<string, Array<{ option: ChoiceOption; level: string | null }>>();
  const regularOrder: string[] = [];

  for (const option of options) {
    const orchMatch = option.name.match(/^Orchestrator\s*\((.+)\)$/i);
    if (orchMatch) {
      const inner = orchMatch[1].trim();
      const { base, level } = splitNameAndLevel(inner);
      orchestratorEntries.push({ option, innerName: base, innerLevel: level });
      continue;
    }
    if (option.name.trim().toLowerCase() === 'orchestrator') {
      orchestratorEntries.push({ option, innerName: 'Default', innerLevel: null });
      continue;
    }

    const { base, level } = splitNameAndLevel(option.name);
    if (!regularGroups.has(base)) {
      regularGroups.set(base, []);
      regularOrder.push(base);
    }
    regularGroups.get(base)!.push({ option, level });
  }

  const rows: GroupedModelRow[] = [];

  for (const base of regularOrder) {
    const items = regularGroups.get(base)!;
    if (items.length >= 2 && items.every((i) => i.level !== null)) {
      const sorted = [...items].sort((a, b) => levelRank(a.level!) - levelRank(b.level!));
      const selectedItem = sorted.find((i) => i.option.id === currentId);
      const mediumItem = sorted.find((i) => i.level!.toLowerCase() === 'medium') ?? sorted[0];
      const activeItem = selectedItem ?? mediumItem;

      rows.push({
        key: `acp-group-${base}`,
        provider: 'acp',
        name: base,
        description: activeItem.option.description,
        defaultModelId: activeItem.option.id,
        activeSubLabel: activeItem.level!,
        selected: Boolean(selectedItem),
        levels: sorted.map((i) => ({
          id: i.option.id,
          label: i.level!,
          description: i.option.description,
          modelId: i.option.id,
          isCurrent: i.option.id === currentId,
        })),
      });
    } else {
      for (const { option } of items) {
        const isSelected = option.id === currentId;
        const activeR = isSelected
          ? sessionReasoning?.options.find((r) => r.id === sessionReasoning.currentId)?.name
          : undefined;
        rows.push({
          key: `acp-${option.id}`,
          provider: 'acp',
          name: option.name,
          description: option.description,
          defaultModelId: option.id,
          activeSubLabel: activeR,
          selected: isSelected,
          levels: isSelected ? sessionLevelChoices(option.id, true) : undefined,
        });
      }
    }
  }

  if (orchestratorEntries.length > 0) {
    const subMap = new Map<string, Array<{ option: ChoiceOption; level: string | null }>>();
    const subOrder: string[] = [];
    for (const entry of orchestratorEntries) {
      if (!subMap.has(entry.innerName)) {
        subMap.set(entry.innerName, []);
        subOrder.push(entry.innerName);
      }
      subMap.get(entry.innerName)!.push({ option: entry.option, level: entry.innerLevel });
    }

    const subModels: SubModelChoice[] = subOrder.map((subName) => {
      const entries = subMap.get(subName)!;
      if (entries.length >= 2 && entries.every((e) => e.level !== null)) {
        const sorted = [...entries].sort((a, b) => levelRank(a.level!) - levelRank(b.level!));
        const selectedEntry = sorted.find((e) => e.option.id === currentId);
        const mediumEntry = sorted.find((e) => e.level!.toLowerCase() === 'medium') ?? sorted[0];
        const activeEntry = selectedEntry ?? mediumEntry;
        return {
          key: `orch-sub-${subName}`,
          name: subName,
          defaultModelId: activeEntry.option.id,
          activeSubLabel: activeEntry.level!,
          isCurrent: Boolean(selectedEntry),
          levels: sorted.map((e) => ({
            id: e.option.id,
            label: e.level!,
            description: e.option.description,
            modelId: e.option.id,
            isCurrent: e.option.id === currentId,
          })),
        };
      }
      const single = entries[0];
      const isSelected = single.option.id === currentId;
      return {
        key: `orch-sub-${single.option.id}`,
        name: single.level ? `${subName} (${single.level})` : subName,
        displayName: single.option.name,
        description: single.option.description || 'Auto reasoning',
        defaultModelId: single.option.id,
        isCurrent: isSelected,
      };
    });

    const activeSub = subModels.find((s) => s.isCurrent) ?? subModels[0];
    const isAnyOrchSelected = subModels.some((s) => s.isCurrent);
    rows.push({
      key: 'acp-orchestrator',
      provider: 'acp',
      name: 'Orchestrator',
      defaultModelId: activeSub.defaultModelId,
      activeSubLabel: activeSub.activeSubLabel ? `${activeSub.name} ${activeSub.activeSubLabel}` : activeSub.name,
      selected: isAnyOrchSelected,
      subModels,
    });
  }

  return rows;
}

function ModelIcon({ provider, name }: { provider: Provider; name: string }) {
  if (provider === 'codex') return <Bot size={15} className="composer-provider-icon codex" aria-hidden="true" />;
  if (provider === 'external') return <Globe size={15} className="composer-provider-icon" aria-hidden="true" />;
  if (provider === 'opencode') return <Terminal size={15} className="composer-provider-icon" aria-hidden="true" />;
  if (provider === 'acp' && /gemini|orchestrator/i.test(name)) return <Sparkles size={15} className="composer-provider-icon gemini" aria-hidden="true" />;
  return <Cpu size={15} className="composer-provider-icon" aria-hidden="true" />;
}

export function UnifiedModelMenu({
  cloudOnly = false, orchestration, selectedProvider, agyModels, codexModels, activeCodexModelId, activeCodexReasoningId,
  externalModels = [], activeExternalModelId = null,
  opencodeModels = [], activeOpenCodeModelId = null,
  localModels, activeLocalModelId, localCatalogStatus,
  codexProfiles, codexProfile, onCodexProfileChange, loading, canViewQuota: canViewAgyQuota, quotaRevision, quotaUsage, onQuotaUsage, projectId, sessionId,
  onSelectModel, onRefresh, onOpenAccounts, onClose,
}: UnifiedModelMenuProps) {
  const [query, setQuery] = useState('');
  const codexConnected = !!codexProfile?.connected;
  // A conversation keeps its original account even after the workspace default changes.
  const defaultProfile = codexProfiles?.find(profile => profile.isDefault && profile.connected);
  const usageProfiles = defaultProfile ? [defaultProfile] : [];
  if (codexProfile?.connected && codexProfile.id !== defaultProfile?.id) usageProfiles.push(codexProfile);
  const canViewQuota = canViewAgyQuota || usageProfiles.length > 0;
  const [usageOpen, setUsageOpen] = useState(false);
  const [activeRowKey, setActiveRowKey] = useState<string>();
  const [activeSubModelKey, setActiveSubModelKey] = useState<string>();
  const subPanelId = useId();
  const reasoningId = useId();
  const usageId = useId();
  const rowTrigger = useRef<HTMLButtonElement>(null);
  const subPanel = useRef<HTMLElement>(null);
  const reasoningPanel = useRef<HTMLElement>(null);
  const usageTrigger = useRef<HTMLButtonElement>(null);
  const usagePanel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (usageOpen) usagePanel.current?.focus();
  }, [usageOpen]);

  const agyRows = buildAgyModelRows(agyModels, selectedProvider);
  const codexRows: GroupedModelRow[] = codexModels.map((model) => {
    const selected = selectedProvider === 'codex' && activeCodexModelId === model.id;
    const efforts = model.efforts ?? [];
    const currentEffortId = (selected ? activeCodexReasoningId : null) ?? model.defaultEffort ?? null;
    const activeEffort = efforts.find((e) => e.id === currentEffortId);
    return {
      key: `codex-${model.id}`,
      provider: 'codex',
      name: model.name,
      defaultModelId: model.id,
      activeSubLabel: activeEffort?.name,
      selected,
      levels: efforts.length
        ? efforts.map((e) => ({
            id: e.id,
            label: e.name,
            description: e.description,
            modelId: model.id,
            reasoningId: e.id,
            isCurrent: e.id === currentEffortId,
          }))
        : undefined,
    };
  });

  const externalRows: GroupedModelRow[] = externalModels.map((model) => ({
    key: `external-${model.id}`,
    provider: 'external',
    name: model.name,
    defaultModelId: model.id,
    activeSubLabel: model.apiFormat === 'anthropic-messages' ? 'Anthropic' : 'OpenAI',
    selected: selectedProvider === 'external' && model.id === activeExternalModelId,
  }));

  const opencodeRows: GroupedModelRow[] = opencodeModels.map((model) => ({
    key: `opencode-${model.id}`,
    provider: 'opencode',
    name: model.name,
    defaultModelId: model.modelId,
    activeSubLabel: model.modelId.includes('/') ? model.modelId.split('/')[0] : 'CLI',
    selected: selectedProvider === 'opencode' && model.modelId === activeOpenCodeModelId,
  }));

  const allRows = [...agyRows, ...codexRows, ...externalRows, ...opencodeRows, ...localModels.map((model): GroupedModelRow => ({
    key: `local-${model.id}`,
    provider: 'local',
    name: model.name,
    defaultModelId: model.id,
    selected: selectedProvider === 'local' && model.id === activeLocalModelId,
  }))];
  const term = query.trim().toLowerCase();
  const filtered = term
    ? allRows.filter((row) =>
        row.name.toLowerCase().includes(term) ||
        row.description?.toLowerCase().includes(term) ||
        row.subModels?.some((s) => s.name.toLowerCase().includes(term)),
      )
    : allRows;

  const activeRow = filtered.find((row) => row.key === activeRowKey && (row.levels?.length || row.subModels?.length));
  const activeSubModel = activeRow?.subModels?.find((s) => s.key === activeSubModelKey && s.levels?.length);
  const activeLevels = activeRow?.subModels ? activeSubModel?.levels : activeRow?.levels;
  const activeLevelsTitle = activeRow?.subModels ? activeSubModel?.name : activeRow?.name;
  const activeProvider = activeRow?.provider ?? 'acp';

  function select(provider: Provider, id: string, level?: string) {
    onSelectModel(provider, id, level);
    closeSubPanels();
    onClose();
  }

  function closeSubPanels(restoreFocus = false) {
    setActiveSubModelKey(undefined);
    setActiveRowKey(undefined);
    if (restoreFocus) rowTrigger.current?.focus();
  }

  function closeUsage() {
    setUsageOpen(false);
    requestAnimationFrame(() => usageTrigger.current?.focus());
  }

  const hasSideOverlay = Boolean(usageOpen || activeRow);

  return (
    <div
      className="composer-model-layers"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !hasSideOverlay) return;
        event.preventDefault();
        event.stopPropagation();
        if (usageOpen) closeUsage();
        else if (activeSubModelKey) setActiveSubModelKey(undefined);
        else closeSubPanels(Boolean(subPanel.current?.contains(document.activeElement) || reasoningPanel.current?.contains(document.activeElement)));
      }}
    >
      <div className="composer-picker composer-model-picker">
        <header className="composer-menu-header">
          <strong>Model</strong>
          <button
            type="button"
            className="ui-button composer-menu-icon quota-refresh"
            title="Refresh models"
            aria-label="Refresh models"
            disabled={loading}
            data-refreshing={loading}
            onClick={() => { closeSubPanels(); onRefresh(); }}
          >
            <RefreshCw size={14} aria-hidden="true" />
          </button>
        </header>
        {codexProfiles && codexProfiles.length > 0 && onCodexProfileChange && (
          <label style={{ position: 'relative', display: 'flex', alignItems: 'center', width: '100%' }}>
            <select aria-label="Codex account" value={codexProfile?.id ?? ''}
              onChange={event => { closeSubPanels(); setUsageOpen(false); onCodexProfileChange(event.target.value); }}
              style={{ appearance: 'none', WebkitAppearance: 'none', width: '100%', minWidth: 0, padding: '5px 34px 5px 10px', cursor: 'pointer', color: 'inherit', background: 'var(--surface)', border: '1px solid var(--model-control-border)', borderRadius: 6 }}>
              {!codexProfile && <option value="" disabled>Choose a Codex account</option>}
              {codexProfiles.map(profile => <option key={profile.id} value={profile.id} disabled={!profile.connected}>
                Codex · {profile.name}{!profile.connected ? ' (disconnected)' : ''}
              </option>)}
            </select>
            <ChevronDown size={15} aria-hidden="true" style={{ position: 'absolute', right: 10, color: 'var(--muted)', pointerEvents: 'none' }} />
          </label>
        )}
        {(cloudOnly || allRows.length > 5) && (
          <label className="composer-search">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              aria-label="Search models"
              placeholder="Search models…"
              value={query}
              onChange={(event) => {
                closeSubPanels();
                setQuery(event.target.value);
                if (list.current) list.current.scrollTop = 0;
              }}
            />
          </label>
        )}
        <div className="composer-model-list" ref={list} role="group" aria-label="Available models" onScroll={() => closeSubPanels()}>
          {filtered.filter(row => row.provider !== 'local' && row.provider !== 'external').map((row) => {
            const hasSub = Boolean(row.levels?.length || row.subModels?.length);
            return (
              <div className="composer-model-row" key={row.key}>
                <button
                  type="button"
                  className="composer-option composer-model-main"
                  aria-pressed={row.selected}
                  title={row.name}
                  onClick={() => select(row.provider, row.defaultModelId)}
                >
                  <ModelIcon provider={row.provider} name={row.name} />
                  <span className="composer-model-text">
                    <strong>{row.name}</strong>
                    {orchestration && row.key === 'acp-orchestrator' && <small className="composer-model-sub">Native</small>}
                    {row.activeSubLabel && <small className="composer-model-sub">{row.activeSubLabel}</small>}
                  </span>
                  {row.selected && <Check size={15} aria-hidden="true" />}
                </button>
                {hasSub && (
                  <button
                    type="button"
                    className="ui-button composer-menu-subbtn"
                    title={row.subModels ? 'Choose planner model' : 'Choose reasoning level'}
                    aria-label={row.subModels ? `Choose model for ${row.name}` : `Reasoning level for ${row.name}`}
                    aria-expanded={activeRow === row}
                    aria-controls={activeRow === row ? (row.subModels ? subPanelId : reasoningId) : undefined}
                    onPointerEnter={(event) => {
                      if (event.pointerType !== 'mouse') return;
                      setUsageOpen(false);
                      rowTrigger.current = event.currentTarget;
                      setActiveRowKey(row.key);
                      setActiveSubModelKey(undefined);
                    }}
                    onClick={(event) => {
                      setUsageOpen(false);
                      rowTrigger.current = event.currentTarget;
                      setActiveRowKey(row.key);
                      setActiveSubModelKey(undefined);
                      requestAnimationFrame(() => {
                        const targetEl = row.subModels ? subPanel.current : reasoningPanel.current;
                        targetEl?.querySelector<HTMLButtonElement>('.composer-option')?.focus();
                      });
                    }}
                  >
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
          {cloudOnly && !agyRows.length && !term && <p className="composer-popover-heading" role="status">
            {loading ? 'Loading models…' : 'Gemini models unavailable. Check Antigravity sign-in and refresh.'}
          </p>}
          {!cloudOnly && !agyRows.length && !term && (
            <button type="button" className="composer-option composer-model-main composer-model-fallback" onClick={() => select('acp', '')}>
              <Sparkles size={15} className="composer-provider-icon gemini" aria-hidden="true" />
              <span><strong>Antigravity</strong><small>{loading ? 'Loading models…' : 'Load Antigravity models'}</small></span>
              {selectedProvider === 'acp' && <Check size={15} aria-hidden="true" />}
            </button>
          )}
          {!cloudOnly && (!term || filtered.some(row => row.provider === 'external')) && externalRows.length > 0 && (
            <section aria-label="External APIs">
              <h3 className="composer-popover-heading font-semibold">External APIs</h3>
              {filtered.filter(row => row.provider === 'external').map(row => (
                <div className="composer-model-row" key={row.key}>
                  <button type="button" className="composer-option composer-model-main" aria-pressed={row.selected} title={row.name} onClick={() => select('external', row.defaultModelId)}>
                    <ModelIcon provider="external" name={row.name} />
                    <span className="composer-model-text">
                      <strong>{row.name}</strong>
                      {row.activeSubLabel && <small className="composer-model-sub">{row.activeSubLabel}</small>}
                    </span>
                    {row.selected && <Check size={15} aria-hidden="true" />}
                  </button>
                </div>
              ))}
            </section>
          )}
          {!cloudOnly && (!term || filtered.some(row => row.provider === 'opencode')) && opencodeRows.length > 0 && (
            <section aria-label="OpenCode CLI">
              <h3 className="composer-popover-heading font-semibold">OpenCode CLI</h3>
              {filtered.filter(row => row.provider === 'opencode').map(row => (
                <div className="composer-model-row" key={row.key}>
                  <button type="button" className="composer-option composer-model-main" aria-pressed={row.selected} title={row.defaultModelId} onClick={() => select('opencode', row.defaultModelId)}>
                    <ModelIcon provider="opencode" name={row.name} />
                    <span className="composer-model-text">
                      <strong>{row.name}</strong>
                      {row.activeSubLabel && <small className="composer-model-sub">{row.activeSubLabel}</small>}
                    </span>
                    {row.selected && <Check size={15} aria-hidden="true" />}
                  </button>
                </div>
              ))}
            </section>
          )}
          {!cloudOnly && (!term || filtered.some(row => row.provider === 'local')) && (
            <section aria-label="Local models">
              <h3 className="composer-popover-heading font-semibold">Local</h3>
              {localCatalogStatus && <p className="composer-popover-heading" role="status">{localCatalogStatus}</p>}
              {filtered.filter(row => row.provider === 'local').map(row => (
                <div className="composer-model-row" key={row.key}>
                  <button type="button" className="composer-option composer-model-main" aria-pressed={row.selected} title={row.name} disabled={Boolean(localCatalogStatus)} onClick={() => select('local', row.defaultModelId)}>
                    <ModelIcon provider="local" name={row.name} />
                    <span className="composer-model-text"><strong>{row.name}</strong></span>
                    {row.selected && <Check size={15} aria-hidden="true" />}
                  </button>
                </div>
              ))}
            </section>
          )}
          {term && !filtered.length && <p className="composer-popover-heading" role="status">No matching models.</p>}
        </div>
        {!codexConnected && onOpenAccounts && !term && (
          <button type="button" className="composer-option" onClick={() => { onClose(); onOpenAccounts(); }}>
            <Bot size={15} className="composer-provider-icon codex" aria-hidden="true" />
            <span><strong>ChatGPT · Codex</strong><small>Connect account to list GPT models</small></span>
          </button>
        )}
        {orchestration && (
          <div className="composer-menu-footer orch-menu" onPointerEnter={() => { closeSubPanels(); setUsageOpen(false); }}>
            <button type="button" className="composer-option" aria-haspopup="dialog"
              onClick={() => { onClose(); orchestration.configure(); }}>
              <Network size={15} aria-hidden="true" />
              <span>
                <strong>AGY Orchestrator</strong>
                <small>
                  {orchestration.mode
                    ? `${orchestration.mode === 'auto' ? 'Auto' : 'Pipeline'} · Configure workers`
                    : orchestration.savedMode
                      ? `Off · Saved ${orchestration.savedMode === 'auto' ? 'Auto' : 'Pipeline'}`
                      : 'Off · Configure workers'}
                </small>
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
            {orchestration.mode ? (
              <button type="button" className="ui-button" onClick={orchestration.disable}>Turn off</button>
            ) : orchestration.enable ? (
              <button type="button" className="ui-button" onClick={() => { orchestration.enable?.(); onClose(); }}>Turn on</button>
            ) : null}
          </div>
        )}
        {canViewQuota && (
          <div className="composer-menu-footer">
            <button
              ref={usageTrigger}
              type="button"
              className="composer-option"
              aria-haspopup="dialog"
              aria-expanded={usageOpen}
              aria-controls={usageOpen ? usageId : undefined}
              onPointerEnter={(event) => {
                if (event.pointerType !== 'mouse') return;
                closeSubPanels();
                setUsageOpen(true);
              }}
              onClick={() => {
                closeSubPanels();
                setUsageOpen((v) => !v);
              }}
            >
              <Gauge size={15} aria-hidden="true" />
              <span><strong>View Usage</strong></span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {hasSideOverlay && (
        <div
          className="composer-sheet-backdrop"
          onClick={() => {
            if (usageOpen) closeUsage();
            else closeSubPanels(true);
          }}
        />
      )}

      {activeRow?.subModels && !usageOpen && (
        <section ref={subPanel} id={subPanelId} className="composer-submodel-popup" aria-label={`Models for ${activeRow.name}`}>
          <header className="composer-menu-header">
            <strong className="truncate">{activeRow.name}</strong>
            <button type="button" className="ui-button composer-menu-icon" aria-label="Close models" onClick={() => closeSubPanels(true)}>
              <X size={14} />
            </button>
          </header>
          {activeRow.subModels.map((sub) => (
            <div className="composer-model-row" key={sub.key}>
              <button
                type="button"
                className="composer-option composer-model-main"
                aria-pressed={sub.isCurrent}
                onClick={() => select(activeRow.provider, sub.defaultModelId)}
              >
                {sub.description && !sub.levels?.length ? (
                  <span>
                    <strong>{sub.displayName ?? sub.name}</strong>
                    <small>{sub.description}</small>
                  </span>
                ) : (
                  <span className="composer-model-text">
                    <strong>{sub.displayName ?? sub.name}</strong>
                    {sub.activeSubLabel && <small className="composer-model-sub">{sub.activeSubLabel}</small>}
                  </span>
                )}
                {sub.isCurrent && <Check size={15} aria-hidden="true" />}
              </button>
              {!!sub.levels?.length && (
                <button
                  type="button"
                  className="ui-button composer-menu-subbtn"
                  title="Choose reasoning level"
                  aria-label={`Reasoning level for ${sub.name}`}
                  aria-expanded={activeSubModel === sub}
                  aria-controls={activeSubModel === sub ? reasoningId : undefined}
                  onPointerEnter={(event) => {
                    if (event.pointerType !== 'mouse') return;
                    setActiveSubModelKey(sub.key);
                  }}
                  onClick={() => {
                    setActiveSubModelKey(sub.key);
                    requestAnimationFrame(() => reasoningPanel.current?.querySelector<HTMLButtonElement>('.composer-option')?.focus());
                  }}
                >
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
        </section>
      )}

      {activeLevels && !usageOpen && (
        <section ref={reasoningPanel} id={reasoningId} className="composer-reasoning-popup" aria-label={`Reasoning level for ${activeLevelsTitle}`}>
          <header className="composer-menu-header">
            <strong className="truncate">{activeLevelsTitle}</strong>
            <button
              type="button"
              className="ui-button composer-menu-icon"
              aria-label="Close reasoning levels"
              onClick={() => {
                if (activeSubModelKey) setActiveSubModelKey(undefined);
                else closeSubPanels(true);
              }}
            >
              <X size={14} />
            </button>
          </header>
          {activeLevels.map((level) => (
            <button
              key={level.id}
              type="button"
              className="composer-option"
              aria-pressed={level.isCurrent}
              onClick={() => select(activeProvider, level.modelId, level.reasoningId)}
            >
              <span>
                <strong>{level.label}</strong>
                {level.description && <small>{level.description}</small>}
              </span>
              {level.isCurrent && <Check size={15} aria-hidden="true" />}
            </button>
          ))}
        </section>
      )}

      {canViewQuota && usageOpen && (
        <div id={usageId} ref={usagePanel} className="composer-usage-popup" role="dialog" aria-label="View Usage" tabIndex={-1}>
          <header className="composer-menu-header usage-panel-heading">
            <strong>View Usage</strong>
            <button type="button" className="ui-button composer-menu-icon" title="Close usage" aria-label="Close usage" onClick={closeUsage}>
              <X size={15} aria-hidden="true" />
            </button>
          </header>
          {canViewAgyQuota && <AgyQuota embedded revision={quotaRevision} usage={quotaUsage} onUsage={onQuotaUsage} onClose={closeUsage} projectId={projectId} sessionId={sessionId} />}
          {usageProfiles.map(profile => (
            <CodexUsage key={profile.id} profileId={profile.id}
              name={profile.isDefault ? `${profile.name} (Default)` : `${profile.name} (Chat)`} />
          ))}
        </div>
      )}
    </div>
  );
}
