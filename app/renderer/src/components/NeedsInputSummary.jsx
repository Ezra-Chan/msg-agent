import React from 'react';
import { mdInline } from '../utils/markdown.js';
import { buildNeedsInputSummary } from '../utils/needsInputSummary.mjs';

// 拍板问题回复后，选项卡片会卸载；这里用普通文字保留问题与选项，
// 避免用户回复后回看会话时不知道当时有哪些可选答案。
export default function NeedsInputSummary({ questions }) {
  const summary = buildNeedsInputSummary(questions);
  if (!summary.length) return null;
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ fontSize: 12, color: 'var(--ant-color-text-tertiary)', marginBottom: 4 }}>
        🙋 已回复的拍板选项
      </div>
      {summary.map((item, index) => (
        <div key={index} style={{ marginBottom: index === summary.length - 1 ? 0 : 8 }}>
          <div
            style={{ fontSize: 13, fontWeight: 500, marginBottom: item.options.length ? 3 : 0 }}
            dangerouslySetInnerHTML={{ __html: mdInline(item.text) }}
          />
          {item.options.map((option, optionIndex) => (
            <div
              key={optionIndex}
              style={{ fontSize: 12.5, lineHeight: 1.7, color: 'var(--ant-color-text-secondary)' }}
            >
              · {option.label}
              {option.desc ? <span style={{ color: 'var(--ant-color-text-tertiary)' }}> — {option.desc}</span> : null}
              {option.recommended ? <span style={{ color: 'var(--ant-color-text-tertiary)' }}>（推荐）</span> : null}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
