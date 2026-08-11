import React, { useEffect, useState } from 'react';
import { Button, Card, Col, Empty, Progress, Row, Spin, Statistic, Typography } from 'antd';
import { fmtTokens } from '../utils/format.js';

const { Text } = Typography;

function RateCard({ title, value, detail }) {
  const percent = value == null ? 0 : value;
  return (
    <Card size="small">
      <Statistic title={title} value={value == null ? '—' : value} suffix={value == null ? '' : '%'} />
      <Progress percent={percent} showInfo={false} size="small" />
      <Text type="secondary" style={{ fontSize: 12 }}>{detail}</Text>
    </Card>
  );
}

export default function MetricsPanel() {
  const [metrics, setMetrics] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      setMetrics(await window.agent.getMetrics(30));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  if (loading && !metrics) return <div style={{ padding: 32, textAlign: 'center' }}><Spin /></div>;
  if (!metrics) return <Empty description="暂无可观测数据" />;

  const maxHeat = metrics.projectHeat.length ? metrics.projectHeat[0].count : 1;
  return (
    <div style={{ height: '100%', overflowY: 'auto', overflowX: 'hidden', paddingRight: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <Text type="secondary">最近 {metrics.periodDays} 天 · 来自 audit 日志</Text>
        <Button size="small" loading={loading} onClick={load}>刷新</Button>
      </div>
      <Row gutter={[10, 10]}>
        <Col span={12}><RateCard title="路由准确率" value={metrics.routeAccuracy} detail={`${metrics.routedCount} 次路由`} /></Col>
        <Col span={12}><RateCard title="一次成功率" value={metrics.firstPassSuccessRate} detail={`${metrics.completedCount} 次完成`} /></Col>
        <Col span={12}><RateCard title="needs_input 率" value={metrics.needsInputRate} detail={`${metrics.needsInputCount} 次需拍板`} /></Col>
        <Col span={12}>
          <Card size="small" style={{ height: '100%' }}>
            <Statistic title="Token" value={fmtTokens(metrics.tokenTotal)} />
            <Text type="secondary" style={{ fontSize: 12 }}>含实现与 reviewer</Text>
          </Card>
        </Col>
      </Row>
      <Card size="small" title="项目热度" style={{ marginTop: 12 }}>
        {metrics.projectHeat.length ? metrics.projectHeat.map((project) => (
          <div key={project.projectId} style={{ marginBottom: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
              <span>{project.projectId}</span><span>{project.count}</span>
            </div>
            <Progress percent={Math.round((project.count / maxHeat) * 100)} showInfo={false} size="small" />
          </div>
        )) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无项目执行记录" />}
      </Card>
    </div>
  );
}
