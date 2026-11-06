import React, { useMemo } from 'react';
import { Button, Dropdown, Tree, Tooltip } from 'antd';
import { FileOutlined, FolderOutlined } from '@ant-design/icons';
import { buildChangeFileTree } from '../utils/changeFileTree.mjs';

function splitPath(path) {
  const index = path.lastIndexOf('/');
  if (index < 0) return { name: path, dir: '' };
  return { name: path.slice(index + 1), dir: path.slice(0, index) };
}

function ChangeFileRow({ file, label, tree = false, activePath, action, actionTitle, actionIcon, stageBusy, getStatus, getFileMenu, onOpen, onStage }) {
  const status = getStatus(file);
  const busyKey = `${action}:${file.path}`;
  const { name, dir } = splitPath(label);
  return <Dropdown menu={getFileMenu(file)} trigger={['contextMenu']}>
    <div className={`code-change-file ${status.className}${activePath === file.path ? ' is-active' : ''}`}>
      <button type="button" className={`code-change-file-main${tree ? ' is-tree' : ''}`} title={`${status.label}：${file.path}`} onClick={() => onOpen(file)}>
        <span className="code-change-path">
          <span className="code-change-name">{name}</span>
          {!tree && dir ? <span className="code-change-dir" title={dir}>{dir}</span> : null}
        </span>
        <span className="code-change-stats">
          {file.added > 0 && <span className="code-change-added">+{file.added}</span>}
          {file.deleted > 0 && <span className="code-change-deleted">-{file.deleted}</span>}
        </span>
        <span className={`code-change-status ${status.className}`} title={status.label}>{file.status}</span>
      </button>
      <Tooltip title={`${actionTitle}此文件`}>
        <Button
          className="code-change-stage-button"
          type="text"
          size="small"
          icon={actionIcon}
          disabled={!!stageBusy && stageBusy !== busyKey}
          loading={stageBusy === busyKey}
          onClick={() => onStage(action, file)}
        />
      </Tooltip>
    </div>
  </Dropdown>;
}

export default function ChangeFileList({ files, tree, activePath, action, actionTitle, actionIcon, stageBusy, getStatus, getFileMenu, onOpen, onStage }) {
  const treeData = useMemo(() => buildChangeFileTree(files), [files]);
  if (!tree) {
    return files.map((file) => <ChangeFileRow
      key={file.path}
      file={file}
      label={file.path}
      activePath={activePath}
      action={action}
      actionTitle={actionTitle}
      actionIcon={actionIcon}
      stageBusy={stageBusy}
      getStatus={getStatus}
      getFileMenu={getFileMenu}
      onOpen={onOpen}
      onStage={onStage}
    />);
  }

  return <Tree
    className="code-change-tree code-file-tree"
    blockNode
    defaultExpandAll
    selectable={false}
    showIcon
    icon={(node) => node.isLeaf
      ? <span className="code-change-file-icon"><FileOutlined /></span>
      : <FolderOutlined />}
    treeData={treeData}
    titleRender={(node) => node.isLeaf
      ? <ChangeFileRow
        file={node.file}
        label={node.name}
        tree
        activePath={activePath}
        action={action}
        actionTitle={actionTitle}
        actionIcon={actionIcon}
        stageBusy={stageBusy}
        getStatus={getStatus}
        getFileMenu={getFileMenu}
        onOpen={onOpen}
        onStage={onStage}
      />
      : <span className="code-change-directory" title={node.name}>{node.name}</span>}
  />;
}
