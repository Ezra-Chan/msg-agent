import React from 'react';
import RecoveryPanel from './RecoveryPanel.jsx';

export default class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('系统页面渲染失败:', error, info);
  }

  render() {
    if (this.state.error) return <RecoveryPanel error={this.state.error} />;
    return this.props.children;
  }
}
