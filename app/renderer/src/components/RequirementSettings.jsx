import React, { useEffect, useState } from 'react';
import { Alert, Empty, Flex, Select, Typography } from 'antd';
import RequirementManager from './RequirementManager.jsx';

export default function RequirementSettings(props) {
  const [projects, setProjects] = useState([]);
  const [projectId, setProjectId] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    window.agent.listProjects().then((result) => {
      if (cancelled) return;
      const items = result.projects || [];
      setProjects(items);
      setProjectId((current) => items.some((item) => item.id === current) ? current : items[0]?.id || null);
    }).catch((failure) => { if (!cancelled) setError(failure.message); });
    return () => { cancelled = true; };
  }, []);

  return <Flex vertical gap={16}>
    <Flex align="center" gap={12}>
      <Typography.Text>所属项目</Typography.Text>
      <Select
        aria-label="需求所属项目"
        style={{ minWidth: 240 }}
        value={projectId}
        onChange={setProjectId}
        options={projects.map((item) => ({ value: item.id, label: item.name || item.id }))}
        placeholder="选择项目"
      />
    </Flex>
    {error && <Alert type="error" title={error} />}
    {projectId
      ? <RequirementManager key={projectId} inline projectId={projectId} {...props} />
      : !error && <Empty description="暂无项目，请先在项目管理中添加" />}
  </Flex>;
}
