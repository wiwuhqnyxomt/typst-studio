import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Clipboard,
  Copy,
  Download,
  Eye,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderUp,
  Pencil,
  Trash2,
  Upload,
} from 'lucide-react';
import React, { useMemo, useRef, useState } from 'react';
import type { ProjectFile } from '@typst/shared';
import { SidePanel } from './SidePanel.js';
import { buildFileTree, type TreeNode as FileTreeNode } from './pathTree.js';
import { collectDropEntries, collectInputFiles, type UploadFileItem } from './uploadEntries.js';
import { FiletypeIcon } from '../components/FiletypeIcon.js';
import { ContextMenu, type ContextMenuEntry } from '../components/ContextMenu.js';
import '../components/Controls.css';
import './FileTree.css';

export interface FileTreeProps {
  files: ProjectFile[];
  folders?: string[];
  projectId?: string;
  activeFileId?: string;
  selectedFolder: string;
  folderSelected: boolean;
  onSelectFolder: (path: string) => void;
  previewedFileId?: string;
  onSetPreviewedFile?: (file: ProjectFile) => void;
  onSelectFile: (file: ProjectFile) => void;
  onNewFile?: (targetFolder?: string) => void;
  onNewFolder?: (targetFolder: string) => void;
  onDeleteFile?: (file: ProjectFile) => void;
  onRenameFile?: (file: ProjectFile, newName: string) => void;
  onDuplicateFile?: (file: ProjectFile) => void;
  onUploadFiles?: (items: UploadFileItem[], targetFolder?: string, emptyDirs?: string[]) => void;
  onMoveFile?: (file: ProjectFile, targetFolder: string) => void;
  onDeleteFolder?: (folderPath: string) => void;
  onRenameFolder?: (oldFolderPath: string, newFolderPath: string) => void;
  onInsertReference?: () => void;
}

type TreeNode = FileTreeNode<ProjectFile>;

type InlineEdit =
  | { type: 'newFolder'; parentPath: string; value: string }
  | { type: 'newFile'; parentPath: string; value: string }
  | { type: 'renameFolder'; fullPath: string; originalName: string; value: string }
  | { type: 'renameFile'; file: ProjectFile; originalName: string; value: string }
  | null;

export const FileTree: React.FC<FileTreeProps> = ({
  files,
  folders = [],
  projectId,
  activeFileId,
  selectedFolder,
  folderSelected,
  onSelectFolder,
  previewedFileId,
  onSetPreviewedFile,
  onSelectFile,
  onNewFile,
  onNewFolder,
  onDeleteFile,
  onRenameFile,
  onDuplicateFile,
  onUploadFiles,
  onMoveFile,
  onDeleteFolder,
  onRenameFolder,
  onInsertReference,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetFolderRef = useRef<string | undefined>(undefined);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => {
    try {
      const saved = projectId ? localStorage.getItem(`typst:collapsed-folders:${projectId}`) : null;
      return saved ? new Set(JSON.parse(saved)) : new Set();
    } catch {
      return new Set();
    }
  });
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null);
  const [dragOverRoot, setDragOverRoot] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    items: ContextMenuEntry[];
  } | null>(null);

  const [inlineEdit, setInlineEdit] = useState<InlineEdit>(null);
  const isCommittingRef = useRef(false);

  const startCreateFolder = (parentPath: string = '') => {
    if (parentPath) {
      setCollapsedFolders((prev) => {
        const next = new Set(prev);
        next.delete(parentPath);
        return next;
      });
    }
    setInlineEdit({ type: 'newFolder', parentPath, value: '' });
  };

  const startCreateFile = (parentPath: string = '') => {
    if (parentPath) {
      setCollapsedFolders((prev) => {
        const next = new Set(prev);
        next.delete(parentPath);
        return next;
      });
    }
    onSelectFolder(parentPath);
    setInlineEdit({ type: 'newFile', parentPath, value: '' });
  };

  const startRenameFolder = (fullPath: string, name: string) => {
    setInlineEdit({ type: 'renameFolder', fullPath, originalName: name, value: name });
  };

  const startRenameFile = (file: ProjectFile, name: string) => {
    setInlineEdit({ type: 'renameFile', file, originalName: name, value: name });
  };

  const commitInlineEdit = () => {
    if (isCommittingRef.current || !inlineEdit) return;
    isCommittingRef.current = true;
    const current = inlineEdit;
    setInlineEdit(null);

    try {
      const val = current.value.trim().replace(/^\/+|\/+$/g, '');
      if (!val) return;

      if (current.type === 'newFolder') {
        const fullPath = current.parentPath ? `${current.parentPath}/${val}` : val;
        onNewFolder?.(fullPath);
      } else if (current.type === 'newFile') {
        let fileName = val;
        if (!fileName.includes('.')) fileName += '.typ';
        const fullPath = current.parentPath ? `${current.parentPath}/${fileName}` : fileName;
        onNewFile?.(fullPath);
      } else if (current.type === 'renameFolder') {
        if (val !== current.originalName) {
          const parentPath = current.fullPath.includes('/')
            ? current.fullPath.substring(0, current.fullPath.lastIndexOf('/'))
            : '';
          const newFullPath = parentPath ? `${parentPath}/${val}` : val;
          onRenameFolder?.(current.fullPath, newFullPath);
        }
      } else if (current.type === 'renameFile') {
        if (val !== current.originalName) {
          const parentPath = current.file.name.includes('/')
            ? current.file.name.substring(0, current.file.name.lastIndexOf('/'))
            : '';
          const newFullName = parentPath ? `${parentPath}/${val}` : val;
          onRenameFile?.(current.file, newFullName);
        }
      }
    } finally {
      setTimeout(() => {
        isCommittingRef.current = false;
      }, 50);
    }
  };

  const dispatchUpload = (items: UploadFileItem[], targetFolder?: string, emptyDirs: string[] = []) => {
    if (items.length === 0 && emptyDirs.length === 0) return;
    onUploadFiles?.(items, targetFolder, emptyDirs);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const items = collectInputFiles(e.target.files);
    dispatchUpload(items, uploadTargetFolderRef.current);
    e.target.value = '';
    uploadTargetFolderRef.current = undefined;
  };

  const triggerUpload = (targetFolder?: string, kind: 'file' | 'folder' = 'file') => {
    uploadTargetFolderRef.current = targetFolder;
    if (kind === 'folder') folderInputRef.current?.click();
    else fileInputRef.current?.click();
  };

  const handleExternalDrop = async (dataTransfer: DataTransfer, targetFolder?: string) => {
    const collected = await collectDropEntries(dataTransfer);
    if (targetFolder) {
      setCollapsedFolders((prev) => {
        const next = new Set(prev);
        next.delete(targetFolder);
        return next;
      });
    }
    dispatchUpload(collected.files, targetFolder, collected.emptyDirs);
  };

  const toggleFolder = (path: string) => {
    const opening = collapsedFolders.has(path);
    onSelectFolder(opening ? path : path.slice(0, Math.max(0, path.lastIndexOf('/'))));
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      try {
        if (projectId) {
          localStorage.setItem(`typst:collapsed-folders:${projectId}`, JSON.stringify(Array.from(next)));
        }
      } catch { }
      return next;
    });
  };

  const handleDownloadFile = (file: ProjectFile) => {
    const content = file.content ?? '';
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name.split('/').pop() || file.name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCopyPath = (path: string) => {
    void navigator.clipboard.writeText(path);
  };

  const tree = useMemo(() => buildFileTree(files, (file) => file.path || file.name, folders), [files, folders]);

  // Context menu on empty area
  const handleEmptyContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: 'New File',
          icon: <FilePlus size={14} />,
          onClick: () => startCreateFile(''),
        },
        {
          label: 'New Folder',
          icon: <FolderPlus size={14} />,
          onClick: () => startCreateFolder(''),
        },
        {
          label: 'Upload Files...',
          icon: <Upload size={14} />,
          onClick: () => triggerUpload(undefined, 'file'),
        },
        {
          label: 'Upload Folder...',
          icon: <FolderUp size={14} />,
          onClick: () => triggerUpload(undefined, 'folder'),
        },
      ],
    });
  };

  // Context menu on a folder
  const handleFolderContextMenu = (e: React.MouseEvent, folder: TreeNode) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: 'New File Here',
          icon: <FilePlus size={14} />,
          onClick: () => startCreateFile(folder.fullPath),
        },
        {
          label: 'New Folder Here',
          icon: <FolderPlus size={14} />,
          onClick: () => startCreateFolder(folder.fullPath),
        },
        {
          label: 'Upload Files Here...',
          icon: <Upload size={14} />,
          onClick: () => triggerUpload(folder.fullPath, 'file'),
        },
        {
          label: 'Upload Folder Here...',
          icon: <FolderUp size={14} />,
          onClick: () => triggerUpload(folder.fullPath, 'folder'),
        },
        { separator: true },
        {
          label: 'Rename Folder',
          icon: <Pencil size={14} />,
          shortcut: 'F2',
          onClick: () => startRenameFolder(folder.fullPath, folder.name),
        },
        {
          label: 'Copy Path',
          icon: <Clipboard size={14} />,
          onClick: () => handleCopyPath(folder.fullPath),
        },
        { separator: true },
        {
          label: 'Delete Folder',
          icon: <Trash2 size={14} />,
          danger: true,
          onClick: () => {
            if (confirm(`Delete folder "${folder.name}" and all of its contents?`)) {
              if (onDeleteFolder) {
                onDeleteFolder(folder.fullPath);
              }
            }
          },
        },
      ],
    });
  };

  // Context menu on a file
  const handleFileContextMenu = (e: React.MouseEvent, file: ProjectFile, nodeName: string) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: 'Open',
          icon: <FileText size={14} />,
          onClick: () => onSelectFile(file),
        },
        { separator: true },
        {
          label: 'Rename',
          icon: <Pencil size={14} />,
          shortcut: 'F2',
          onClick: () => startRenameFile(file, nodeName),
        },
        ...(file.name.endsWith('.typ')
          ? [
            {
              label: 'Set as preview file',
              icon: <Eye size={14} />,
              onClick: () => onSetPreviewedFile?.(file),
            },
          ]
          : []),
        {
          label: 'Duplicate',
          icon: <Copy size={14} />,
          onClick: () => onDuplicateFile?.(file),
        },
        {
          label: 'Download',
          icon: <Download size={14} />,
          onClick: () => handleDownloadFile(file),
        },
        {
          label: 'Copy Relative Path',
          icon: <Clipboard size={14} />,
          onClick: () => handleCopyPath(file.name),
        },
        { separator: true },
        {
          label: 'Delete',
          icon: <Trash2 size={14} />,
          danger: true,
          disabled: files.length <= 1,
          onClick: () => {
            if (onDeleteFile && confirm(`Delete file "${file.name}"?`)) {
              onDeleteFile(file);
            }
          },
        },
      ],
    });
  };

  const renderNodes = (
    nodes: TreeNode[],
    depth: number = 0,
    currentParentPath: string = '',
  ): React.ReactNode => {
    const isCreatingHere =
      inlineEdit &&
      (inlineEdit.type === 'newFolder' || inlineEdit.type === 'newFile') &&
      inlineEdit.parentPath === currentParentPath;

    return (
      <>
        {nodes.map((node) => {
          if (node.isFolder) {
            const isCollapsed = collapsedFolders.has(node.fullPath);
            const isDragOver = dragOverFolder === node.fullPath;
            const isRenamingThis =
              inlineEdit &&
              inlineEdit.type === 'renameFolder' &&
              inlineEdit.fullPath === node.fullPath;

            return (
              <React.Fragment key={node.fullPath}>
                <div
                  className={`filetree-item ${folderSelected && selectedFolder === node.fullPath ? 'is-selected' : ''} ${isDragOver ? 'is-drag-over' : ''}`}
                  style={{ paddingLeft: 8 + depth * 16 }}
                  onClick={() => {
                    if (isRenamingThis) return;
                    if (isCollapsed || (folderSelected && selectedFolder === node.fullPath)) toggleFolder(node.fullPath);
                    else onSelectFolder(node.fullPath);
                  }}
                  onContextMenu={(e) => handleFolderContextMenu(e, node)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = e.dataTransfer.types.includes('application/x-typst-file-id')
                      ? 'move'
                      : 'copy';
                    setDragOverFolder(node.fullPath);
                  }}
                  onDragLeave={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (dragOverFolder === node.fullPath) {
                      setDragOverFolder(null);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOverFolder(null);
                    const fileId = e.dataTransfer.getData('application/x-typst-file-id');
                    if (fileId && onMoveFile) {
                      const targetFile = files.find((f) => f.id === fileId);
                      if (targetFile) {
                        onMoveFile(targetFile, node.fullPath);
                      }
                      return;
                    }
                    if (e.dataTransfer.items?.length || e.dataTransfer.files?.length) {
                      void handleExternalDrop(e.dataTransfer, node.fullPath);
                    }
                  }}
                >
                  <span
                    className="filetree-twistie"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFolder(node.fullPath);
                    }}
                  >
                    {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  </span>
                  <span className="file-icon" style={{ color: 'var(--action-brand, #2383e2)' }}>
                    {isCollapsed ? <Folder size={15} /> : <FolderOpen size={15} />}
                  </span>
                  {isRenamingThis ? (
                    <input
                      autoFocus
                      type="text"
                      className="filetree-inline-input is-folder"
                      value={inlineEdit.value}
                      onChange={(e) => setInlineEdit({ ...inlineEdit, value: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitInlineEdit();
                        else if (e.key === 'Escape') setInlineEdit(null);
                      }}
                      onBlur={() => commitInlineEdit()}
                      onClick={(e) => e.stopPropagation()}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                  ) : (
                    <span
                      className="file-name"
                      style={{ fontWeight: 600 }}
                      title={node.name}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        startRenameFolder(node.fullPath, node.name);
                      }}
                    >
                      {node.name}
                    </span>
                  )}
                </div>
                {!isCollapsed && renderNodes(node.children, depth + 1, node.fullPath)}
              </React.Fragment>
            );
          }

          const file = node.file!;
          const isActive = file.id === activeFileId;
          const isRenamingThis =
            inlineEdit &&
            inlineEdit.type === 'renameFile' &&
            inlineEdit.file.id === file.id;

          return (
            <div
              key={file.id}
              className={`filetree-item ${isActive && !folderSelected ? 'is-active' : ''}`}
              style={{ paddingLeft: 8 + depth * 16 }}
              onClick={() => !isRenamingThis && onSelectFile(file)}
              onContextMenu={(e) => handleFileContextMenu(e, file, node.name)}
              draggable={!isRenamingThis}
              onDragStart={(e) => {
                e.dataTransfer.setData('application/x-typst-file-id', file.id);
                e.dataTransfer.setData('text/plain', file.name);
                e.dataTransfer.effectAllowed = 'move';
              }}
            >
              <span className="filetree-twistie is-empty" aria-hidden="true" />
              <span className="file-icon">
                <FiletypeIcon name={file.name} size={15} />
              </span>

              {isRenamingThis ? (
                <input
                  autoFocus
                  type="text"
                  className="filetree-inline-input"
                  value={inlineEdit.value}
                  onChange={(e) => setInlineEdit({ ...inlineEdit, value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitInlineEdit();
                    else if (e.key === 'Escape') setInlineEdit(null);
                  }}
                  onBlur={() => commitInlineEdit()}
                  onClick={(e) => e.stopPropagation()}
                  onFocus={(e) => {
                    const dot = e.currentTarget.value.lastIndexOf('.');
                    if (dot > 0) {
                      e.currentTarget.setSelectionRange(0, dot);
                    } else {
                      e.currentTarget.select();
                    }
                  }}
                />
              ) : (
                <>
                  <span
                    className="file-name"
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      startRenameFile(file, node.name);
                    }}
                    title={file.name}
                  >
                    {node.name}
                  </span>
                  {(file.id === previewedFileId || (!previewedFileId && file.name === 'main.typ')) && (
                    <span className="filetree-preview-eye" title="Previewed file">
                      <Eye size={13} />
                    </span>
                  )}
                </>
              )}
            </div>
          );
        })}
        {isCreatingHere && (
          <div
            className="filetree-item"
            style={{ paddingLeft: 8 + depth * 16 }}
            onClick={(e) => e.stopPropagation()}
          >
            <span className="filetree-twistie is-empty" aria-hidden="true" />
            {inlineEdit.type === 'newFolder' ? (
              <>
                <span className="file-icon" style={{ color: 'var(--action-brand, #2383e2)' }}>
                  <Folder size={15} />
                </span>
                <input
                  autoFocus
                  type="text"
                  className="filetree-inline-input is-folder"
                  value={inlineEdit.value}
                  placeholder="Folder name"
                  onChange={(e) => setInlineEdit({ ...inlineEdit, value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitInlineEdit();
                    else if (e.key === 'Escape') setInlineEdit(null);
                  }}
                  onBlur={() => commitInlineEdit()}
                  onClick={(e) => e.stopPropagation()}
                />
              </>
            ) : (
              <>
                <span className="file-icon">
                  <FiletypeIcon name={inlineEdit.value || '.typ'} size={15} />
                </span>
                <input
                  autoFocus
                  type="text"
                  className="filetree-inline-input"
                  value={inlineEdit.value}
                  placeholder="file.typ"
                  onChange={(e) => setInlineEdit({ ...inlineEdit, value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitInlineEdit();
                    else if (e.key === 'Escape') setInlineEdit(null);
                  }}
                  onBlur={() => commitInlineEdit()}
                  onClick={(e) => e.stopPropagation()}
                />
              </>
            )}
          </div>
        )}
      </>
    );
  };

  return (
    <>
      <SidePanel
        title="Files"
        ariaLabel="Files"
        actions={
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className="filetree-add-btn"
              onClick={() => startCreateFile(selectedFolder)}
              title="New file"
              aria-label="New file"
            >
              <FileText size={14} />
            </button>

            <div className="filetree-header-split-btn">
              <button
                type="button"
                className="filetree-header-split-left"
                onClick={() => startCreateFolder('')}
                title="New folder"
                aria-label="New folder"
              >
                <Folder size={14} />
              </button>
              <div className="filetree-header-split-divider" />
              <button
                type="button"
                className="filetree-header-split-right"
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  setContextMenu({
                    x: rect.left,
                    y: rect.bottom + 4,
                    items: [
                      {
                        label: 'New Folder',
                        icon: <FolderPlus size={14} />,
                        onClick: () => startCreateFolder(''),
                      },
                      {
                        label: 'New File',
                        icon: <FilePlus size={14} />,
                        onClick: () => startCreateFile(selectedFolder),
                      },
                      {
                        label: 'Upload Files...',
                        icon: <Upload size={14} />,
                        onClick: () => triggerUpload(selectedFolder || undefined, 'file'),
                      },
                      {
                        label: 'Upload Folder...',
                        icon: <FolderUp size={14} />,
                        onClick: () => triggerUpload(selectedFolder || undefined, 'folder'),
                      },
                      ...(onInsertReference
                        ? [
                            { separator: true as const },
                            {
                              label: 'New Bibliography (Zotero / Mendeley)...',
                              icon: <BookOpen size={14} />,
                              onClick: onInsertReference,
                            },
                          ]
                        : []),
                    ],
                  });
                }}
                title="More actions"
                aria-label="More folder and file actions"
              >
                <ChevronDown size={11} />
              </button>
            </div>

            <div className="filetree-header-split-btn">
              <button
                type="button"
                className="filetree-header-split-left"
                onClick={() => triggerUpload(selectedFolder || undefined, 'file')}
                title="Upload files"
                aria-label="Upload files"
              >
                <Upload size={14} />
              </button>
              <div className="filetree-header-split-divider" />
              <button
                type="button"
                className="filetree-header-split-right"
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  setContextMenu({
                    x: rect.left,
                    y: rect.bottom + 4,
                    items: [
                      {
                        label: 'Upload Files...',
                        icon: <Upload size={14} />,
                        onClick: () => triggerUpload(selectedFolder || undefined, 'file'),
                      },
                      {
                        label: 'Upload Folder...',
                        icon: <FolderUp size={14} />,
                        onClick: () => triggerUpload(selectedFolder || undefined, 'folder'),
                      },
                    ],
                  });
                }}
                title="Upload options"
                aria-label="Upload options"
              >
                <ChevronDown size={11} />
              </button>
            </div>
          </div>
        }
      >
        <input
          type="file"
          ref={fileInputRef}
          style={{ display: 'none' }}
          onChange={handleFileChange}
          multiple
        />
        <input
          type="file"
          ref={folderInputRef}
          style={{ display: 'none' }}
          onChange={handleFileChange}
          multiple
          {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        />

        <div
          className={`filetree-list ${dragOverRoot ? 'is-drag-over' : ''}`}
          style={{ minHeight: '100%' }}
          onContextMenu={handleEmptyContextMenu}
          onClick={(e) => {
            if (e.target === e.currentTarget) onSelectFolder('');
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = e.dataTransfer.types.includes('application/x-typst-file-id')
              ? 'move'
              : 'copy';
            setDragOverRoot(true);
          }}
          onDragLeave={() => setDragOverRoot(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOverRoot(false);
            const fileId = e.dataTransfer.getData('application/x-typst-file-id');
            if (fileId && onMoveFile) {
              const targetFile = files.find((f) => f.id === fileId);
              if (targetFile) {
                onMoveFile(targetFile, '');
              }
              return;
            }
            if (e.dataTransfer.items?.length || e.dataTransfer.files?.length) {
              void handleExternalDrop(e.dataTransfer, undefined);
            }
          }}
        >
          {renderNodes(tree, 0, '')}
        </div>
      </SidePanel>

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenu.items}
          onClose={() => setContextMenu(null)}
        />
      )}
    </>
  );
};
