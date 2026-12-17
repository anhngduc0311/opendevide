import React, { useState } from 'react';
import { Check, Copy, FileInput, CornerDownLeft } from 'lucide-react';

interface MarkdownViewProps {
  content: string;
  onInsertCode?: (code: string) => void;
  onApplyCode?: (code: string) => void;
}

interface ParsedBlock {
  type: 'code' | 'text';
  lang?: string;
  content: string;
}

function parseBlocks(raw: string): ParsedBlock[] {
  const blocks: ParsedBlock[] = [];
  const regex = /```([a-zA-Z0-9_+#.-]*)\r?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      blocks.push({ type: 'text', content: raw.slice(lastIndex, match.index) });
    }
    blocks.push({
      type: 'code',
      lang: match[1] || 'text',
      content: match[2].replace(/\r?\n$/, ''),
    });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < raw.length) {
    // Handle still-streaming unclosed fence
    const tail = raw.slice(lastIndex);
    const openFence = tail.match(/^([\s\S]*?)```([a-zA-Z0-9_+#.-]*)\r?\n([\s\S]*)$/);
    if (openFence) {
      if (openFence[1]) blocks.push({ type: 'text', content: openFence[1] });
      blocks.push({ type: 'code', lang: openFence[2] || 'text', content: openFence[3] });
    } else {
      blocks.push({ type: 'text', content: tail });
    }
  }

  return blocks;
}

function renderInline(text: string): React.ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={idx} className="md-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={idx}>{part.slice(1, -1)}</em>;
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function CodeBlock({
  lang,
  code,
  onInsertCode,
  onApplyCode,
}: {
  lang: string;
  code: string;
  onInsertCode?: (code: string) => void;
  onApplyCode?: (code: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span className="md-code-lang">{lang}</span>
        <div className="md-code-actions">
          {onInsertCode && (
            <button type="button" className="md-code-btn" onClick={() => onInsertCode(code)} title="Insert at cursor">
              <CornerDownLeft size={12} />
              <span>Insert</span>
            </button>
          )}
          {onApplyCode && (
            <button type="button" className="md-code-btn" onClick={() => onApplyCode(code)} title="Replace active editor content">
              <FileInput size={12} />
              <span>Apply</span>
            </button>
          )}
          <button type="button" className="md-code-btn" onClick={handleCopy} title="Copy code">
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>
      <pre className="md-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export const MarkdownView: React.FC<MarkdownViewProps> = ({ content, onInsertCode, onApplyCode }) => {
  const blocks = parseBlocks(content);

  return (
    <div className="md-root">
      {blocks.map((block, bIdx) => {
        if (block.type === 'code') {
          return (
            <CodeBlock
              key={bIdx}
              lang={block.lang || 'text'}
              code={block.content}
              onInsertCode={onInsertCode}
              onApplyCode={onApplyCode}
            />
          );
        }

        const lines = block.content.split(/\r?\n/);
        return (
          <div key={bIdx} className="md-text-segment">
            {lines.map((line, lIdx) => {
              if (!line.trim()) return <div key={lIdx} className="md-spacer" />;
              if (line.startsWith('### ')) {
                return <h4 key={lIdx} className="md-h3">{renderInline(line.slice(4))}</h4>;
              }
              if (line.startsWith('## ')) {
                return <h3 key={lIdx} className="md-h2">{renderInline(line.slice(3))}</h3>;
              }
              if (line.startsWith('# ')) {
                return <h2 key={lIdx} className="md-h1">{renderInline(line.slice(2))}</h2>;
              }
              if (/^\s*[-*]\s+/.test(line)) {
                return (
                  <div key={lIdx} className="md-list-item">
                    <span className="md-bullet">•</span>
                    <span>{renderInline(line.replace(/^\s*[-*]\s+/, ''))}</span>
                  </div>
                );
              }
              const orderedMatch = line.match(/^\s*(\d+\.)\s+(.*)$/);
              if (orderedMatch) {
                return (
                  <div key={lIdx} className="md-list-item">
                    <span className="md-bullet">{orderedMatch[1]}</span>
                    <span>{renderInline(orderedMatch[2])}</span>
                  </div>
                );
              }
              return (
                <p key={lIdx} className="md-p">
                  {renderInline(line)}
                </p>
              );
            })}
          </div>
        );
      })}
    </div>
  );
};
