import React, { useState, useEffect } from 'react';
import { Button, App, Tooltip } from 'antd';
import { AudioOutlined, LoadingOutlined } from '@ant-design/icons';
import { startRecording, finishRecording, getState, subscribe } from '../utils/voiceLoop.js';
import { useStore } from '../store.js';

// 麦克风按钮:点一下开始录音,再点结束并转写→填入输入框。
// 与自动闭环共用 voiceLoop 控制器(同一时刻只有一路在录)。
export default function MicButton() {
  const [state, setState] = useState(getState()); // idle | recording | transcribing
  const setInputValue = useStore((s) => s.setInputValue);
  const { message } = App.useApp();

  useEffect(() => subscribe(setState), []);

  async function onClick() {
    if (state === 'transcribing') return;
    if (state === 'recording') {
      const text = await finishRecording();
      if (!text) { message.warning('没听清,再说一次'); return; }
      const prev = useStore.getState().getInputValue();
      setInputValue(prev ? `${prev} ${text}` : text);
      return;
    }
    // idle → 开始录音(手动模式,再次点击结束)
    try {
      await startRecording({ auto: false });
    } catch (e) {
      message.error('无法访问麦克风,请在系统设置里授权');
    }
  }

  const isRecording = state === 'recording';
  const isTranscribing = state === 'transcribing';
  const tooltip = isRecording
    ? '正在录音，点击结束并转写'
    : isTranscribing
      ? '录音已结束，正在转写，请稍候'
      : '语音输入：点击开始录音';
  const ariaLabel = isRecording
    ? '结束录音并转写，当前正在录音'
    : isTranscribing
      ? '语音转写中，请稍候'
      : '开始语音输入';

  return (
    <Tooltip title={tooltip}>
      <span className="composer-action-tooltip-anchor">
        <Button
          className={`composer-state-button composer-voice-button is-${state}`}
          type={isRecording ? 'primary' : 'default'}
          danger={isRecording}
          icon={isTranscribing ? <LoadingOutlined /> : <AudioOutlined />}
          onClick={onClick}
          disabled={isTranscribing}
          aria-label={ariaLabel}
          aria-pressed={isRecording}
          aria-busy={isTranscribing}
        >
          <span className="composer-state-button__label" aria-hidden="true">
            {isRecording ? '录音中' : isTranscribing ? '转写中' : '语音'}
          </span>
        </Button>
      </span>
    </Tooltip>
  );
}
