// Minimal NIP-01 relay for tests: forwards ephemeral events to matching
// subscriptions and records them. Not a test file by itself.
import { WebSocketServer } from 'ws';

/** @param {{replay?: boolean}} [o] replay: hand stored events to new subscribers, as some real relays do */
export async function mockRelay({ replay = false } = {}) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  const subs = new Map();     // ws -> Map(subId -> filters[])
  const events = [];
  wss.on('connection', (ws) => {
    subs.set(ws, new Map());
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg[0] === 'REQ') {
        subs.get(ws).set(msg[1], msg.slice(2));
        if (replay) for (const ev of events) relay.deliver(ev, ws);
      }
      else if (msg[0] === 'CLOSE') subs.get(ws)?.delete(msg[1]);
      else if (msg[0] === 'EVENT') { events.push(msg[1]); ws.send(JSON.stringify(['OK', msg[1].id, true, ''])); relay.deliver(msg[1]); }
    });
    ws.on('close', () => subs.delete(ws));
  });
  const relay = {
    url: `ws://127.0.0.1:${wss.address().port}`,
    events,
    get connections() { return wss.clients.size; },
    /** Sends an event to every matching subscriber (also used to replay one). */
    deliver(ev, only = null) {
      for (const [client, map] of subs) {
        if (only && client !== only) continue;
        for (const [subId, filters] of map) {
          if (filters.some((f) => f.kinds?.includes(ev.kind) && ev.tags.some((t) => t[0] === 'x' && f['#x']?.includes(t[1])))) {
            client.send(JSON.stringify(['EVENT', subId, ev]));
          }
        }
      }
    },
    close: () => new Promise((r) => { for (const c of wss.clients) c.terminate(); wss.close(r); }),
  };
  return relay;
}
