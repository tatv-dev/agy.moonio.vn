type Model = { id: string; name: string; description?: string };
export type ModelState = { options: Model[]; currentId: string | null; configId?: string };

function record(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === 'object' ? input as Record<string, unknown> : {};
}
function choices(input: unknown, key: string, depth = 0): Model[] {
  if (!Array.isArray(input) || depth > 2) return [];
  const options = new Map<string, Model>();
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
export function parseModels(payload: unknown): ModelState {
  const data = record(payload);
  if (Array.isArray(data.configOptions)) {
    for (const raw of data.configOptions) {
      const option = record(raw);
      if (option.category !== 'model' || option.type !== 'select' || typeof option.id !== 'string') continue;
      const options = choices(option.options, 'value');
      if (options.length) return { options, currentId: options.find(m => m.id === option.currentValue)?.id ?? null, configId: option.id };
    }
  }
  const legacy = record(data.models);
  const options = choices(legacy.availableModels, 'modelId');
  return { options, currentId: options.find(m => m.id === legacy.currentModelId)?.id ?? null };
}
