import { isValidElement, type ReactElement } from 'react';
import Markdown, { type Components, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MermaidDiagram } from './MermaidDiagram';

const previewComponents: Components = {
  pre: ({ node: _node, children, ...props }) => {
    const code = isValidElement(children) ? children as ReactElement<{ className?: string; children?: unknown }> : null;
    if (code?.type === 'code' && code.props.className?.split(/\s+/).some(name => name.toLowerCase() === 'language-mermaid') && typeof code.props.children === 'string') {
      return <MermaidDiagram source={code.props.children} />;
    }
    return <pre {...props}>{children}</pre>;
  },
  table: ({ node: _node, ...props }) => (
    <div className="markdown-preview-table" tabIndex={0} role="region" aria-label="Markdown table">
      <table {...props} />
    </div>
  ),
};

export function MarkdownPreview({ children, components, urlTransform }: Pick<Options, 'children' | 'components' | 'urlTransform'>) {
  return (
    <div className="markdown-preview">
      <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{ ...previewComponents, ...components }} urlTransform={urlTransform}>
        {children}
      </Markdown>
    </div>
  );
}
