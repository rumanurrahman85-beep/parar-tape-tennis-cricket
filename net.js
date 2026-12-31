// Transport layer (Phase 4/5) — gameplay code talks to ONE interface:
//   transport.send(data)            transport.onMessage = (from, data) => {}
//   transport.onPeer = (players) => {}   transport.close()
// Implementations: Local (solo), Lan (LAN server relay), Relay (public wss relay),
// P2P (WebRTC DataChannel, signalling via any relay/LAN room or manual copy-paste).
// The LAN/online host client stays authoritative using core.js; peers send
// timestamped inputs {kind:"swing"|"delivery"|"emote"|"chat", ...} and the
// host validates + broadcasts resolved outcomes. If a peer drops, the host
// calls botTimingMs() for its turns (bot takeover, Phase 4 spec).

export class LocalTransport {
  constructor() { this.onMessage = null; this.onPeer = null; this.players = [{ id: 0, name: "তুমি" }]; }
  async open() { this.onPeer && this.onPeer(this.players); }
  send() {}
  close() {}
}

export class RelayTransport {
  constructor(url, name) {
    this.url = url; this.name = name || "player";
    this.onMessage = null; this.onPeer = null; this.players = []; this.code = null; this.you = null;
  }
  async open(code = null) {
    this.ws = new WebSocket(this.url);
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === "created" || m.type === "joined") {
        this.code = m.code; this.you = m.you; this.players = m.players;
        this.onPeer && this.onPeer(this.players, this.code);
      } else if (m.type === "peer_joined" || m.type === "peer_left") {
        this.ws.send(JSON.stringify({ type: "ping" }));
        // players list refreshed on next join/create; keep simple roster update:
        if (m.type === "peer_joined") this.players.push(m.player);
        else this.players = this.players.filter(p => p.id !== m.player.id);
        this.onPeer && this.onPeer(this.players, this.code);
      } else if (m.type === "message") {
        this.onMessage && this.onMessage(m.from, m.data);
      } else if (m.type === "error") {
        this.onMessage && this.onMessage(0, { kind: "error", message: m.message });
      }
    };
    if (code) this.ws.send(JSON.stringify({ type: "join", code, name: this.name }));
    else this.ws.send(JSON.stringify({ type: "create", name: this.name }));
  }
  send(data) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ type: "relay", data })); }
  close() { try { this.ws && this.ws.close(); } catch {} }
}

// LanTransport = RelayTransport pointed at the PC LAN host (ws://<lan-ip>:8788/ws).
export class LanTransport extends RelayTransport {
  constructor(host, name) {
    super(`ws://${host || location.hostname}:8788/ws`, name);
  }
}

// P2PTransport — WebRTC DataChannel. Signalling reuses a RelayTransport room:
// offer/answer/ICE are relayed as {kind:"signal"} messages (or copy-paste if
// no relay is available). STUN publicly listed; TURN URLs come from config,
// never hardcoded secrets (Phase 5 spec).
export class P2PTransport {
  constructor(signalling, name, iceServers) {
    this.sig = signalling; this.name = name || "player"; this.iceServers = iceServers || [{ urls: "stun:stun.l.google.com:19302" }];
    this.onMessage = null; this.onPeer = null; this.players = []; this.pc = null; this.dc = null;
  }
  async open(code = null) {
    const RTC = window.RTCPeerConnection;
    if (!RTC) throw new Error("WebRTC not supported in this browser");
    this.pc = new RTC({ iceServers: this.iceServers });
    this.dc = this.pc.createDataChannel("game");
    this._wire();
    this.pc.onicecandidate = (e) => { if (e.candidate) this.sig.send({ kind: "signal", ice: e.candidate }); };
    this.sig.onMessage = (from, data) => {
      if (data && data.kind === "signal") this._signal(data);
      else this.onMessage && this.onMessage(from, data);
    };
    await this.sig.open(code);
    this.sig.onPeer = (players, c) => {
      this.players = players;
      this.onPeer && this.onPeer(players, c);
      // The later joiner creates the offer (avoids glare).
      if (players.length === 2 && this.sig.you === Math.max(...players.map(p => p.id))) this._offer();
    };
  }
  _wire() {
    const on = (dc) => {
      dc.onmessage = (ev) => { try { this.onMessage && this.onMessage(1, JSON.parse(ev.data)); } catch {} };
      dc.onopen = () => this.onPeer && this.onPeer(this.players, this.sig.code);
    };
    this.dc.onopen = () => on(this.dc);
    this.pc.ondatachannel = (e) => { this.dc = e.channel; on(this.dc); };
  }
  async _offer() {
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this.sig.send({ kind: "signal", offer });
  }
  async _signal(d) {
    if (d.offer) {
      await this.pc.setRemoteDescription(d.offer);
      const ans = await this.pc.createAnswer();
      await this.pc.setLocalDescription(ans);
      this.sig.send({ kind: "signal", answer: ans });
    } else if (d.answer) {
      await this.pc.setRemoteDescription(d.answer);
    } else if (d.ice) {
      try { await this.pc.addIceCandidate(d.ice); } catch {}
    }
  }
  send(data) {
    if (this.dc && this.dc.readyState === "open") this.dc.send(JSON.stringify(data));
    else this.sig.send(data); // fallback via relay until channel opens
  }
  close() { try { this.dc && this.dc.close(); this.pc && this.pc.close(); } catch {} this.sig.close(); }
}

export function transportFromUrl(name) {
  const q = new URLSearchParams(location.search);
  const relay = q.get("relay");
  const room = q.get("room");
  if (q.get("lan")) return new LanTransport(q.get("lan") === "1" ? location.hostname : q.get("lan"), name);
  if (relay) {
    return q.get("p2p")
      ? new P2PTransport(new RelayTransport(relay, name), name)
      : new RelayTransport(relay, name);
  }
  if (room) return new RelayTransport(`wss://${location.hostname}/ws`, name);
  return new LocalTransport();
}
export function inviteLink(code, relayUrl) {
  const u = new URL(location.href);
  u.search = "";
  u.searchParams.set("room", code);
  if (relayUrl) u.searchParams.set("relay", relayUrl);
  return u.toString();
}
