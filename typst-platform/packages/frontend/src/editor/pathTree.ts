export interface TreeNode<T> {
  name: string;
  fullPath: string;
  isFolder: boolean;
  file?: T;
  children: TreeNode<T>[];
}

export function buildFileTree<T>(files: T[], pathOf: (file: T) => string, folders: string[] = []): TreeNode<T>[] {
  const root: TreeNode<T> = { name: '', fullPath: '', isFolder: true, children: [] };
  const ensureFolder = (path: string): TreeNode<T> => {
    let node = root;
    for (const part of path.split('/').filter(Boolean)) {
      let child = node.children.find((item) => item.isFolder && item.name === part);
      if (!child) {
        child = {
          name: part,
          fullPath: node.fullPath ? `${node.fullPath}/${part}` : part,
          isFolder: true,
          children: [],
        };
        node.children.push(child);
      }
      node = child;
    }
    return node;
  };

  for (const folder of folders) if (folder) ensureFolder(folder);
  for (const file of files) {
    const fullPath = pathOf(file);
    const parts = fullPath.split('/').filter(Boolean);
    const name = parts.pop();
    if (!name) continue;
    const parent = ensureFolder(parts.join('/'));
    parent.children.push({ name, fullPath, isFolder: false, file, children: [] });
  }

  const sort = (node: TreeNode<T>) => {
    node.children.sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      return a.isFolder ? a.name.localeCompare(b.name) : 0;
    });
    for (const child of node.children) if (child.isFolder) sort(child);
  };
  sort(root);
  return root.children;
}
