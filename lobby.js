// Lobby UI (Phase 4/5): LAN room create/join + online relay/P2P link.
// Host stays authoritative with core.js; peers' swing inputs are relayed
// to the host as {kind:"swing", timingMs, shot, aim, ts}. Bot takeover on
// disconnect is handled in game.js via botTimingMs (see docs/LAN-ONLINE.md).
import { LanTransport, RelayTransport, P2PTransport, inviteLink } from "./net.js";

const $ = (id) => document.getElementById(id);
let transport = null;

function setStatus(t) { const el = $("lobbyStatus"); if (el) el.textContent = t; }

function wire(t) {
  transport = t;
  t.onPeer = (players, code) => {
    setStatus(`রুম ${code || ""} · খেলোয়াড়: ${players.map(p => p.name).join(", ")}`);
    if (code) {
      const link = inviteLink(code, t.url || "");
      const el = $("inviteLink"); if (el) { el.value = link; el.classList.remove("hidden"); }
    }
    window.__transport = t;
  };
  t.onMessage = (from, data) => {
    if (!data) return;
    if (data.kind === "error") setStatus("ত্রুটি: " + data.message);
    // Host-authoritative outcome relayed back to peers:
    if (data.kind === "outcome") setStatus(`স্কোর আপডেট: ${JSON.stringify(data.score || {})} — ${data.text || ""}`);
    if (data.kind === "emote") setStatus(`${data.text || ""}`);
  };
}

async function open_(make, code) {
  try {
    const t = make();
    wire(t);
    setStatus("সংযোগ হচ্ছে…");
    await t.open(code || null);
  } catch (e) {
    setStatus("সংযোগ ব্যর্থ: " + (e && e.message || e));
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const name = () => ($("playerName") && $("playerName").value.trim()) || "খেলোয়াড়";
  const btnLanHost = $("btnLanHost"), btnLanJoin = $("btnLanJoin"),
        btnOnlineHost = $("btnOnlineHost"), btnP2P = $("btnP2P");
  if (btnLanHost) btnLanHost.onclick = () => {
    const host = ($("lanHost") && $("lanHost").value.trim()) || location.hostname;
    open_(() => new LanTransport(host, name()));
  };
  if (btnLanJoin) btnLanJoin.onclick = () => {
    const host = ($("lanHost") && $("lanHost").value.trim()) || location.hostname;
    const code = ($("roomCode") && $("roomCode").value.trim()) || prompt("4 সংখ্যার রুম কোড:");
    open_(() => new LanTransport(host, name()), code);
  };
  if (btnOnlineHost) btnOnlineHost.onclick = () => {
    const relay = ($("relayUrl") && $("relayUrl").value.trim()) || prompt("Relay URL (wss://…/ws):");
    if (relay) open_(() => new RelayTransport(relay, name()));
  };
  if (btnP2P) btnP2P.onclick = () => {
    const relay = ($("relayUrl") && $("relayUrl").value.trim()) || prompt("Signalling relay URL (wss://…/ws):");
    const code = ($("roomCode") && $("roomCode").value.trim()) || null;
    if (relay) open_(() => new P2PTransport(new RelayTransport(relay, name()), name()), code);
  };
  // Auto-open from ?room= / ?relay= / ?lan= links
  const q = new URLSearchParams(location.search);
  if (q.get("lan") || q.get("relay") || q.get("room")) {
    import("./net.js").then(m => open_(() => m.transportFromUrl(name()), q.get("room")));
  }
});
