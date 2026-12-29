interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
}

const BR_HTML_RE = /^<br\s*\/?>$/i;
const SKIP_CONTAINERS = new Set(['code', 'inlineCode', 'yaml', 'toml']);
const BREAK_CONTAINERS = new Set([
  'paragraph',
  'tableCell',
  'heading',
  'emphasis',
  'strong',
  'delete',
  'link',
  'linkReference',
]);

function transformNode(node: MdastNode): void {
  if (!node.children || SKIP_CONTAINERS.has(node.type)) return;

  const canSplitText = BREAK_CONTAINERS.has(node.type);
  const nextChildren: MdastNode[] = [];
  let changed = false;

  for (const child of node.children) {
    if (child.type === 'html' && typeof child.value === 'string' && BR_HTML_RE.test(child.value.trim())) {
      nextChildren.push({ type: 'break' });
      changed = true;
      continue;
    }

    if (canSplitText && child.type === 'text' && typeof child.value === 'string' && child.value.includes('\n')) {
      const parts = child.value.split(/\r?\n/);
      for (let i = 0; i < parts.length; i++) {
        if (parts[i]) nextChildren.push({ type: 'text', value: parts[i] });
        if (i < parts.length - 1) nextChildren.push({ type: 'break' });
      }
      changed = true;
      continue;
    }

    transformNode(child);
    nextChildren.push(child);
  }

  if (changed) {
    node.children = nextChildren;
  }
}

/**
 * Preserves soft single-newline breaks and safe <br> tags (common in AI output & GFM tables)
 * while keeping raw HTML stripped via react-markdown's skipHtml.
 */
export function remarkChatBreaks() {
  return (tree: MdastNode) => {
    transformNode(tree);
  };
}
