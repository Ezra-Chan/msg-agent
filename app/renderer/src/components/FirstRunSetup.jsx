import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, App, Button, Flex, Modal, Progress, Typography } from 'antd';
import { CheckCircleFilled, CloseCircleFilled, LoadingOutlined, MinusCircleOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import { downloadDetail, installPercent } from '../utils/installProgress.js';

const { Text } = Typography;

const STEP = Object.freeze({
  PENDING: 'pending',
  RUNNING: 'running',
  DONE: 'done',
  FAILED: 'failed',
  SKIPPED: 'skipped',
});

const STEP_KEYS = Object.freeze(['jdModels', 'joycodeInstall', 'joycodeLogin', 'joycodeModels']);
const STEP_TITLES = Object.freeze({
  jdModels: '同步京东模型授权',
  joycodeInstall: '安装 JoyCode CLI',
  joycodeLogin: '登录 JoyCode',
  joycodeModels: '同步 JoyCode 网关模型',
});

function createSteps() {
  return Object.fromEntries(STEP_KEYS.map((key) => [key, { status: STEP.PENDING }]));
}

function StepIcon({ status }) {
  if (status === STEP.DONE) return <CheckCircleFilled style={{ color: 'var(--ant-color-success)' }} />;
  if (status === STEP.FAILED) return <CloseCircleFilled style={{ color: 'var(--ant-color-error)' }} />;
  if (status === STEP.RUNNING) return <LoadingOutlined spin style={{ color: 'var(--ant-color-primary)' }} />;
  if (status === STEP.SKIPPED) return <MinusCircleOutlined style={{ color: 'var(--ant-color-text-quaternary)' }} />;
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-block',
        width: 14,
        height: 14,
        borderRadius: '50%',
        border: '1px solid var(--ant-color-border)',
      }}
    />
  );
}

// 首次登录后自动完成初始化：同步京东模型授权 → 安装 JoyCode CLI → 登录 JoyCode → 同步 JoyCode 网关模型。
// 任一环节失败会保留当前状态并允许重试；全部完成（或当前平台不支持 JoyCode）后写入 completedAt。
export default function FirstRunSetup({ user }) {
  const { message } = App.useApp();
  const cfg = useStore((state) => state.cfg);
  const setCfg = useStore((state) => state.setCfg);
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState(createSteps);
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState('');
  const [installProgress, setInstallProgress] = useState(null);
  const runIdRef = useRef(0);
  const runningRef = useRef(false);
  const triggeredRef = useRef(false);
  const dismissedRef = useRef(false);

  const markCompleted = useCallback(async () => {
    const current = useStore.getState().cfg || {};
    const next = await window.agent.setConfig({
      firstRunSetup: {
        ...(current.firstRunSetup || {}),
        version: 1,
        completedAt: Date.now(),
      },
    });
    if (next) setCfg(next);
    return next;
  }, [setCfg]);

  const run = useCallback(async () => {
    if (runningRef.current || !window.agent?.syncJdGatewayModels) return;
    runningRef.current = true;
    const runId = runIdRef.current + 1;
    runIdRef.current = runId;
    const alive = () => runIdRef.current === runId;
    const statuses = Object.fromEntries(STEP_KEYS.map((key) => [key, STEP.PENDING]));
    const setStep = (key, status, patch = {}) => {
      statuses[key] = status;
      if (alive()) setSteps((current) => ({ ...current, [key]: { status, ...patch } }));
    };

    setSteps(createSteps());
    setInstallProgress(null);
    setError('');
    setFinished(false);
    setRunning(true);
    setOpen(true);

    let failure = '';
    try {
      setStep('jdModels', STEP.RUNNING, { detail: '正在同步京东模型授权…' });
      try {
        const result = await window.agent.syncJdGatewayModels();
        if (!result?.ok) throw new Error(result?.error || '京东模型同步失败');
        if (result.config) setCfg(result.config);
        const count = result.summary?.modelCount ?? result.config?.jdGateway?.modelCount ?? 0;
        setStep('jdModels', STEP.DONE, { detail: count ? `已同步 ${count} 个授权模型` : '授权模型已同步' });
      } catch (stepError) {
        failure = `京东模型同步失败：${stepError.message}`;
        setStep('jdModels', STEP.FAILED, { error: stepError.message });
      }
      if (!alive()) return;

      let joycodeReady = true;
      setStep('joycodeInstall', STEP.RUNNING, { detail: '正在检测 JoyCode CLI…' });
      try {
        const runtimeStatus = await window.agent.runtimeStatus(['joycode']);
        const runtime = (runtimeStatus?.runtimes || []).find((item) => item.id === 'joycode');
        if (runtime?.supported === false) {
          setStep('joycodeInstall', STEP.SKIPPED, { detail: runtime.error || '当前平台不支持 JoyCode CLI' });
          setStep('joycodeLogin', STEP.SKIPPED, { detail: 'JoyCode CLI 当前平台不可用' });
          setStep('joycodeModels', STEP.SKIPPED, { detail: 'JoyCode CLI 当前平台不可用' });
          joycodeReady = false;
        } else if (runtime?.installed) {
          setStep('joycodeInstall', STEP.DONE, { detail: `已安装${runtime.version ? ` ${runtime.version}` : ''}` });
        } else {
          const operationId = crypto.randomUUID();
          setStep('joycodeInstall', STEP.RUNNING, { detail: '正在从京东 npm 源安装 JoyCode CLI…' });
          const removeProgress = window.agent.onRuntimeInstallProgress?.((progress) => {
            if (!progress || progress.operationId !== operationId) return;
            setInstallProgress(progress);
            setStep('joycodeInstall', STEP.RUNNING, { detail: progress.step || '正在安装 JoyCode CLI…' });
          });
          try {
            const result = await window.agent.updateRuntimes(['joycode'], operationId);
            if (!result?.ok) throw new Error(result?.error || 'JoyCode CLI 安装失败');
          } finally {
            removeProgress?.();
          }
          const latest = await window.agent.runtimeStatus(['joycode']);
          const installed = (latest?.runtimes || []).find((item) => item.id === 'joycode');
          if (!installed?.installed) throw new Error('安装完成后仍未检测到 JoyCode CLI');
          setInstallProgress(null);
          setStep('joycodeInstall', STEP.DONE, { detail: `已安装${installed.version ? ` ${installed.version}` : ''}` });
        }
      } catch (stepError) {
        failure = `JoyCode CLI 安装失败：${stepError.message}`;
        setStep('joycodeInstall', STEP.FAILED, { error: stepError.message });
        setStep('joycodeLogin', STEP.SKIPPED, { detail: 'JoyCode CLI 不可用' });
        setStep('joycodeModels', STEP.SKIPPED, { detail: 'JoyCode CLI 不可用' });
        joycodeReady = false;
      }
      if (!alive()) return;

      if (joycodeReady) {
        setStep('joycodeLogin', STEP.RUNNING, { detail: '正在检查 JoyCode 登录状态…' });
        try {
          const loginState = await window.agent.joycodeLoginStatus();
          if (loginState?.ok && loginState.loggedIn) {
            setStep('joycodeLogin', STEP.DONE, { detail: '已登录' });
          } else {
            if (!loginState?.ok) throw new Error(loginState?.error || '无法读取 JoyCode 登录状态');
            setStep('joycodeLogin', STEP.RUNNING, { detail: '已打开登录页，请在浏览器中完成登录…' });
            const result = await window.agent.loginJoycodeGateway();
            if (!result?.ok) throw new Error(result?.error || 'JoyCode 登录未完成');
            setStep('joycodeLogin', STEP.DONE, { detail: '登录完成' });
          }
        } catch (stepError) {
          failure = `JoyCode 登录未完成：${stepError.message}`;
          setStep('joycodeLogin', STEP.FAILED, { error: stepError.message });
          setStep('joycodeModels', STEP.SKIPPED, { detail: '需要先完成 JoyCode 登录' });
          joycodeReady = false;
        }
      }
      if (!alive()) return;

      if (joycodeReady) {
        setStep('joycodeModels', STEP.RUNNING, { detail: '正在同步 JoyCode 网关模型…' });
        try {
          const result = await window.agent.syncJoycodeGatewayModels();
          if (!result?.ok) throw new Error(result?.error || 'JoyCode 网关模型同步失败');
          if (result.config) setCfg(result.config);
          const count = result.summary?.modelCount ?? 0;
          setStep('joycodeModels', STEP.DONE, { detail: count ? `已同步 ${count} 个模型` : '网关模型已同步' });
        } catch (stepError) {
          failure = `JoyCode 网关模型同步失败：${stepError.message}`;
          setStep('joycodeModels', STEP.FAILED, { error: stepError.message });
        }
      }
      if (!alive()) return;

      const complete = STEP_KEYS.every((key) => [STEP.DONE, STEP.SKIPPED].includes(statuses[key]));
      if (complete) {
        try {
          await markCompleted();
          if (alive()) setFinished(true);
        } catch (saveError) {
          if (alive()) setError(`初始化已完成，但保存状态失败：${saveError.message}`);
        }
      } else {
        setError(failure || '部分步骤未完成，请重试。');
      }
    } finally {
      if (alive()) {
        setRunning(false);
        runningRef.current = false;
      }
    }
  }, [markCompleted, setCfg]);

  useEffect(() => {
    if (!user || !cfg || window.agent?.platform === undefined) return;
    if (new URLSearchParams(window.location.search).get('window') === 'app-preview') return;
    if (cfg.firstRunSetup?.completedAt) return;
    if (triggeredRef.current || dismissedRef.current) return;
    triggeredRef.current = true;
    run();
  }, [user, cfg, run]);

  useEffect(() => {
    const restart = () => {
      if (!user) {
        message.warning('请先登录京东账号');
        return;
      }
      dismissedRef.current = false;
      run();
    };
    window.addEventListener('msg-agent:first-run-setup:restart', restart);
    return () => window.removeEventListener('msg-agent:first-run-setup:restart', restart);
  }, [user, run, message]);

  const dismiss = () => {
    dismissedRef.current = true;
    setOpen(false);
  };

  const completedCount = STEP_KEYS.filter((key) => [STEP.DONE, STEP.SKIPPED].includes(steps[key].status)).length;
  let percent = Math.round((completedCount / STEP_KEYS.length) * 100);
  if (steps.joycodeInstall.status === STEP.RUNNING && installProgress) {
    percent = Math.min(99, Math.round(((1 + installPercent(installProgress) / 100) / STEP_KEYS.length) * 100));
  }

  const footer = running ? null : finished ? (
    <Button type="primary" onClick={() => setOpen(false)}>完成</Button>
  ) : error ? (
    <Flex gap={8} justify="flex-end">
      <Button onClick={dismiss}>稍后（下次启动再试）</Button>
      <Button type="primary" onClick={run}>重试</Button>
    </Flex>
  ) : null;

  return (
    <Modal
      open={open}
      title="首次使用初始化"
      footer={footer}
      closable={false}
      maskClosable={false}
      keyboard={false}
      zIndex={1300}
      width={560}
      centered
    >
      <Flex vertical gap={14}>
        <Text type="secondary">首次使用需要完成以下配置，登录后会自动执行；安装和同步过程请保持应用运行。</Text>
        <Flex vertical gap={10}>
          {STEP_KEYS.map((key) => {
            const step = steps[key];
            return (
              <Flex key={key} align="flex-start" gap={10}>
                <span style={{ display: 'inline-flex', marginTop: 3 }}><StepIcon status={step.status} /></span>
                <Flex vertical gap={2} style={{ minWidth: 0, flex: 1 }}>
                  <Text strong={step.status === STEP.RUNNING}>{STEP_TITLES[key]}</Text>
                  {step.detail ? <Text type="secondary" style={{ fontSize: 12 }}>{step.detail}</Text> : null}
                  {step.error ? <Text type="danger" style={{ fontSize: 12 }}>{step.error}</Text> : null}
                  {key === 'joycodeInstall' && installProgress && step.status !== STEP.DONE ? (
                    <Flex vertical gap={2} style={{ marginTop: 4 }}>
                      <Progress
                        percent={installPercent(installProgress)}
                        size="small"
                        status={step.status === STEP.FAILED ? 'exception' : 'active'}
                      />
                      {downloadDetail(installProgress) ? (
                        <Text type="secondary" style={{ fontSize: 12 }}>{downloadDetail(installProgress)}</Text>
                      ) : null}
                    </Flex>
                  ) : null}
                </Flex>
              </Flex>
            );
          })}
        </Flex>
        <Progress
          percent={percent}
          size="small"
          status={error ? 'exception' : finished ? 'success' : 'active'}
        />
        {finished ? (
          <Alert type="success" showIcon title="初始化完成" description="模型和 JoyCode 配置已就绪，可以直接开始使用。" />
        ) : null}
        {error ? (
          <Alert type="warning" showIcon title="初始化未全部完成" description={error} />
        ) : null}
      </Flex>
    </Modal>
  );
}
