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

  return roots;
}
