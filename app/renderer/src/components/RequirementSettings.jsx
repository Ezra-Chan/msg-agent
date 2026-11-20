import React, { useEffect, useState } from 'react';
import { Alert, Flex } from 'antd';
import RequirementManager from './RequirementManager.jsx';

export default function RequirementSettings(props) {
  const [projects, setProjects] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    window.agent.listProjects().then((result) => {
      if (cancelled) return;
      const items = result.projects || [];
      setProjects(items);
    }).catch((failure) => { if (!cancelled) setError(failure.message); });
    return () => { cancelled = true; };
  }, []);

  return <Flex vertical gap={16}>
    {error && <Alert type="error" title={error} />}
    <RequirementManager inline projects={projects} {...props} />
  </Flex>;
}
