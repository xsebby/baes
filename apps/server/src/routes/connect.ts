import type { ServerResponse } from 'node:http';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { ConnectCommand, ConnectDevice, ConnectEvent, DeviceState } from '@baes/core';

/**
 * Devices: each open player keeps an event stream open here, reports what it
 * plays, and receives commands from the same account's other devices. Kept in
 * memory: devices simply check in again after a restart.
 */
interface Conn {
  id: string;
  name: string;
  kind: ConnectDevice['kind'];
  res: ServerResponse;
  state: DeviceState | null;
}

const PING_MS = 25_000;

const deviceQuery = z.object({
  device: z.string().min(8).max(64),
  name: z.string().min(1).max(60),
  kind: z.enum(['web', 'desktop', 'phone']),
});

// Tracks come from our own API; only check the shape we rely on.
const track = z.object({ id: z.string(), title: z.string() }).passthrough();

const stateBody = z.object({
  device: z.string(),
  state: z
    .object({
      track: track.nullable(),
      playing: z.boolean(),
      positionSec: z.number().min(0),
      durationSec: z.number().min(0),
      rate: z.number().min(0.25).max(4),
      preservePitch: z.boolean(),
    })
    .nullable(),
});

const command = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('play'),
    queue: z.array(track).min(1).max(1000),
    index: z.number().int().min(0),
    positionSec: z.number().min(0),
    rate: z.number().min(0.25).max(4).optional(),
    preservePitch: z.boolean().optional(),
  }),
  z.object({ type: z.literal('pause') }),
  z.object({ type: z.literal('resume') }),
  z.object({ type: z.literal('next') }),
  z.object({ type: z.literal('previous') }),
  z.object({ type: z.literal('seek'), positionSec: z.number().min(0) }),
  z.object({
    type: z.literal('rate'),
    rate: z.number().min(0.25).max(4),
    preservePitch: z.boolean(),
  }),
  z.object({ type: z.literal('transfer'), to: z.string() }),
]);

const commandBody = z.object({ from: z.string(), target: z.string(), command });

export const connectRoutes: FastifyPluginAsync = async (app) => {
  const byUser = new Map<string, Map<string, Conn>>();

  const send = (conn: Conn, event: ConnectEvent) => {
    conn.res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  const broadcast = (userId: string) => {
    const conns = byUser.get(userId);
    if (!conns) return;
    const devices: ConnectDevice[] = [...conns.values()].map((c) => ({
      id: c.id,
      name: c.name,
      kind: c.kind,
      state: c.state,
    }));
    for (const c of conns.values()) send(c, { type: 'devices', devices, serverNow: Date.now() });
  };

  const sendCommand = (userId: string, from: string, target: string, cmd: ConnectCommand) => {
    const conn = byUser.get(userId)?.get(target);
    if (!conn) return false;
    send(conn, { type: 'command', from, command: cmd });
    return true;
  };

  app.get('/api/connect/events', { preHandler: app.requireAuth }, async (req, reply) => {
    const q = deviceQuery.safeParse(req.query);
    if (!q.success) {
      return reply.code(400).send({ error: 'bad_request', message: 'device, name and kind' });
    }
    const userId = req.authUser!.id;
    const conns = byUser.get(userId) ?? new Map<string, Conn>();
    byUser.set(userId, conns);

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      // no-transform keeps Caddy from gzip-buffering the stream
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(': hi\n\n');

    // A reconnecting device replaces its old stream.
    const old = conns.get(q.data.device);
    if (old) old.res.end();
    const conn: Conn = { ...q.data, id: q.data.device, res, state: old?.state ?? null };
    conns.set(conn.id, conn);
    broadcast(userId);

    const ping = setInterval(() => res.write(': ping\n\n'), PING_MS);
    req.raw.on('close', () => {
      clearInterval(ping);
      if (conns.get(conn.id) === conn) {
        conns.delete(conn.id);
        if (conns.size === 0) byUser.delete(userId);
        broadcast(userId);
      }
    });
  });

  app.post(
    '/api/connect/state',
    { preHandler: app.requireAuth, bodyLimit: 256 * 1024 },
    async (req, reply) => {
      const body = stateBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'bad_request', message: 'state' });
      const userId = req.authUser!.id;
      const conns = byUser.get(userId);
      const conn = conns?.get(body.data.device);
      if (!conns || !conn) return reply.code(404).send({ error: 'not_found', message: 'device' });

      const wasPlaying = conn.state?.playing ?? false;
      conn.state = body.data.state ? ({ ...body.data.state, at: Date.now() } as DeviceState) : null;
      // One account plays in one place: starting here pauses the others.
      if (conn.state?.playing && !wasPlaying) {
        for (const other of conns.values()) {
          if (other !== conn && other.state?.playing) {
            send(other, { type: 'command', from: conn.id, command: { type: 'pause' } });
          }
        }
      }
      broadcast(userId);
      return reply.code(204).send();
    },
  );

  app.post(
    '/api/connect/command',
    { preHandler: app.requireAuth, bodyLimit: 4 * 1024 * 1024 },
    async (req, reply) => {
      const body = commandBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'bad_request', message: 'command' });
      const { from, target } = body.data;
      const ok = sendCommand(req.authUser!.id, from, target, body.data.command as ConnectCommand);
      if (!ok)
        return reply.code(404).send({ error: 'not_found', message: 'That device went away' });
      return reply.code(204).send();
    },
  );

  // End the open streams first, or shutdown waits on them.
  app.addHook('preClose', async () => {
    for (const conns of byUser.values()) for (const c of conns.values()) c.res.end();
    byUser.clear();
  });
};
