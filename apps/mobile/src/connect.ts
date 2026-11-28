import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import type {
  ApiClient,
  ConnectCommand,
  ConnectDevice,
  ConnectEvent,
  DeviceState,
} from '@baes/core';

// ---- Devices: the phone checks in so your computers can see and control it
// (and it them). Same protocol as apps/web/src/connect.ts. Expo's fetch is the
// global fetch on iOS and streams response bodies, which the event stream needs. ----

export interface ThisDevice {
  id: string;
  name: string;
  kind: 'phone';
}

const KEY_DEVICE = 'baes.deviceId';

async function loadDevice(): Promise<ThisDevice> {
  let id = (await SecureStore.getItemAsync(KEY_DEVICE).catch(() => null)) ?? '';
  if (!id) {
    id = Array.from({ length: 24 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
    await SecureStore.setItemAsync(KEY_DEVICE, id).catch(() => {});
  }
  return { id, name: 'bæs on iPhone', kind: 'phone' };
}

export type ReportedState = Omit<DeviceState, 'at'>;

export function useConnect(client: ApiClient | null, onCommand: (command: ConnectCommand) => void) {
  const [self, setSelf] = useState<ThisDevice | null>(null);
  const [devices, setDevices] = useState<ConnectDevice[]>([]);
  const [offsetMs, setOffsetMs] = useState(0);
  const onCommandRef = useRef(onCommand);
  onCommandRef.current = onCommand;
  const connected = useRef(false);
  const lastState = useRef<ReportedState | null>(null);

  useEffect(() => {
    void loadDevice().then(setSelf);
  }, []);

  // A suspended app's connection can hang without erroring: reconnect
  // whenever the app comes back to the foreground.
  const [wake, setWake] = useState(0);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') setWake((w) => w + 1);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!client || !self) return;
    const ctrl = new AbortController();
    let stopped = false;
    let retry = 1000;
    const run = async () => {
      while (!stopped) {
        try {
          const res = await client.connectEvents(self, ctrl.signal);
          connected.current = true;
          retry = 1000;
          if (lastState.current)
            void client.connectState(self.id, lastState.current).catch(() => {});
          const reader = res.body!.getReader();
          const dec = new TextDecoder();
          let buf = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done || stopped) break;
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
                onCommandRef.current(ev.command);
              }
            }
          }
          void reader.cancel().catch(() => {});
        } catch {
          // offline, signed out, server restarting, or the app was suspended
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
  }, [client, self, wake]);

  const report = useCallback(
    (state: ReportedState | null) => {
      lastState.current = state;
      if (client && self && connected.current) {
        void client.connectState(self.id, state).catch(() => {});
      }
    },
    [client, self],
  );

  const command = useCallback(
    (target: string, cmd: ConnectCommand) => {
      if (!client || !self) return Promise.resolve();
      return client.connectCommand(self.id, target, cmd).catch(() => {});
    },
    [client, self],
  );

  return { selfId: self?.id ?? '', devices, offsetMs, report, command };
}
