import React, { useState } from 'react';
import { App, Button, Input, Tag } from 'antd';
import { mdInline } from '../utils/markdown.js';
import { useStore } from '../store.js';

// needs_input 多问题选择：每题选一个，全部选完出现「提交」按钮，点了才一起发送。
// 普通任务卡与全局助理共用一个组件，保证两处交互一致。
export default function NeedsInput({ questions, convId, messageId, onSubmit }) {
  const [picks, setPicks] = useState({});     // 问题idx -> 选中项的 label
  const [customs, setCustoms] = useState({}); // 问题idx -> 自定义输入文本
  const [customOn, setCustomOn] = useState({}); // 问题idx -> 是否展开自定义输入
  const [submitting, setSubmitting] = useState(false);
  const { message: messageApi } = App.useApp();

  // 归一化选项：兼容旧数据(纯字符串)与新结构 {label,desc,recommended}
  const normOptions = (q) => {
    if (typeof q !== 'object' || !Array.isArray(q.options)) return [];
    return q.options.map((o) => (typeof o === 'string' ? { label: o, desc: '', recommended: false } : o));
  };
  const withOptions = questions.filter((q) => normOptions(q).length);
  // 每题的答案:选了选项 → picks[i];开了自定义且填了内容 → customs[i]。两者取其一即"已答"
  const answerOf = (i) => {
    if (!normOptions(questions[i]).length) return customs[i] && customs[i].trim() ? customs[i].trim() : null;
    return (customOn[i] && customs[i] && customs[i].trim()) ? customs[i].trim() : (picks[i] != null ? picks[i] : null);
  };
  const allPicked = questions.length > 0 && questions.every((q, i) => answerOf(i) != null);

  async function submit() {
    const answered = questions.map((q, i) => ({ q, ans: answerOf(i) })).filter((x) => x.ans != null);
    const text = (answered.length === 1 && withOptions.length === 1)
      ? answered[0].ans
      : answered.map(({ q, ans }) => `${(typeof q === 'string' ? q : q.text || '').trim()}：${ans}`).join('\n');
    const answers = answered.map(({ q, ans }) => ({
      questionId: typeof q === 'object' ? q.id || null : null,
      question: typeof q === 'string' ? q : q.text || '',
      answer: ans,
    }));
    setSubmitting(true);
    try {
      if (onSubmit) await onSubmit({ text, answers });
      else await useStore.getState().submitMessage(convId, text, [], false, {
        replyToMessageId: messageId,
        questionId: answers.length === 1 ? answers[0].questionId : null,
        answers,
      });
    } catch (error) {
      messageApi.error(error.message || '答案提交失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div style={{ background: 'var(--ant-color-warning-bg)', border: '1px solid var(--ant-color-warning-border)', borderRadius: 8, padding: '10px 12px', marginBottom: 8 }}>
      <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>🙋 需要你拍板才能继续</div>
      {questions.map((q, i) => {
        const text = typeof q === 'string' ? q : (q.text || '');
        const options = normOptions(q);
        return (
          <div key={i} style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 6 }}>
              {withOptions.length > 1 ? `${i + 1}. ` : ''}<span dangerouslySetInnerHTML={{ __html: mdInline(text) }} />
            </div>
            {options.length ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {options.map((o, j) => {
                  const active = picks[i] === o.label && !customOn[i];
                  return (
                    <div key={j} onClick={() => { setPicks((p) => ({ ...p, [i]: o.label })); setCustomOn((c) => ({ ...c, [i]: false })); }}
                      style={{
                        cursor: 'pointer',
                        border: `1px solid ${active ? 'var(--ant-color-primary)' : 'var(--ant-color-border)'}`,
                        background: active ? 'var(--ant-color-primary-bg)' : 'var(--ant-color-bg-container)',
                        borderRadius: 8, padding: '8px 10px', transition: 'border-color .15s, background .15s',
                      }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                        <span style={{
                          width: 14, height: 14, borderRadius: '50%', flex: '0 0 auto', boxSizing: 'border-box',
                          border: `2px solid ${active ? 'var(--ant-color-primary)' : 'var(--ant-color-border)'}`,
                          background: active ? 'var(--ant-color-primary)' : 'transparent',
                          boxShadow: active ? 'inset 0 0 0 2px var(--ant-color-bg-container)' : 'none',
                        }} />
                        <div style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: active ? 600 : 500, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          {o.label}
                          {o.recommended ? <Tag color="green" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', padding: '0 5px' }}>推荐</Tag> : null}
                        </div>
                      </div>
                      {o.desc ? <div style={{ fontSize: 12, color: 'var(--ant-color-text-tertiary)', marginTop: 3, marginLeft: 23, lineHeight: 1.5 }}>{o.desc}</div> : null}
                    </div>
                  );
                })}
                {/* 自定义输入:每题都可以不选预设、自己填 */}
                <div onClick={() => setCustomOn((c) => ({ ...c, [i]: true }))}
                  style={{
                    cursor: 'pointer',
                    border: `1px solid ${customOn[i] ? 'var(--ant-color-primary)' : 'var(--ant-color-border)'}`,
                    background: customOn[i] ? 'var(--ant-color-primary-bg)' : 'var(--ant-color-bg-container)',
                    borderRadius: 8, padding: '8px 10px', transition: 'border-color .15s, background .15s',
                  }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                    <span style={{
                      width: 14, height: 14, borderRadius: '50%', flex: '0 0 auto', boxSizing: 'border-box',
                      border: `2px solid ${customOn[i] ? 'var(--ant-color-primary)' : 'var(--ant-color-border)'}`,
                      background: customOn[i] ? 'var(--ant-color-primary)' : 'transparent',
                      boxShadow: customOn[i] ? 'inset 0 0 0 2px var(--ant-color-bg-container)' : 'none',
                    }} />
                    <div style={{ fontSize: 13, fontWeight: customOn[i] ? 600 : 500 }}>其他(自己填)</div>
                  </div>
                  {customOn[i] ? (
                    <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} size="small" style={{ marginTop: 6 }}
                      placeholder="输入你的答案…" value={customs[i] || ''} autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setCustoms((c) => ({ ...c, [i]: e.target.value }))} />
                  ) : null}
                </div>
              </div>
            ) : (
              <Input.TextArea
                autoSize={{ minRows: 1, maxRows: 4 }}
                size="small"
                placeholder="输入你的答案…"
                value={customs[i] || ''}
                onChange={(e) => setCustoms((current) => ({ ...current, [i]: e.target.value }))}
              />
            )}
          </div>
        );
      })}
      {questions.length ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 4 }}>
          <Button type="primary" size="small" loading={submitting} disabled={!allPicked} onClick={submit}>提交</Button>
          <span style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)' }}>
          {allPicked ? '点提交发送答案' : '请回答每个问题'}
          </span>
        </div>
      ) : null}
    </div>
  );
}
