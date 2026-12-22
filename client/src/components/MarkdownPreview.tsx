import Markdown, { type Components, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const previewComponents: Components = {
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
