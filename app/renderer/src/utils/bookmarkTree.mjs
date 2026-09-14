export function bookmarkTree(bookmarks) {
  const roots = [];
  const folders = new Map();
  for (const bookmark of bookmarks) {
    let children = roots;
    const parts = String(bookmark.folder || '').split('/').filter(Boolean);
    parts.forEach((name, index) => {
      const path = parts.slice(0, index + 1).join('/');
      if (!folders.has(path)) {
        const folder = { key: `folder:${path}`, title: name, children: [], isLeaf: false };
        folders.set(path, folder);
        children.push(folder);
      }
      children = folders.get(path).children;
    });
    children.push({
      key: `bookmark:${bookmark.id}`,
      title: bookmark.title || bookmark.url,
      url: bookmark.url,
      isLeaf: true,
      bookmark,
    });
  }
  return roots;
}
