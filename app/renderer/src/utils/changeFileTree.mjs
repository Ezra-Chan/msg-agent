// 参考 VS Code：只有单个子目录时把连续路径合并成一个文件夹节点，
// 避免单文件改动出现多层只有一个子节点的树。
function compactDirectories(nodes) {
  return nodes.map((node) => {
    if (node.isLeaf) return node;
    let current = { ...node, children: compactDirectories(node.children) };
    while (current.children.length === 1 && !current.children[0].isLeaf) {
      const [child] = current.children;
      current = {
        ...current,
        name: `${current.name}/${child.name}`,
        path: child.path,
        children: child.children,
      };
    }
    return current;
  });
}

export function buildChangeFileTree(files = []) {
  const roots = [];
  const directories = new Map();

  for (const file of files) {
    const parts = String(file.path || '').split('/').filter(Boolean);
    let children = roots;
    let parentPath = '';
    parts.forEach((name, index) => {
      const currentPath = parentPath ? `${parentPath}/${name}` : name;
      const isLeaf = index === parts.length - 1;
      if (isLeaf) {
        children.push({ key: file.path, name, path: file.path, isLeaf: true, file });
      } else {
        let directory = directories.get(currentPath);
        if (!directory) {
          directory = { key: `directory:${currentPath}`, name, path: currentPath, isLeaf: false, children: [] };
          directories.set(currentPath, directory);
          children.push(directory);
        }
        children = directory.children;
      }
      parentPath = currentPath;
    });
  }

  return compactDirectories(roots);
}
