import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { ConnectEvent } from '@baes/core';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/app.js';

let app: FastifyInstance;
let base = '';
let token = '';

/** Opens a device's event stream and collects what arrives. */
async function device(id: string, kind = 'web') {
  const ctrl = new AbortController();
  const res = await fetch(
    `${base}/api/connect/events?device=${id}&name=${encodeURIComponent(`Device ${id}`)}&kind=${kind}`,
    { headers: { authorization: `Bearer ${token}` }, signal: ctrl.signal },
  );
  expect(res.status).toBe(200);
  const events: ConnectEvent[] = [];
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (data) events.push(JSON.parse(data.slice(6)) as ConnectEvent);
        }
      }
    } catch {
      // aborted
    }
  })();
  return { events, close: () => ctrl.abort() };
}

const post = (url: string, body: object) =>
  fetch(`${base}${url}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const until = async (fn: () => boolean) => {
  for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(fn()).toBe(true);
};

beforeAll(async () => {
  app = await buildApp(
    loadConfig({
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: 'pglite:memory',
      DATA_DIR: await mkdtemp(path.join(tmpdir(), 'baes-connect-')),
      WEB_DIST: path.join(tmpdir(), 'baes-no-web-build'),
    }),
  );
  base = await app.listen({ port: 0, host: '127.0.0.1' });
  token = (
    await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { username: 'owner', password: 'owner-password-1' },
    })
  ).json().token;
});

afterAll(async () => {
  await app.close();
});

describe('devices', () => {
  it('lists devices, relays commands, and keeps one device playing', async () => {
    const a = await device('aaaaaaaa', 'desktop');
    const b = await device('bbbbbbbb');
    const devicesSeen = (ev: ConnectEvent[]) =>
      ev.filter((e) => e.type === 'devices').at(-1) as
        Extract<ConnectEvent, { type: 'devices' }> | undefined;
    await until(() => devicesSeen(a.events)?.devices.length === 2);

    const track = { id: 't1', title: 'Song' };
    const state = (playing: boolean) => ({
      track,
      playing,
      positionSec: 10,
      durationSec: 100,
      rate: 1,
      preservePitch: true,
    });
    expect(
      (await post('/api/connect/state', { device: 'aaaaaaaa', state: state(true) })).status,
    ).toBe(204);
    await until(
      () =>
        devicesSeen(b.events)?.devices.find((d) => d.id === 'aaaaaaaa')?.state?.playing === true,
    );

    // b sends a with a command
    const cmd = { type: 'seek', positionSec: 42 };
    expect(
      (await post('/api/connect/command', { from: 'bbbbbbbb', target: 'aaaaaaaa', command: cmd }))
        .status,
    ).toBe(204);
    await until(() => a.events.some((e) => e.type === 'command' && e.command.type === 'seek'));

    // b starts playing: a is told to pause
    await post('/api/connect/state', { device: 'bbbbbbbb', state: state(true) });
    await until(() => a.events.some((e) => e.type === 'command' && e.command.type === 'pause'));

    // Unknown target
    expect(
      (await post('/api/connect/command', { from: 'bbbbbbbb', target: 'zzzzzzzz', command: cmd }))
        .status,
    ).toBe(404);

    // Leaving removes the device for the others
    a.close();
    await until(() => devicesSeen(b.events)?.devices.length === 1);
    b.close();
  });

  it('needs a signed-in user', async () => {
    const res = await fetch(`${base}/api/connect/events?device=cccccccc&name=x&kind=web`);
    expect(res.status).toBe(401);
  });
});
