// SCRUFF online: serves the game page and runs the rooms.
// A room only passes messages along. The host's browser runs the match; this file never looks inside a message.
//
//   /                 the game
//   /ABCDE            the game, which then joins room ABCDE
//   /room/ABCDE       the connection of one player to room ABCDE   (?host=1 opens the room)
//
// Messages are text. Host -> room:  "*<text>" goes to every guest, "<n>|<text>" goes to guest n,
//                                   "!<n>" closes guest n.
//                    Guest -> room: any text; the host receives it as "<n>|<text>".
// The room tells a new connection "#host" or "#you<n>" when it is in, or "#taken", "#noroom", "#full" when it is not.
// The room itself tells the host "<n>|+" when guest n arrives and "<n>|-" when they leave.
import { DurableObject } from 'cloudflare:workers';

const MAX_PLAYERS = 8;

export class Room extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url), wantHost = url.searchParams.get('host') === '1';
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    const all = this.ctx.getWebSockets(), host = this.ctx.getWebSockets('host')[0];
    let refuse = '';
    if (wantHost && all.length) refuse = 'taken';
    else if (!wantHost && !host) refuse = 'noroom';
    else if (!wantHost && all.length >= MAX_PLAYERS) refuse = 'full';
    const pair = new WebSocketPair(), client = pair[0], server = pair[1];
    if (refuse) {                                            // say why over the connection itself: a browser cannot read a refused upgrade
      server.accept(); server.send('#' + refuse); server.close(4000, refuse);
      return new Response(null, { status: 101, webSocket: client });
    }
    let n = 0;
    if (!wantHost) { const used = new Set(all.map(w => (w.deserializeAttachment() || {}).n)); n = 1; while (used.has(n)) n++; }
    this.ctx.acceptWebSocket(server, [wantHost ? 'host' : 'guest']);
    server.serializeAttachment({ n });
    if (!wantHost) { try { host.send(n + '|+'); } catch (e) {} server.send('#you' + n); }
    else server.send('#host');
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, message) {
    if (typeof message !== 'string') return;
    const me = (ws.deserializeAttachment() || {}).n;
    if (me !== 0) {                                           // a guest: only the host hears it
      const host = this.ctx.getWebSockets('host')[0];
      if (host) try { host.send(me + '|' + message); } catch (e) {}
      return;
    }
    const guests = this.ctx.getWebSockets('guest');
    if (message[0] === '*') { const text = message.slice(1); for (const g of guests) try { g.send(text); } catch (e) {} return; }
    if (message[0] === '!') { const n = +message.slice(1); for (const g of guests) if ((g.deserializeAttachment() || {}).n === n) try { g.close(4001, 'removed'); } catch (e) {} return; }
    const bar = message.indexOf('|'); if (bar < 1) return;
    const n = +message.slice(0, bar), text = message.slice(bar + 1);
    for (const g of guests) if ((g.deserializeAttachment() || {}).n === n) try { g.send(text); } catch (e) {}
  }

  gone(ws) {
    const me = (ws.deserializeAttachment() || {}).n;
    if (me === 0) { for (const g of this.ctx.getWebSockets('guest')) try { g.close(4002, 'hostleft'); } catch (e) {} return; }   // the room ends with its host
    const host = this.ctx.getWebSockets('host')[0];
    if (host && host !== ws) try { host.send(me + '|-'); } catch (e) {}
  }
  webSocketClose(ws, code) { try { ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye'); } catch (e) {} this.gone(ws); }
  webSocketError(ws) { this.gone(ws); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url), room = /^\/room\/([A-Z]{5})$/.exec(url.pathname);
    if (room) return env.ROOMS.get(env.ROOMS.idFromName(room[1])).fetch(request);
    if (/^\/[A-Za-z]{5}$/.test(url.pathname)) return env.ASSETS.fetch(new URL('/', url));   // a join link shows the game
    return env.ASSETS.fetch(request);
  },
};
