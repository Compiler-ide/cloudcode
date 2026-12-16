import { useState } from 'react';
import {
  Braces,
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { TreeNode } from '../types';

type Props = {
  nodes: TreeNode[];
  activePath: string | null;
  selectedDir: string;
  onOpenFile: (path: string) => void;
  onSelectDir: (path: string) => void;
  onDownload: (node: TreeNode) => void;
  onRename: (node: TreeNode) => void;
  onDelete: (node: TreeNode) => void;
};

function iconForFile(name: string) {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  if (['py', 'c', 'h', 'cpp', 'cc', 'go', 'rs', 'java', 'rb', 'php', 'sh'].includes(ext)) {
    return <FileCode2 size={15} className={`fic fic-${['py'].includes(ext) ? 'py' : 'code'}`} />;
  }
  if (['html', 'htm', 'css', 'scss', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'vue'].includes(ext)) {
    return <FileCode2 size={15} className="fic fic-web" />;
  }
  if (ext === 'json') return <FileJson size={15} className="fic fic-json" />;
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico'].includes(ext)) {
    return <ImageIcon size={15} className="fic fic-img" />;
  }
  if (ext === 'md') return <Braces size={15} className="fic fic-md" />;
  return <FileText size={15} className="fic fic-txt" />;
}

export default function FileTree({
  nodes,
  activePath,
  selectedDir,
  onOpenFile,
  onSelectDir,
  onDownload,
  onRename,
  onDelete,
}: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const toggleDir = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const renderNodes = (list: TreeNode[], depth: number) =>
    list.map((node) => {
      const isOpen = expanded.has(node.path);
      const isActive = !node.is_dir && activePath === node.path;
      const isSelDir = node.is_dir && selectedDir === node.path;
      return (
        <div key={node.path} className="tree-branch">
          <div
            className={`tree-row ${isActive ? 'active' : ''} ${isSelDir ? 'sel-dir' : ''}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => {
              if (node.is_dir) {
                toggleDir(node.path);
                onSelectDir(node.path);
              } else {
                const parent = node.path.includes('/')
                  ? node.path.split('/').slice(0, -1).join('/')
                  : '';
                onSelectDir(parent);
                onOpenFile(node.path);
              }
            }}
            role="treeitem"
            aria-expanded={node.is_dir ? isOpen : undefined}
          >
            <span className="tree-caret">
              {node.is_dir ? (
                isOpen ? (
                  <ChevronDown size={13} />
                ) : (
                  <ChevronRight size={13} />
                )
              ) : null}
            </span>
            {node.is_dir ? (
              isOpen ? (
                <FolderOpen size={15} className="fic fic-folder" />
              ) : (
                <Folder size={15} className="fic fic-folder" />
              )
            ) : (
              iconForFile(node.name)
            )}
            <span className={`tree-name ${isActive ? 'active' : ''}`}>{node.name}</span>
            <span className="tree-actions" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="tree-action"
                title="下载"
                onClick={() => onDownload(node)}
              >
                <Download size={13} />
              </button>
              <button
                type="button"
                className="tree-action"
                title="重命名"
                onClick={() => onRename(node)}
              >
                <Pencil size={13} />
              </button>
              <button
                type="button"
                className="tree-action danger"
                title="删除"
                onClick={() => onDelete(node)}
              >
                <Trash2 size={13} />
              </button>
            </span>
          </div>
          {node.is_dir && isOpen && node.children.length > 0 && (
            <div className="tree-children">{renderNodes(node.children, depth + 1)}</div>
          )}
        </div>
      );
    });

  return <div className="tree-root" role="tree">{renderNodes(nodes, 0)}</div>;
}
