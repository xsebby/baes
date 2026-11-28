import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ApiClient,
  ConnectCommand,
  ConnectDevice,
  ConnectEvent,
  DeviceKind,
  DeviceState,
} from '@baes/core';

// ---- Devices: this tab / desktop app checks in so your other devices can see
// and control it (and it them). ----

export interface ThisDevice {
  id: string;
  name: string;
  kind: DeviceKind;
}

function randomId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function osName() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return 'Android';
  if (/Mac/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Linux/.test(ua)) return 'Linux';
  return 'computer';
}

function browserName() {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return 'Edge';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return 'Browser';
}

/** Stable per browser profile (each tab of it shares the id, so the newest tab wins). */
export function thisDevice(): ThisDevice {
  const desktop = !!window.baesDesktop;
  let id = '';
  try {
    id = localStorage.getItem('baes.deviceId') ?? '';
    if (!id) {
      id = randomId();
      localStorage.setItem('baes.deviceId', id);
    }
  } catch {
    id = randomId();
  }
  return desktop
    ? { id, name: `bæs on ${osName()}`, kind: 'desktop' }
    : { id, name: `${browserName()} on ${osName()}`, kind: 'web' };
}

export type ReportedState = Omit<DeviceState, 'at'>;

/**
 * Keeps the event stream open (reconnecting with backoff), and returns the
 * account's devices plus the server clock offset for position math.
 */
export function useConnect(
  client: ApiClient,
  self: ThisDevice,
  onCommand: (command: ConnectCommand, from: string) => void,
) {
  const [devices, setDevices] = useState<ConnectDevice[]>([]);
  const [offsetMs, setOffsetMs] = useState(0);
  const onCommandRef = useRef(onCommand);
  onCommandRef.current = onCommand;
  const connected = useRef(false);
  const lastState = useRef<ReportedState | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    let retry = 1000;
    let stopped = false;

    const run = async () => {
      while (!stopped) {
        try {
          const res = await client.connectEvents(self, ctrl.signal);
          connected.current = true;
          retry = 1000;
          // Re-announce what we're playing after a (re)connect.
          if (lastState.current)
            void client.connectState(self.id, lastState.current).catch(() => {});
          const reader = res.body!.getReader();
          const dec = new TextDecoder();
          let buf = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let i;
            while ((i = buf.indexOf('\n\n')) >= 0) {
              const chunk = buf.slice(0, i);
              buf = buf.slice(i + 2);
              const line = chunk.split('\n').find((l) => l.startsWith('data: '));
              if (!line) continue;
              const ev = JSON.parse(line.slice(6)) as ConnectEvent;
              if (ev.type === 'devices') {
                setOffsetMs(ev.serverNow - Date.now());
                setDevices(ev.devices);
              } else {
                onCommandRef.current(ev.command, ev.from);
              }
            }
          }
        } catch {
          // offline, signed out, or server restarting
        }
        connected.current = false;
        setDevices([]);
        if (stopped) return;
        await new Promise((r) => setTimeout(r, retry));
        retry = Math.min(retry * 2, 30_000);
      }
    };
    void run();
    return () => {
      stopped = true;
      ctrl.abort();
    };
  }, [client, self]);

  const report = useCallback(
    (state: ReportedState | null) => {
      lastState.current = state;
      if (connected.current) void client.connectState(self.id, state).catch(() => {});
    },
    [client, self],
  );

  const command = useCallback(
    (target: string, cmd: ConnectCommand) =>
      client.connectCommand(self.id, target, cmd).catch(() => {}),
    [client, self],
  );

  return { devices, offsetMs, report, command };
}
