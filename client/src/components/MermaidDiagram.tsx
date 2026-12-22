import { useEffect, useState } from 'react';

const MAX_DIAGRAM_LENGTH = 20_000;
let nextRenderId = 0;
let renderer: Promise<typeof import('mermaid')['default']> | undefined;

function loadRenderer() {
  return renderer ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'neutral',
      htmlLabels: false,
      suppressErrorRendering: true,
      maxTextSize: MAX_DIAGRAM_LENGTH,
      maxEdges: 300,
    });
    return mermaid;
  }).catch((err: unknown) => {
    renderer = undefined;
    throw err;
  });
}

type Result = { source: string; image: string } | { source: string; error: string };

export function MermaidDiagram({ source }: { source: string }) {
  const [result, setResult] = useState<Result>();
  const current = result?.source === source ? result : undefined;

  useEffect(() => {
    let active = true;
    const render = async () => {
      let container: HTMLDivElement | undefined;
      try {
        const diagram = source.trim();
        if (!diagram || diagram.length > MAX_DIAGRAM_LENGTH) {
          throw new Error('Mermaid diagrams must contain between 1 and 20,000 characters.');
        }
        // Do not let a Markdown file supply renderer settings or renderer-level initialization directives.
        if (/^---(?:\r?\n|$)/.test(diagram) || /%%\s*\{/.test(diagram)) {
          throw new Error('Mermaid configuration blocks are not supported in file previews.');
        }
        const mermaid = await loadRenderer();
        if (!active) return;
        container = document.createElement('div');
        container.className = 'markdown-mermaid-measure';
        container.setAttribute('aria-hidden', 'true');
        document.body.append(container);
        const { svg } = await mermaid.render(`markdown-mermaid-${++nextRenderId}`, diagram, container);
        // Display the SVG as an image, not inline HTML; do not bind Mermaid's interactions.
        if (active) setResult({ source, image: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` });
      } catch (err) {
        if (active) setResult({ source, error: err instanceof Error && err.message.startsWith('Mermaid ')
          ? err.message : 'Could not render Mermaid diagram. Check the syntax below.' });
      } finally {
        container?.remove();
      }
    };
    const timer = window.setTimeout(() => void render(), 150);
    return () => { active = false; window.clearTimeout(timer); };
  }, [source]);

  if (!current) return <p className="markdown-mermaid-status" role="status">Rendering Mermaid diagram…</p>;
  if ('error' in current) return <div>
    <p className="markdown-mermaid-status" role="alert">{current.error}</p>
    <pre><code className="language-mermaid">{source}</code></pre>
  </div>;
  return <figure className="markdown-mermaid"><img src={current.image} alt="Mermaid diagram" /></figure>;
}
