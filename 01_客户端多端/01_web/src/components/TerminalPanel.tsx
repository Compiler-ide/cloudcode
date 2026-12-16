import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { getToken } from '../api';

export type TerminalHandle = {
  run: (command: string) => boolean;
  clear: () => void;
  focus: () => void;
};

type Props = {
  workspaceId: string;
  visible: boolean;
  onProvider?: (provider: string, fallback: boolean) => void;
  onConnection?: (connected: boolean) => void;
};

const TerminalPanel = forwardRef<TerminalHandle, Props>(function TerminalPanel(
  { workspaceId, visible, onProvider, onConnection },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const connectedRef = useRef(false);
  const busyRef = useRef(false);
  const cwdRef = useRef('');
  const bufferRef = useRef('');
  const disposedRef = useRef(false);
  const reconnectRef = useRef<number | null>(null);
  const providerRef = useRef<{ provider: string; fallback: boolean }>({ provider: '', fallback: false });
  const callbacksRef = useRef({ onProvider, onConnection });
  callbacksRef.current = { onProvider, onConnection };

  const promptText = () => {
    const cwd = cwdRef.current || '~';
    return `\r\n\x1b[38;5;75m➜\x1b[0m \x1b[38;5;114mcloudcode\x1b[0m \x1b[38;5;245m${cwd}\x1b[0m $ `;
  };

  useImperativeHandle(ref, () => ({
    run(command: string) {
      const term = termRef.current;
      const ws = wsRef.current;
      if (!term) return false;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        term.write('\r\n\x1b[38;5;214m终端尚未连接，请稍候重试…\x1b[0m\r\n');
        return false;
      }
      if (busyRef.current) {
        term.write('\r\n\x1b[38;5;214m上一条命令仍在执行，请稍候…\x1b[0m\r\n');
        return false;
      }
      busyRef.current = true;
      bufferRef.current = '';
      term.write(`\x1b[1m${command}\x1b[0m\r\n`);
      ws.send(JSON.stringify({ type: 'command', command }));
      term.focus();
      return true;
    },
    clear() {
      termRef.current?.clear();
    },
    focus() {
      termRef.current?.focus();
    },
  }));

  // init terminal + websocket
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    disposedRef.current = false;

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, "Courier New", monospace',
      fontSize: 13,
      lineHeight: 1.3,
      scrollback: 3000,
      convertEol: true,
      allowProposedApi: true,
      theme: {
        background: '#0b1018',
        foreground: '#cbd7e8',
        cursor: '#6aa8ff',
        cursorAccent: '#0b1018',
        selectionBackground: '#27406b',
        black: '#0b1018',
        red: '#f7768e',
        green: '#9ece6a',
        yellow: '#e0af68',
        blue: '#7aa2f7',
        magenta: '#bb9af7',
        cyan: '#7dcfff',
        white: '#c0caf5',
        brightBlack: '#4b5a70',
        brightGreen: '#9ece6a',
        brightYellow: '#e0af68',
        brightBlue: '#7aa2f7',
        brightCyan: '#7dcfff',
        brightWhite: '#e6edf7',
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);
    termRef.current = term;
    fitRef.current = fit;

    const safeFit = () => {
      if (!container || container.clientWidth < 10 || container.clientHeight < 10) return;
      try {
        fit.fit();
      } catch {
        /* ignore */
      }
    };
    safeFit();

    const dataDisposable = term.onData((data) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (busyRef.current) return;
      if (data === '\r' || data === '\n') {
        const command = bufferRef.current;
        bufferRef.current = '';
        term.write('\r\n');
        if (!command.trim()) {
          term.write(promptText().replace(/^\r\n/, ''));
          return;
        }
        busyRef.current = true;
        ws.send(JSON.stringify({ type: 'command', command }));
        return;
      }
      if (data === '\x7f' || data === '\b') {
        if (bufferRef.current.length > 0) {
          bufferRef.current = bufferRef.current.slice(0, -1);
          term.write('\b \b');
        }
        return;
      }
      if (data === '\x03') {
        bufferRef.current = '';
        term.write('^C' + promptText());
        return;
      }
      if (data === '\x0c') {
        term.clear();
        term.write(promptText().replace(/^\r\n/, ''));
        return;
      }
      if (data.startsWith('\x1b')) return; // ignore arrows / function keys
      const printable = data.replace(/[\r\n]/g, '');
      if (printable) {
        bufferRef.current += printable;
        term.write(printable);
      }
    });

    const connect = () => {
      if (disposedRef.current) return;
      const token = getToken() || '';
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const url = `${proto}://${window.location.host}/ws/terminal/${workspaceId}?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        connectedRef.current = true;
        callbacksRef.current.onConnection?.(true);
      };
      ws.onmessage = (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (msg.type === 'ready') {
          const provider = String(msg.provider || '');
          const fallback = Boolean(msg.fallback);
          providerRef.current = { provider, fallback };
          callbacksRef.current.onProvider?.(provider, fallback);
          const label = fallback
            ? `${provider} · 本地演示模式（无容器隔离）`
            : provider === 'docker'
              ? `docker · 云端容器沙箱（2C/2G 限额）`
              : provider;
          term.write(
            `\x1b[38;5;75mCloudCode Terminal\x1b[0m \x1b[38;5;245m· ${label}\x1b[0m\r\n` +
              `\x1b[38;5;245m输入命令后回车执行；cd 可切换目录；每个工作区独立根目录。\x1b[0m`,
          );
          term.write(promptText());
        } else if (msg.type === 'output') {
          term.write(String(msg.data ?? ''));
        } else if (msg.type === 'exit') {
          busyRef.current = false;
          cwdRef.current = String(msg.cwd ?? '');
          term.write(promptText());
        } else if (msg.type === 'clear') {
          term.clear();
        }
      };
      ws.onclose = () => {
        if (disposedRef.current) return;
        const wasConnected = connectedRef.current;
        connectedRef.current = false;
        callbacksRef.current.onConnection?.(false);
        if (wasConnected) {
          term.write('\r\n\x1b[38;5;214m[终端连接已断开，2 秒后自动重连…]\x1b[0m\r\n');
        }
        reconnectRef.current = window.setTimeout(connect, 2000);
      };
      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          /* noop */
        }
      };
    };
    connect();

    const resizeObserver = new ResizeObserver(() => safeFit());
    resizeObserver.observe(container);

    return () => {
      disposedRef.current = true;
      if (reconnectRef.current) window.clearTimeout(reconnectRef.current);
      resizeObserver.disconnect();
      dataDisposable.dispose();
      try {
        wsRef.current?.close();
      } catch {
        /* noop */
      }
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [workspaceId]);

  useEffect(() => {
    if (!visible) return;
    const t = window.setTimeout(() => {
      const container = containerRef.current;
      if (container && fitRef.current) {
        try {
          if (container.clientWidth > 10 && container.clientHeight > 10) fitRef.current.fit();
        } catch {
          /* noop */
        }
      }
      termRef.current?.focus();
    }, 60);
    return () => window.clearTimeout(t);
  }, [visible]);

  return <div className="terminal-xterm" ref={containerRef} />;
});

export default TerminalPanel;
