import * as monaco from 'monaco-editor';
import { loader } from '@monaco-editor/react';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

// 本地打包 Monaco 与语言 Worker，不依赖 CDN（离线/NAS 环境可用）
(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    switch (label) {
      case 'json':
        return new jsonWorker();
      case 'css':
      case 'scss':
      case 'less':
        return new cssWorker();
      case 'html':
      case 'handlebars':
      case 'razor':
        return new htmlWorker();
      case 'typescript':
      case 'javascript':
        return new tsWorker();
      default:
        return new editorWorker();
    }
  },
};

monaco.editor.defineTheme('cloudcode-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '5c6b80', fontStyle: 'italic' },
    { token: 'keyword', foreground: '7aa2f7' },
    { token: 'string', foreground: '9ece6a' },
    { token: 'number', foreground: 'e0af68' },
    { token: 'type', foreground: '7dcfff' },
    { token: 'function', foreground: '88aaff' },
    { token: 'variable', foreground: 'c0caf5' },
  ],
  colors: {
    'editor.background': '#0d121b',
    'editor.foreground': '#d5deeb',
    'editorLineNumber.foreground': '#3a485c',
    'editorLineNumber.activeForeground': '#8fa3bd',
    'editor.lineHighlightBackground': '#131b29',
    'editor.selectionBackground': '#27406b',
    'editor.inactiveSelectionBackground': '#1c2c48',
    'editorCursor.foreground': '#6aa8ff',
    'editorIndentGuide.background1': '#1b2433',
    'editorIndentGuide.activeBackground1': '#2c3a50',
    'editorWhitespace.foreground': '#253043',
    'scrollbarSlider.background': '#22304766',
    'scrollbarSlider.hoverBackground': '#2f4260aa',
    'editorWidget.background': '#111927',
    'editorWidget.border': '#243247',
    'input.background': '#0b1018',
  },
});

loader.config({ monaco });

export default monaco;
