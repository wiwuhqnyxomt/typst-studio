export interface UploadFileItem {
  file: File;
  relativePath: string;
}

export interface CollectedUpload {
  files: UploadFileItem[];
  emptyDirs: string[];
}

const IGNORED_OS_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

function isIgnoredName(name: string): boolean {
  return IGNORED_OS_FILES.has(name);
}

/** Normalize a FileList from `<input type="file">` or `<input webkitdirectory>`. */
export function collectInputFiles(fileList: FileList | null): UploadFileItem[] {
  if (!fileList) return [];
  const items: UploadFileItem[] = [];
  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];
    if (!file || isIgnoredName(file.name)) continue;
    const relativePath = (file.webkitRelativePath || file.name).replace(/^\/+/, '');
    if (relativePath) items.push({ file, relativePath });
  }
  return items;
}

type EntryLike = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (f: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (success: (entries: EntryLike[]) => void, error?: (err: unknown) => void) => void;
  };
};

async function readAllDirectoryEntries(reader: NonNullable<EntryLike['createReader']> extends () => infer R ? R : never): Promise<EntryLike[]> {
  const all: EntryLike[] = [];
  // Chrome's readEntries returns at most ~100 entries per call; loop until empty.
  while (true) {
    const batch = await new Promise<EntryLike[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    all.push(...batch);
  }
  return all;
}

async function traverseEntry(entry: EntryLike, prefix: string, out: CollectedUpload): Promise<void> {
  if (isIgnoredName(entry.name)) return;
  const rel = prefix ? `${prefix}/${entry.name}` : entry.name;

  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((resolve, reject) => entry.file!(resolve, reject));
    out.files.push({ file, relativePath: rel });
    return;
  }

  if (entry.isDirectory && entry.createReader) {
    const children = await readAllDirectoryEntries(entry.createReader());
    const visibleChildren = children.filter((c) => !isIgnoredName(c.name));
    if (visibleChildren.length === 0) {
      out.emptyDirs.push(rel);
      return;
    }
    for (const child of visibleChildren) {
      await traverseEntry(child, rel, out);
    }
  }
}

/**
 * Extract files and nested folder paths from a drag-and-drop `DataTransfer`.
 * Must capture `webkitGetAsEntry()` synchronously before awaiting because
 * browsers clear `DataTransferItemList` after the drop handler yields.
 */
export async function collectDropEntries(dataTransfer: DataTransfer): Promise<CollectedUpload> {
  const items = dataTransfer.items;
  if (items && items.length > 0) {
    const entries: EntryLike[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i] as DataTransferItem & { webkitGetAsEntry?: () => EntryLike | null };
      if (item.kind !== 'file') continue;
      const entry = item.webkitGetAsEntry?.();
      if (entry) entries.push(entry);
    }
    if (entries.length > 0) {
      const out: CollectedUpload = { files: [], emptyDirs: [] };
      for (const entry of entries) {
        await traverseEntry(entry, '', out);
      }
      return out;
    }
  }
  return { files: collectInputFiles(dataTransfer.files), emptyDirs: [] };
}
