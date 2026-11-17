import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { mdBlock } from '../utils/markdown.js';
import { openLink } from '../utils/openLink.js';

// Markdown 渲染视图：内置编辑器与文档工作区共用。
// - 先把 mdBlock 的结果一次性写入；有 mermaid 图表时再异步替换成 SVG。
// - 滚动位置跨内容刷新保留，避免每次输入都跳回顶部。
export default function MarkdownPreview({ content, theme, className = 'code-markdown-preview' }) {
  const previewRef = useRef(null);
  const scrollTopRef = useRef(0);
  const renderSeqRef = useRef(0);
  const baseHtml = useMemo(() => mdBlock(content), [content]);
  const [renderedHtml, setRenderedHtml] = useState(baseHtml);

  useLayoutEffect(() => {
    if (previewRef.current) previewRef.current.scrollTop = scrollTopRef.current;
  }, [renderedHtml]);

  useEffect(() => {
    const root = document.createElement('div');
    root.innerHTML = baseHtml;
    const nodes = [...root.querySelectorAll('.md-mermaid')];
    setRenderedHtml(baseHtml);
    if (!nodes.length) return undefined;
    const renderSeq = ++renderSeqRef.current;
    import('mermaid').then(async ({ default: mermaid }) => {
      if (renderSeq !== renderSeqRef.current) return;
      mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: theme === 'vs-dark' ? 'dark' : 'default' });
      for (const [index, node] of nodes.entries()) {
        const source = node.textContent || '';
        try {
          const { svg, bindFunctions } = await mermaid.render(`msg-agent-mermaid-${renderSeq}-${index}`, source);
          if (renderSeq !== renderSeqRef.current) return;
          node.innerHTML = svg;
          node.classList.remove('is-error');
          bindFunctions?.(node);
        } catch (error) {
          if (renderSeq !== renderSeqRef.current) return;
          node.classList.add('is-error');
          node.textContent = `Mermaid 渲染失败：${error?.message || '图表语法错误'}`;
        }
      }
      if (renderSeq === renderSeqRef.current) setRenderedHtml(root.innerHTML);
    }).catch(() => {});
    return () => { renderSeqRef.current += 1; };
  }, [baseHtml, theme]);

  return (
    <article
      ref={previewRef}
      className={`markdown-body ${className}`.trim()}
      tabIndex={0}
      onClick={(event) => {
        const link = event.target.closest('a.md-link');
        const href = link?.dataset.href;
        if (!href) return;
        event.preventDefault();
        openLink(href);
      }}
      dangerouslySetInnerHTML={{ __html: renderedHtml }}
      onScroll={(event) => { scrollTopRef.current = event.currentTarget.scrollTop; }}
    />
  );
}
