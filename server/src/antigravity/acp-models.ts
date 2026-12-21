type Choice = { id: string; name: string; description?: string };
type Selection = { options: Choice[]; currentId: string | null };
type ConfigSelection = Selection & { configId: string };
export type ModelState = Selection & { configId?: string; reasoning?: ConfigSelection };

function record(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === 'object' ? input as Record<string, unknown> : {};
}
function choices(input: unknown, key: string, depth = 0): Choice[] {
  if (!Array.isArray(input) || depth > 2) return [];
  const options = new Map<string, Choice>();
  for (const raw of input.slice(0, 300)) {
    const item = record(raw);
    const id = item[key];
    if (typeof id === 'string' && id.length > 0 && id.length <= 256 && typeof item.name === 'string') {
      options.set(id, { id, name: item.name.slice(0, 200), description: typeof item.description === 'string' ? item.description.slice(0, 400) : undefined });
    } else {
      for (const nested of choices(item.options, key, depth + 1)) options.set(nested.id, nested);
    }
  }
  return [...options.values()].slice(0, 300);
}
function parseSelect(option: Record<string, unknown>): ConfigSelection | undefined {
  if (option.type !== 'select' || typeof option.id !== 'string' || !option.id) return;
  const options = choices(option.options, 'value');
  if (options.length) return { options, currentId: options.find(choice => choice.id === option.currentValue)?.id ?? null, configId: option.id };
}

export function parseModels(payload: unknown, previous?: ModelState): ModelState {
  const data = record(payload);
  let model: ConfigSelection | undefined;
  let reasoning: ConfigSelection | undefined;
  if (Array.isArray(data.configOptions)) {
    for (const raw of data.configOptions) {
      const option = record(raw);
      if (option.category === 'model') model ??= parseSelect(option);
      if (option.category === 'thought_level') reasoning ??= parseSelect(option);
      if (model && reasoning) break;
    }
  }
  if (!model) {
    // Full config snapshots don't repeat the separate legacy model list.
    const legacy = record(data.models);
    const options = choices(legacy.availableModels, 'modelId');
    const fallback = !('models' in data) && previous && !previous.configId
      ? { options: previous.options, currentId: previous.currentId }
      : { options, currentId: options.find(choice => choice.id === legacy.currentModelId)?.id ?? null };
    return reasoning ? { ...fallback, reasoning } : fallback;
  }
  return reasoning ? { ...model, reasoning } : model;
}
