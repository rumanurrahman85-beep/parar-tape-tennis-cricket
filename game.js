import * as THREE from "three";
import {
  DELIVERIES, DIFFICULTY, VENUES, PLAYER_NAMES, BANTER,
  mulberry32, timingGrade, pickDelivery, resolveShot, resolveNoSwing,
  botTimingMs, createMatch, applyBall, formatBn, oversText,
} from "./core.js";

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;

let rng = mulberry32((Math.random() * 1e9) | 0);
let settings = { venue: "para", totalBalls: 6, difficulty: "medium", firstBallTrial: true, sixOutRule: false, bn: true };
try { Object.assign(settings, JSON.parse(localStorage.getItem("pttc_settings") || "{}")); } catch {}

let venue = VENUES.find((v) => v.id === settings.venue) || VENUES[0];
let diff = DIFFICULTY[settings.difficulty] || DIFFICULTY.medium;
let match = null;
let aim = 0; // -1 off | 0 straight | 1 leg
let lineOffset = 0;
let selectedDelivery = DELIVERIES[0];
let camMode = 0;
let paused = false, muted = false;
let gameTime = 0, phaseUntil = 0;
let state = "menu"; // menu|runup|delivery|hitflight|dead|waiting-bowl
let delivery = null, deliveryId = "", releaseTime = 0, flightT = 1, idealTime = 0;
let swung = false, botSwingAt = Infinity, botSwung = false;
let pending = null; // resolved outcome during hitflight
let ballVel = new THREE.Vector3(), bounced = false, runAttempted = false, extraRun = 0, runOut = false;
let swingAnimT = -1, scatterT = -1, lastBanterKey = "";
let ballSeq = 0;

// ---------- Audio (procedural Web Audio) ----------
let actx = null;
function audio() {
  if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; } }
  if (actx.state === "suspended") actx.resume();
  return actx;
}
function tone(freq, dur, type = "sine", gain = 0.15, slideTo = null) {
  if (muted) return; const c = audio(); if (!c) return;
  const o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, c.currentTime);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), c.currentTime + dur);
  g.gain.setValueAtTime(gain, c.currentTime); g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + dur);
  o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime + dur);
}
function noiseBurst(dur = 0.12, freq = 800, gain = 0.2) {
  if (muted) return; const c = audio(); if (!c) return;
  const len = Math.floor(c.sampleRate * dur), buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource(); src.buffer = buf;
  const f = c.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = freq; f.Q.value = 0.8;
  const g = c.createGain(); g.gain.setValueAtTime(gain, c.currentTime); g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + dur);
  src.connect(f).connect(g).connect(c.destination); src.start();
}
const sfxTok = () => { tone(220, 0.08, "square", 0.18, 90); noiseBurst(0.05, 2400, 0.12); };
const sfxBounce = () => tone(95, 0.09, "sine", 0.12, 55);
const sfxCheer = () => { noiseBurst(0.9, 900, 0.22); setTimeout(() => noiseBurst(0.6, 1300, 0.15), 120); };
const sfxWicket = () => { tone(420, 0.35, "sawtooth", 0.12, 110); noiseBurst(0.2, 500, 0.18); };
const sfxClick = () => tone(700, 0.05, "sine", 0.08);

// ---------- Three setup ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
$("app").appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(venue.sky);
scene.fog = new THREE.FogExp2(venue.fog, 0.008);
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 300);
camera.position.set(0, 7.5, 17);

const hemi = new THREE.HemisphereLight(0xfff4dd, 0x6b7a52, 0.75);
scene.add(hemi);
const sun = new THREE.DirectionalLight(venue.sun, 1.25);
sun.position.set(18, 26, 12);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.left = -34; sun.shadow.camera.right = 34;
sun.shadow.camera.top = 30; sun.shadow.camera.bottom = -30;
scene.add(sun);
const flood1 = new THREE.SpotLight(0xffffff, 0, 90, 0.7, 0.5);
const flood2 = new THREE.SpotLight(0xffffff, 0, 90, 0.7, 0.5);
flood1.position.set(-16, 14, -10); flood2.position.set(16, 14, 10);
scene.add(flood1, flood2, flood1.target, flood2.target);

const clock = new THREE.Clock();
addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------- Helpers ----------
function mat(color, opts = {}) { return new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.02, ...opts }); }
function box(w, h, d, color, x = 0, y = 0, z = 0, opts) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color, opts));
  m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; return m;
}
function canvasTexture(draw, w = 512, h = 128) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const SKINS = [0xc68642, 0xa0663a, 0x8d5524, 0xe0ac69, 0x704214];
function makePerson({ shirt = 0xdc2626, pants = 0x222222, skin = 0xa0663a, h = 1.72 } = {}) {
  const g = new THREE.Group();
  const s = h / 1.72;
  function limb(x, y, len, r, color) {
    const pivot = new THREE.Group(); pivot.position.set(x, y, 0);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.85, len, 8), mat(color));
    m.position.y = -len / 2; m.castShadow = true; pivot.add(m); g.add(pivot); return pivot;
  }
  const legL = limb(-0.11, 0.88 * s, 0.82 * s, 0.055, pants);
  const legR = limb(0.11, 0.88 * s, 0.82 * s, 0.055, pants);
  const torsoMat = mat(shirt);
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.19 * s, 0.42 * s, 4, 10), torsoMat);
  torso.position.y = 1.22 * s; torso.castShadow = true; g.add(torso);
  const armL = limb(-0.27 * s, 1.42 * s, 0.62 * s, 0.045, shirt);
  const armR = limb(0.27 * s, 1.42 * s, 0.62 * s, 0.045, shirt);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.155 * s, 14, 12), mat(skin));
  head.position.y = 1.68 * s; head.castShadow = true; g.add(head);
  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.162 * s, 14, 10), mat(0x1a120b));
  hair.position.set(0, 1.74 * s, -0.02); hair.scale.set(1, 0.72, 1); g.add(hair);
  return { group: g, armL, armR, legL, legR, torsoMat, s };
}
function faceToward(p, targetX, targetZ) {
  p.group.rotation.y = Math.atan2(targetX - p.group.position.x, targetZ - p.group.position.z);
}
function swingLimbs(p, t, speed = 10, amp = 0.65) {
  p.legL.rotation.x = Math.sin(t * speed) * amp;
  p.legR.rotation.x = -Math.sin(t * speed) * amp;
  p.armL.rotation.x = -Math.sin(t * speed) * amp * 0.8;
  p.armR.rotation.x = Math.sin(t * speed) * amp * 0.8;
}
function idleLimbs(p, t) {
  const b = Math.sin(t * 1.8) * 0.05;
  p.legL.rotation.x = 0.05; p.legR.rotation.x = -0.05;
  p.armL.rotation.x = b; p.armR.rotation.x = -b;
  p.group.position.y = Math.abs(Math.sin(t * 1.8)) * 0.02;
}

// ---------- Scene build ----------
let decor = null; // rebuilt per venue
let groundMesh = null, pitchMesh = null, ballMesh, keeper, batter, bowler, batPivot;
let stumpsA = [], stumpsB = []; // brick meshes with home transforms
let fielders = [];
let rainPoints = null, floodPoles = null;

function makeStumps(x) {
  const arr = [];
  for (let i = 0; i < 3; i++) {
    const b = box(0.24, 0.115, 0.12, 0xb03a2a, x, 0.06 + i * 0.115, (i - 1) * 0.01);
    b.userData.home = { p: b.position.clone(), r: b.rotation.clone() };
    b.userData.vel = new THREE.Vector3();
    scene.add(b); arr.push(b);
  }
  return arr;
}
function resetStumps() {
  for (const b of [...stumpsA, ...stumpsB]) {
    b.position.copy(b.userData.home.p); b.rotation.copy(b.userData.home.r);
    b.userData.vel.set(0, 0, 0); b.userData.spin = 0;
  }
}
function scatterStumps(arr) {
  for (const b of arr) {
    b.userData.vel.set((rng() - 0.3) * 4, 2.5 + rng() * 2.5, (rng() - 0.5) * 4);
    b.userData.spin = (rng() - 0.5) * 18;
  }
  scatterT = 0;
}

function buildVenue() {
  if (decor) { scene.remove(decor); decor.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); }); }); }
  decor = new THREE.Group(); scene.add(decor);
  const v = venue;
  scene.background.set(v.sky);
  scene.fog = new THREE.FogExp2(v.fog, v.id === "night" ? 0.014 : 0.008);
  sun.intensity = v.sun; sun.color.set(v.sun === 0.15 ? 0xdfeaff : 0xfff1d6);
  hemi.intensity = v.id === "night" ? 0.3 : 0.75;
  flood1.intensity = flood2.intensity = v.id === "night" ? 450 : 0;

  groundMesh = new THREE.Mesh(new THREE.PlaneGeometry(v.boundX * 2 + 24, v.boundZ * 2 + 24), mat(v.ground));
  groundMesh.rotation.x = -Math.PI / 2; groundMesh.receiveShadow = true; decor.add(groundMesh);
  // grass patches (para/paddy/rainy)
  if (["para", "paddy", "rainy"].includes(v.id)) {
    for (let i = 0; i < 14; i++) {
      const p = new THREE.Mesh(new THREE.CircleGeometry(1.5 + rng() * 2.5, 10), mat(v.id === "paddy" ? 0xb8944a : 0x69963f));
      p.rotation.x = -Math.PI / 2; p.position.set((rng() - 0.5) * v.boundX * 2, 0.012, (rng() - 0.5) * v.boundZ * 2);
      if (Math.abs(p.position.z) < 2.2 && Math.abs(p.position.x) < 9) continue;
      p.receiveShadow = true; decor.add(p);
    }
  }
  pitchMesh = box(17, 0.05, 2.8, v.pitch, 0, 0.025, 0, { roughness: 1 });
  decor.add(pitchMesh);
  for (const sx of [-7.5, 7.5]) {
    const crease = box(0.12, 0.02, 2.8, 0xffffff, sx, 0.055, 0); crease.castShadow = false; decor.add(crease);
  }
  if (v.id === "rainy") {
    for (let i = 0; i < 9; i++) {
      const pud = new THREE.Mesh(new THREE.CircleGeometry(0.9 + rng() * 1.6, 14), mat(0x7d94a6, { roughness: 0.15, metalness: 0.35 }));
      pud.rotation.x = -Math.PI / 2; pud.position.set((rng() - 0.5) * v.boundX * 1.4, 0.015, (rng() - 0.5) * v.boundZ * 1.4);
      decor.add(pud);
    }
  }
  // boundary walls / parapet / gully buildings
  const wallMat = 0xa8543f;
  function sideWall(w, d, x, z, hgt = 1.0, color = wallMat) { const m = box(w, hgt, d, color, x, hgt / 2, z); decor.add(m); return m; }
  sideWall(v.boundX * 2 + 1, 0.5, 0, -v.boundZ - 0.25, v.id === "gully" ? 6 : 1.1);
  sideWall(v.boundX * 2 + 1, 0.5, 0, v.boundZ + 0.25, v.id === "gully" ? 6 : 1.1);
  sideWall(0.5, v.boundZ * 2 + 1, -v.boundX - 0.25, 0, v.id === "gully" ? 6 : 1.1);
  sideWall(0.5, v.boundZ * 2 + 1, v.boundX + 0.25, 0, v.id === "gully" ? 6 : 1.1);
  // graffiti board on far wall
  const grafTex = canvasTexture((c, w, h) => {
    c.fillStyle = "#f3e5c3"; c.fillRect(0, 0, w, h); c.strokeStyle = "#8a5a33"; c.lineWidth = 10; c.strokeRect(5, 5, w - 10, h - 10);
    c.fillStyle = "#166534"; c.font = "bold 44px sans-serif"; c.textAlign = "center";
    c.fillText("গাছ লাগান, পরিবেশ বাঁচান", w / 2, h / 2 + 16);
  }, 768, 128);
  const graf = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.7), new THREE.MeshStandardMaterial({ map: grafTex, roughness: 0.9 }));
  graf.position.set(-4, 1.6, -v.boundZ - 0.55); decor.add(graf);

  if (v.id === "para" || v.id === "paddy") {
    // school building (para) / huts (paddy)
    const school = new THREE.Group();
    school.add(box(11, 5.5, 4, 0x9fd8b4, 0, 2.75, 0));
    school.add(box(11.6, 0.35, 4.6, 0x166534, 0, 5.7, 0));
    for (let i = 0; i < 6; i++) school.add(box(1.1, 1.2, 0.1, 0xbfe8ff, -4 + i * 1.6, 2.2, 2.05, { emissive: 0x335566 }));
    school.add(box(1.4, 2.2, 0.12, 0x7c4a21, 0, 1.1, 2.05));
    school.position.set(-8, 0, -v.boundZ - 6.5); decor.add(school);
    // tin houses
    for (const [hx, hz, col] of [[13, -v.boundZ - 3, 0xfacc15], [18, -v.boundZ - 5, 0x7cc4e8], [-16, v.boundZ + 5, 0xf8a5b8]]) {
      const hut = new THREE.Group();
      hut.add(box(4, 2.4, 3.2, col, 0, 1.2, 0));
      const roof = new THREE.Mesh(new THREE.ConeGeometry(3.1, 1.2, 4), mat(0x8a8f98, { metalness: 0.4, roughness: 0.5 }));
      roof.position.y = 3.0; roof.rotation.y = Math.PI / 4; roof.castShadow = true; hut.add(roof);
      hut.position.set(hx, 0, hz); decor.add(hut);
    }
    // tea stall
    const stall = new THREE.Group();
    stall.add(box(3.2, 1.1, 1.4, 0x8a5a33, 0, 0.55, 0));
    stall.add(box(3.6, 0.12, 1.9, 0xdc2626, 0, 2.3, 0));
    for (const px of [-1.5, 1.5]) stall.add(box(0.12, 2.3, 0.12, 0x6b4423, px, 1.15, 0.7));
    const signTex = canvasTexture((c, w, h) => {
      c.fillStyle = "#7c2d12"; c.fillRect(0, 0, w, h); c.fillStyle = "#fde68a";
      c.font = "bold 52px sans-serif"; c.textAlign = "center"; c.fillText("☕ চায়ের দোকান", w / 2, h / 2 + 18);
    }, 512, 96);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 0.6), new THREE.MeshStandardMaterial({ map: signTex }));
    sign.position.set(0, 2.65, 0.98); stall.add(sign);
    stall.position.set(-v.boundX + 3, 0, v.boundZ - 1.5); stall.rotation.y = 0.4; decor.add(stall);
    // trees
    for (const [tx, tz] of [[-v.boundX - 3, -v.boundZ + 4], [v.boundX + 3, -v.boundZ + 6], [-v.boundX - 4, v.boundZ - 5], [v.boundX + 4, v.boundZ - 3], [10, -v.boundZ - 5]]) {
      const tree = new THREE.Group();
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.32, 3.2, 7), mat(0x6b4a2f));
      trunk.position.y = 1.6; trunk.castShadow = true; tree.add(trunk);
      for (let i = 0; i < 3; i++) {
        const s = new THREE.Mesh(new THREE.SphereGeometry(1.5 - i * 0.25, 10, 8), mat(0x4e7d32));
        s.position.set((rng() - 0.5) * 1.4, 3.6 + i * 0.8, (rng() - 0.5) * 1.4); s.castShadow = true; tree.add(s);
      }
      tree.position.set(tx, 0, tz); tree.userData.tree = true; decor.add(tree);
    }
    // football goalpost
    const goal = new THREE.Group();
    const postMat = mat(0xf8fafc, { roughness: 0.4, metalness: 0.5 });
    for (const px of [-1.8, 1.8]) { const p = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.4, 8), postMat); p.position.set(px, 1.2, 0); p.castShadow = true; goal.add(p); }
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 3.7, 8), postMat);
    bar.rotation.z = Math.PI / 2; bar.position.y = 2.4; goal.add(bar);
    goal.position.set(v.boundX - 1.5, 0, -v.boundZ + 3); goal.rotation.y = -0.5; decor.add(goal);
  }
  if (v.id === "rooftop") {
    for (const [tx, tz, col] of [[-6, -v.boundZ - 2, 0x2563eb], [5, -v.boundZ - 3, 0x111827], [-8, v.boundZ + 3, 0x2563eb]]) {
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 1.6, 14), mat(col, { roughness: 0.5 }));
      tank.position.set(tx, 0.8, tz); tank.castShadow = true; decor.add(tank);
    }
    decor.add(box(3, 2.2, 2.6, 0xcbb9a0, v.boundX + 0.5, 1.1, -v.boundZ + 2)); // stair room
    // skyline
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2, r = 42 + rng() * 18, hgt = 6 + rng() * 14;
      decor.add(box(5 + rng() * 5, hgt, 5, [0x9db4c8, 0xb8a888, 0x8fa3b8][i % 3], Math.cos(ang) * r, hgt / 2 - 1, Math.sin(ang) * r));
    }
    // laundry line
    const lineMat = mat(0x333333);
    const line = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 7, 5), lineMat);
    line.rotation.z = Math.PI / 2; line.position.set(-6, 3, v.boundZ + 1); decor.add(line);
    for (let i = 0; i < 4; i++) decor.add(box(1.1, 1.3, 0.04, [0xef4444, 0xeab308, 0x22c55e, 0x3b82f6][i], -8.4 + i * 1.6, 2.25, v.boundZ + 1));
  }
  if (v.id === "night") {
    floodPoles = new THREE.Group();
    for (const [fx, fz] of [[-v.boundX - 2, -v.boundZ - 2], [v.boundX + 2, -v.boundZ - 2], [-v.boundX - 2, v.boundZ + 2], [v.boundX + 2, v.boundZ + 2]]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 9, 8), mat(0x44484f, { metalness: 0.6, roughness: 0.4 }));
      pole.position.set(fx, 4.5, fz); pole.castShadow = true; floodPoles.add(pole);
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 8), new THREE.MeshBasicMaterial({ color: 0xfff6d8 }));
      lamp.position.set(fx, 9.2, fz); floodPoles.add(lamp);
    }
    decor.add(floodPoles);
  }
  if (v.id === "rainy") {
    const N = 900, pos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) { pos[i * 3] = (rng() - 0.5) * 70; pos[i * 3 + 1] = rng() * 22; pos[i * 3 + 2] = (rng() - 0.5) * 55; }
    const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    rainPoints = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xcfe4f5, size: 0.14, transparent: true, opacity: 0.7 }));
    decor.add(rainPoints);
  } else rainPoints = null;
}

function makeBat() {
  const g = new THREE.Group();
  const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.3, 8), mat(0x1e3a8a));
  handle.position.y = 0.15; g.add(handle);
  for (let i = 0; i < 3; i++) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.028, 0.008, 6, 12), mat(i % 2 ? 0xffffff : 0x3b82f6));
    ring.position.y = 0.08 + i * 0.07; ring.rotation.x = Math.PI / 2; g.add(ring);
  }
  const blade = box(0.11, 0.85, 0.05, 0xd9a066, 0, -0.42, 0);
  g.add(blade);
  return g;
}

function initActors() {
  batter = makePerson({ shirt: 0xdc2626, pants: 0xf1f5f9, skin: SKINS[0] });
  batter.group.position.set(7.5, 0, 0.25); batter.group.rotation.y = -Math.PI / 2 + 0.35;
  scene.add(batter.group);
  batPivot = new THREE.Group(); batPivot.position.set(0.28, 1.05, 0.30);
  const bat = makeBat(); bat.rotation.z = 0.5; batPivot.add(bat); batter.group.add(batPivot);
  bowler = makePerson({ shirt: 0x2563eb, pants: 0x111827, skin: SKINS[1] });
  bowler.group.position.set(-11, 0, 0); bowler.group.rotation.y = Math.PI / 2;
  scene.add(bowler.group);
  keeper = makePerson({ shirt: 0x2563eb, pants: 0x111827, skin: SKINS[2], h: 1.62 });
  keeper.group.position.set(9.3, 0, 0); keeper.group.rotation.y = -Math.PI / 2; keeper.group.scale.y = 0.78;
  scene.add(keeper.group);
  const homes = [[-1, -8], [-5, 7], [-13, -5], [-15, 10], [3, -11]];
  fielders = homes.map(([fx, fz], i) => {
    const p = makePerson({ shirt: 0x2563eb, pants: 0xf8fafc, skin: SKINS[i % SKINS.length], h: 1.62 + (i % 3) * 0.06 });
    p.group.position.set(fx, 0, fz); p.home = new THREE.Vector3(fx, 0, fz); p.moving = false;
    scene.add(p.group); return p;
  });
  ballMesh = new THREE.Mesh(new THREE.SphereGeometry(0.13, 14, 12), mat(0xf5d90a, { roughness: 0.55 }));
  const seam = new THREE.Mesh(new THREE.TorusGeometry(0.125, 0.018, 6, 20), mat(0xffffff));
  seam.rotation.x = Math.PI / 3; ballMesh.add(seam);
  ballMesh.castShadow = true; scene.add(ballMesh);
  stumpsA = makeStumps(-7.5); stumpsB = makeStumps(7.5);
}
initActors();
buildVenue();

// ball trail
const TRAIL_N = 22;
const trailPos = new Float32Array(TRAIL_N * 3);
const trailGeo = new THREE.BufferGeometry();
trailGeo.setAttribute("position", new THREE.BufferAttribute(trailPos, 3));
const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55 }));
scene.add(trail);
let trailPts = [];
function pushTrail() {
  trailPts.unshift(ballMesh.position.clone());
  if (trailPts.length > TRAIL_N) trailPts.pop();
  for (let i = 0; i < TRAIL_N; i++) {
    const p = trailPts[Math.min(i, trailPts.length - 1)] || ballMesh.position;
    trailPos[i * 3] = p.x; trailPos[i * 3 + 1] = p.y; trailPos[i * 3 + 2] = p.z;
  }
  trailGeo.attributes.position.needsUpdate = true;
}
function clearTrail() { trailPts = []; pushTrail(); }

// ---------- Match / game state ----------
const BALL_R = 0.13;
let deliverySeq = 0;
let ballState = "idle"; // idle|runup|flight|hit|dead
let flight = null; // {t0, dur, from, bounce, contact, delivery, lineZ, contactZ, bounced}
let hitFlight = null; // {vel, t0, bounced, fielderTarget}
let deadUntil = 0;
let recentDeliveryIds = [];
let selectedIdx = 0;
let lineIdx = 0; // -2..2 *0.35
const LINE_STEPS = [-0.7, -0.35, 0, 0.35, 0.7];

function fmt(n) { return settings.bn ? formatBn(n) : String(n); }
function updateHUD() {
  if (!match) return;
  const inn = match.innings - 1;
  $("scoreLine").textContent = `${fmt(match.score[inn])}/${fmt(match.wickets[inn])}`;
  const ballsLeft = match.ballsPerOver * match.overs * 2 - (match.ballsBowled[0] + match.ballsBowled[1]);
  $("ballLine").textContent = match.done ? "ম্যাচ শেষ" :
    `বল ${fmt(match.ballsBowled[inn])}/${fmt(match.ballsPerOver * match.overs)} · ওভার ${oversText(match)} · ইনিংস ${fmt(match.innings)}`;
  $("targetLine").textContent = match.innings === 2 && match.target
    ? `টার্গেট ${fmt(match.target)} · ${match.score[1] >= match.target ? "জিতেছে!" : `দরকার ${fmt(match.target - match.score[1])} রান, ${fmt(Math.max(0, ballsLeft < 0 ? 0 : (match.ballsPerOver * match.overs - match.ballsBowled[1])))} বল বাকি`}` : "";
  const names = ["তুমি (পাড়া XI)", "বট XI"];
  $("scoreLine").title = `${names[inn]} ব্যাট করছে`;
}
let banterTimer = null;
function showBanter(key) {
  const arr = BANTER[key]; if (!arr) return;
  let txt; do { txt = arr[Math.floor(rng() * arr.length)]; } while (txt === lastBanterKey && arr.length > 1);
  lastBanterKey = txt;
  const el = $("banter"); el.textContent = txt; el.classList.add("show");
  clearTimeout(banterTimer); banterTimer = setTimeout(() => el.classList.remove("show"), 2600);
}
function showBanner(text, dur = 1600, color = "#FACC15") {
  const el = $("banner"); el.textContent = text; el.style.color = color; el.classList.remove("hidden");
  el.style.animation = "none"; void el.offsetWidth; el.style.animation = "";
  setTimeout(() => el.classList.add("hidden"), dur);
}
function setAim(a) {
  aim = clamp(a, -1, 1);
  $("aimLabel").textContent = aim < 0 ? "অফ সাইড ◀" : aim > 0 ? "লেগ সাইড ▶" : "সোজা";
}

function resetPositions() {
  ballState = "idle"; flight = null; hitFlight = null; pending = null; swung = false; botSwung = false;
  resetStumps(); trailPts = [];
  batter.group.position.set(7.5, 0, 0.25); batter.group.rotation.y = -Math.PI / 2 + 0.35;
  bowler.group.position.set(-11, 0, 0);
  keeper.group.position.set(9.3, 0, 0);
  for (const f of fielders) { f.group.position.copy(f.home); f.moving = false; faceToward(f, 0, 0); }
  ballMesh.position.set(-10.5, 1.1, 0);
  $("timingRing").style.transform = "scale(1)"; $("timingRing").classList.remove("perfect");
  updateHUD();
}

function startBall() {
  if (!match || match.over) return;
  resetPositions();
  deliverySeq++;
  deliveryId = "ball-" + deliverySeq;
  const playerBowling = match.innings === 2;
  let del;
  if (playerBowling) {
    del = selectedDelivery;
  } else {
    del = pickDelivery(rng, recentDeliveryIds);
    if (settings.difficulty === "hard" && rng() < 0.2) del = DELIVERIES[5]; // yorker bias
  }
  recentDeliveryIds.push(del.id); if (recentDeliveryIds.length > 6) recentDeliveryIds.shift();
  const speed = lerp(del.speedMin, del.speedMax, rng()) * (settings.difficulty === "easy" && !playerBowling ? 0.82 : settings.difficulty === "hard" && !playerBowling ? 1.05 : 1);
  const lineZ = playerBowling ? LINE_STEPS[lineIdx] + del.swing * 0.15 : (rng() * 1.2 - 0.6) + del.swing * 0.35;
  flight = {
    del, speed, lineZ,
    contactZ: lineZ + del.swing * 0.45,
    bounceFrac: del.bounceFrac,
    dur: 15 / (speed * 0.52), // visual flight seconds (scaled for reaction)
    t0: 0,
  };
  flight.dur = clamp(flight.dur, 0.75, 1.9);
  ballState = "runup"; phaseUntil = gameTime + 0.95;
  bowler.group.position.set(-11.5, 0, 0);
  $("deliveryPanel").classList.toggle("hidden", !playerBowling);
  $("touchControls").classList.toggle("hidden", playerBowling);
  $("btnBowl").disabled = !playerBowling;
}

function releaseBall() {
  const from = new THREE.Vector3(-6.9, 2.0, flight.lineZ * 0.4);
  const bounceX = lerp(-6.9, 7.3, flight.del.bounceFrac);
  const bounce = new THREE.Vector3(bounceX, BALL_R, flight.lineZ);
  const contactH = flight.del.isYorker ? 0.28 : flight.del.isBouncer ? 1.55 : 0.75 + flight.del.bounce * 0.5;
  const contact = new THREE.Vector3(7.3, contactH, flight.contactZ);
  flight.from = from; flight.bounce = bounce; flight.contact = contact;
  flight.t0 = gameTime; flight.ideal = flight.t0 + flight.dur;
  ballState = "flight"; swung = false; botSwung = false;
  botSwingAt = flight.ideal + botTimingMs(rng, settings.difficulty) / 1000;
  clearTrail();
  tone(600, 0.12, "sine", 0.05, 900); // release whoosh-ish
}

function ballFlightPos(t) {
  const bf = flight.del.bounceFrac;
  const arc1 = 0.25 + flight.del.bounce * 0.45;
  const arc2 = flight.del.isBouncer ? 0.9 : flight.del.isYorker ? 0.04 : 0.3;
  if (t < bf) {
    const u = t / bf;
    ballMesh.position.lerpVectors(flight.from, flight.bounce, u);
    ballMesh.position.y += Math.sin(u * Math.PI) * arc1;
  } else {
    const u = (t - bf) / (1 - bf);
    ballMesh.position.lerpVectors(flight.bounce, flight.contact, u);
    ballMesh.position.y += Math.sin(u * Math.PI) * arc2;
  }
  ballMesh.rotation.x -= 0.25;
}

function playerSwing(shot) {
  if (ballState !== "flight" || swung || match.innings !== 1) return;
  swung = true; swingAnimT = 0; sfxTok();
  const timingMs = (gameTime - flight.ideal) * 1000;
  const firstTrial = settings.firstBallTrial && match.ballsBowled[0] + match.ballsBowled[1] === 0;
  const res = resolveShot({ timingMs, shot, aim, delivery: flight.del, rng, firstBallTrial: firstTrial, sixOutRule: settings.sixOutRule });
  contactBall(res, shot);
}

function botSwing() {
  if (botSwung || ballState !== "flight") return;
  botSwung = true; swingAnimT = 0; sfxTok();
  const timingMs = (gameTime - flight.ideal) * 1000;
  const batAim = rng() < 0.5 ? 0 : (rng() < 0.5 ? -1 : 1);
  const shot = rng() < 0.45 ? "loft" : rng() < 0.75 ? "ground" : "defend";
  const firstTrial = settings.firstBallTrial && match.ballsBowled[0] + match.ballsBowled[1] === 0;
  const res = resolveShot({ timingMs, shot, aim: batAim, delivery: flight.del, rng, firstBallTrial: firstTrial, sixOutRule: settings.sixOutRule });
  contactBall(res, shot);
}

function contactBall(res, shot) {
  ballMesh.position.copy(flight.contact);
  if (res.outcome === "runs" && res.runs === 0 && shot === "defend") {
    // dribble dead in front
    finishBall(res, shot);
    return;
  }
  if (res.outcome === "bowled") {
    // ball through to stumps
    ballState = "dead"; phaseUntil = gameTime + 0.9;
    pending = { res, kind: "bowled" };
    ballMesh.position.set(7.55, 0.35, flight.contactZ);
    scatterStumps(stumpsB);
    sfxWicket();
    return;
  }
  // launch hit
  const dirA = THREE.MathUtils.degToRad(res.dirAngleDeg);
  const dir = new THREE.Vector3(-Math.cos(dirA), 0, Math.sin(dirA)).normalize();
  const elev = THREE.MathUtils.degToRad(res.elevationDeg);
  let speed = res.launchSpeed;
  if (res.runs >= 4) {
    // scale speed so ball reaches boundary along dir
    const toBound = Math.min(
      dir.x < -0.01 ? (ballMesh.position.x + venue.boundX) / -dir.x : 999,
      Math.abs(dir.z) > 0.01 ? (venue.boundZ - Math.abs(ballMesh.position.z)) / Math.abs(dir.z) : 999,
    );
    const need = Math.sqrt(Math.max(4, toBound + 3) * 9.81 / Math.max(0.12, Math.sin(2 * elev)));
    speed = clamp(Math.max(speed, need), 16, 38);
  }
  ballVel.set(dir.x * speed * Math.cos(elev), speed * Math.sin(elev), dir.z * speed * Math.cos(elev));
  hitFlight = { t0: gameTime, bounced: false, firstBouncePlayed: false, res, shot };
  pending = res;
  ballState = "hit";
  if (res.grade === "Perfect" && shot === "loft") { showBanner(res.textBn + " 🔥", 1200); }
  if (res.outcome === "runs" && res.runs >= 4) sfxCheer();
}

function noSwingFinish() {
  const onStumps = Math.abs(flight.contactZ) < 0.45;
  const firstTrial = settings.firstBallTrial && match.ballsBowled[0] + match.ballsBowled[1] === 0;
  const res = resolveNoSwing({ delivery: flight.del, onStumps, rng, firstBallTrial });
  if (res.outcome === "bowled") {
    ballMesh.position.set(7.55, 0.3, flight.contactZ);
    scatterStumps(stumpsB); sfxWicket();
  } else {
    ballMesh.position.set(9.2, 1.0, flight.contactZ * 0.5); // keeper gloves
    tone(300, 0.08, "sine", 0.1, 150);
  }
  ballState = "dead"; phaseUntil = gameTime + 0.95; pending = res;
}

function finishBall(res, shot) {
  const beforeInnings = match.innings;
  const applied = applyBall(match, deliveryId, res);
  if (!applied.applied) { ballState = "idle"; return; }
  updateHUD();
  const label = res.textBn || (res.outcome === "runs" ? `${res.runs} রান` : res.outcome);
  const color = res.outcome === "runs" && res.runs >= 6 ? "#FACC15" : res.outcome === "runs" && res.runs === 4 ? "#4ade80" : res.outcome !== "runs" ? "#f87171" : "#fff";
  showBanner(label, 1700, color);
  const bkey = res.outcome === "bowled" || res.outcome === "caught" || res.outcome === "sixout" ? "wicket" : res.runs >= 6 ? "six" : res.runs === 4 ? "four" : res.runs === 0 ? "dot" : "run";
  if (BANTER[bkey]) showBanter(bkey);
  if (navigator.vibrate) navigator.vibrate(res.outcome !== "runs" ? [60, 40, 60] : 25);
  ballState = "dead"; phaseUntil = gameTime + 1.7;
  if (match.over) { setTimeout(showResult, 900); }
  else if (match.innings !== beforeInnings) {
    setTimeout(() => { showBanner("ইনিংস শেষ! এবার তুমি বোলার! 🏏", 2200, "#93c5fd"); applySideColors(); }, 900);
  }
}

function applySideColors() {
  const playerBowling = match && match.innings === 2;
  const teamPlayer = 0xdc2626, teamBot = 0x2563eb;
  bowler.torsoMat.color.set(playerBowling ? teamPlayer : teamBot);
  batter.torsoMat.color.set(playerBowling ? teamBot : teamPlayer);
  keeper.torsoMat.color.set(playerBowling ? teamPlayer : teamBot);
  for (const f of fielders) f.torsoMat.color.set(playerBowling ? teamPlayer : teamBot);
}

function hitPhysicsStep(dt) {
  const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
  const sdt = dt / steps;
  const res = hitFlight.res;
  for (let i = 0; i < steps; i++) {
    ballVel.y -= 9.81 * sdt;
    ballVel.multiplyScalar(1 - 0.10 * sdt);
    ballMesh.position.addScaledVector(ballVel, sdt);
    const p = ballMesh.position;
    if (p.y < BALL_R) {
      p.y = BALL_R;
      if (Math.abs(ballVel.y) > 0.6) { ballVel.y = -ballVel.y * venue.bounce * 0.85; ballVel.x *= 0.82; ballVel.z *= 0.82; }
      else ballVel.y = 0;
      if (!hitFlight.bounced) { hitFlight.bounced = true; if (Math.abs(ballVel.y) > 0.5 || ballVel.length() > 2) sfxBounce(); }
    }
    // boundary
    const outX = Math.abs(p.x) > venue.boundX, outZ = Math.abs(p.z) > venue.boundZ;
    if (outX || outZ) {
      if (res.runs >= 4 || !hitFlight.bounced) {
        finishBall(res, hitFlight.shot);
        return;
      }
      // wall bounce for small runs
      if (outX) { p.x = Math.sign(p.x) * venue.boundX; ballVel.x *= -0.6; }
      if (outZ) { p.z = Math.sign(p.z) * venue.boundZ; ballVel.z *= -0.6; }
      tone(140, 0.08, "sine", 0.12, 70);
    }
  }
  ballMesh.rotation.x -= ballVel.length() * dt * 0.6;
  // fielders chase + intercept
  const diffSpeed = diff.fieldSpeed;
  let nearest = null, nd = 1e9;
  for (const f of fielders) {
    const fp = f.group.position;
    const dx = ballMesh.position.x - fp.x, dz = ballMesh.position.z - fp.z;
    const d = Math.hypot(dx, dz);
    if (d < nd) { nd = d; nearest = f; }
    if (d > 0.4) {
      const sp = diffSpeed * (ballMesh.position.y > 2 ? 0.85 : 1);
      fp.x += (dx / d) * Math.min(d, sp * dt); fp.z += (dz / d) * Math.min(d, sp * dt);
      f.moving = true; faceToward(f, ballMesh.position.x, ballMesh.position.z);
    } else f.moving = false;
  }
  if (nearest && nd < 0.95 && ballMesh.position.y < 1.35) {
    if (res.outcome === "caught") { sfxTok(); finishBall(res, hitFlight.shot); return; }
    if (res.runs >= 4) {
      const adj = { ...res, runs: 2, textBn: "ভালো ফিল্ডিং! ২ রান" };
      finishBall(adj, hitFlight.shot); return;
    }
    finishBall(res, hitFlight.shot); return;
  }
  if (gameTime - hitFlight.t0 > 5 || ballVel.length() < 0.7) finishBall(res, hitFlight.shot);
}

// ---------- UI wiring ----------
function buildDeliveryButtons() {
  const wrap = $("deliveryButtons"); wrap.innerHTML = "";
  DELIVERIES.forEach((d, i) => {
    const b = document.createElement("button");
    b.textContent = `${i + 1}. ${d.nameBn}`;
    if (i === selectedIdx) b.classList.add("sel");
    b.onclick = () => { selectedIdx = i; selectedDelivery = d; sfxClick(); buildDeliveryButtons(); };
    wrap.appendChild(b);
  });
  const lname = lineIdx === 0 ? "মাঝখানে (স্টাম্পে)" : lineIdx < 0 ? "অফ সাইডে" : "লেগ সাইডে";
  $("lineLabel").textContent = `লাইন: ${lname} · ${selectedDelivery.nameBn}`;
}
buildDeliveryButtons();

function showDaag() {
  $("menu").classList.add("hidden");
  $("daag").classList.remove("hidden");
  const order = [...PLAYER_NAMES].sort(() => rng() - 0.5);
  const list = $("daagList"); list.innerHTML = "";
  order.forEach((n, i) => {
    const s = document.createElement("div"); s.className = "slot"; s.id = "daagSlot" + i; s.innerHTML = `<span class="num">${formatBn(i + 1)}.</span> <span class="who">দাগের নিচে...</span>`;
    list.appendChild(s);
  });
  $("btnDaag").onclick = () => {
    sfxClick(); $("btnDaag").disabled = true;
    order.forEach((n, i) => setTimeout(() => {
      const el = $("daagSlot" + i);
      if (el) el.innerHTML = `<span class="num">${formatBn(i + 1)}.</span> <span class="who">${n} ✂</span>`;
      sfxClick();
      if (i === order.length - 1) $("btnDaagGo").classList.remove("hidden");
    }, 260 * (i + 1)));
  };
  $("btnDaagGo").onclick = () => { $("daag").classList.add("hidden"); startMatch(); };
}

function startMatch() {
  settings.venue = $("venueSelect").value;
  settings.totalBalls = +$("ballsSelect").value;
  settings.difficulty = $("diffSelect").value;
  settings.firstBallTrial = $("ruleTrial").checked;
  settings.sixOutRule = $("ruleSixOut").checked;
  settings.bn = $("ruleBn").checked;
  try { localStorage.setItem("pttc_settings", JSON.stringify(settings)); } catch {}
  venue = VENUES.find((v) => v.id === settings.venue) || VENUES[0];
  diff = DIFFICULTY[settings.difficulty] || DIFFICULTY.medium;
  buildVenue();
  const ballsPerOver = 6, overs = Math.max(1, Math.round(settings.totalBalls / 6));
  match = createMatch({ ballsPerOver, overs, firstBallTrial: settings.firstBallTrial, sixOutRule: settings.sixOutRule });
  deliverySeq = 0; recentDeliveryIds = [];
  $("hud").classList.remove("hidden");
  $("result").classList.add("hidden");
  applySideColors();
  resetPositions(); updateHUD();
  showBanner("খেলা শুরু! 🏏", 1500);
  showBanter("dot");
  setTimeout(() => { if (match.innings === 1) startBall(); }, 700);
  audio(); // unlock on gesture
}

function showResult() {
  $("result").classList.remove("hidden");
  $("hud").classList.add("hidden"); $("touchControls").classList.add("hidden"); $("deliveryPanel").classList.add("hidden");
  const p = settings.bn ? formatBn : (n) => String(n);
  let title;
  if (!match.winner) title = "ম্যাচ ড্র!";
  else if (match.winner === 1) title = "🏆 তুমি জিতেছো!";
  else title = "বট XI জিতলো";
  $("resultTitle").textContent = title;
  $("resultBody").innerHTML = `তুমি: <b>${p(match.score[0])}/${p(match.wickets[0])}</b><br>বট XI: <b>${p(match.score[1])}/${p(match.wickets[1])}</b><br><small>মাঠ: ${venue.nameBn} · বট: ${DIFFICULTY[settings.difficulty].labelBn}</small>`;
  const line = (h) => h.map((x) => (x.outcome && x.outcome !== "runs") ? "W" : String(x.runs)).join(" ");
  $("scorecard").innerHTML =
    `<b>ইনিংস ১ (তুমি ব্যাটিং):</b> ${line(match.history.filter((x) => x.innings === 1))}<br>` +
    `<b>ইনিংস ২ (বট ব্যাটিং):</b> ${line(match.history.filter((x) => x.innings === 2))}` +
    `<br><small>সেরা মুহূর্ত: ${match.history.filter((x) => x.runs === 6).length}টি ছক্কা · ${match.history.filter((x) => x.runs === 4).length}টি চার</small>`;
  try {
    const best = +localStorage.getItem("pttc_best") || 0;
    if (match.score[0] > best) localStorage.setItem("pttc_best", String(match.score[0]));
  } catch {}
  if (match.winner === 1) sfxCheer();
}

$("btnStart").onclick = () => { sfxClick(); showDaag(); };
$("btnAgain").onclick = () => { sfxClick(); $("result").classList.add("hidden"); $("menu").classList.remove("hidden"); resetPositions(); ballState = "idle"; };
$("btnGround").addEventListener("pointerdown", (e) => { e.preventDefault(); playerSwing("ground"); });
$("btnLoft").addEventListener("pointerdown", (e) => { e.preventDefault(); playerSwing("loft"); });
$("btnDefend").addEventListener("pointerdown", (e) => { e.preventDefault(); playerSwing("defend"); });
renderer.domElement.addEventListener("pointerdown", () => { if (match && match.innings === 1) playerSwing("ground"); });
$("btnBowl").onclick = () => { if (ballState !== "idle" && ballState !== "waiting") return; if (match.innings === 2) startBall(); };
$("btnLineL").onclick = () => { lineIdx = clamp(lineIdx - 1, -2, 2); sfxClick(); buildDeliveryButtons(); };
$("btnLineR").onclick = () => { lineIdx = clamp(lineIdx + 1, -2, 2); sfxClick(); buildDeliveryButtons(); };
$("btnCamera").onclick = cycleCamera;
$("btnPause").onclick = () => { paused = !paused; $("btnPause").textContent = paused ? "▶ চালু" : "⏸ বিরতি"; };
$("btnMute").onclick = () => { muted = !muted; $("btnMute").textContent = muted ? "🔇 শব্দ বন্ধ" : "🔊 শব্দ"; };

function cycleCamera() { camMode = (camMode + 1) % 3; sfxClick(); showBanter("dot"); }

addEventListener("keydown", (e) => {
  if (e.repeat) return;
  const k = e.key.toLowerCase();
  if (k === "a" || k === "arrowleft") setAim(aim - 1);
  else if (k === "d" || k === "arrowright") setAim(aim + 1);
  else if (k === "j") playerSwing("ground");
  else if (k === "k") playerSwing("loft");
  else if (k === "l") playerSwing("defend");
  else if (k === "v") cycleCamera();
  else if (k === " ") { e.preventDefault(); if (match && match.innings === 2 && (ballState === "idle" || ballState === "waiting")) startBall(); }
  else if (k >= "1" && k <= "8") { selectedIdx = +k - 1; selectedDelivery = DELIVERIES[selectedIdx]; buildDeliveryButtons(); sfxClick(); }
  else if (k === "enter" && !$("menu").classList.contains("hidden")) $("btnStart").click();
});

// autostart for screenshot/E2E
const qs = new URLSearchParams(location.search);
if (qs.has("autostart")) { setTimeout(() => { $("menu").classList.add("hidden"); startMatch(); }, 300); }

// ---------- Animation loop ----------
const camTargets = [
  { p: new THREE.Vector3(0, 7.5, 17), l: new THREE.Vector3(0, 0.8, 0) },
  { p: new THREE.Vector3(-13, 3.0, 0.5), l: new THREE.Vector3(7, 1.0, 0) },
  null, // follow ball
];
let firstFrame = true;

function animatePersonIdle(p, t, moving) {
  if (moving) swingLimbs(p, t, 11, 0.7);
  else idleLimbs(p, t);
}

function update(dt) {
  const t = gameTime;
  // idle animation
  animatePersonIdle(batter, t, false);
  animatePersonIdle(keeper, t, false);
  for (const f of fielders) animatePersonIdle(f, t + f.home.x, f.moving);
  // bat tap + swing
  if (batPivot) {
    if (swingAnimT >= 0) {
      swingAnimT += dt * 4;
      batPivot.rotation.z = swingAnimT < 1 ? -0.5 + swingAnimT * 2.2 : 0.5;
      batter.armR.rotation.x = swingAnimT < 1 ? -swingAnimT * 1.6 : -1.6;
      if (swingAnimT >= 1.4) { swingAnimT = -1; batPivot.rotation.z = 0.5; }
    } else {
      batPivot.rotation.z = 0.5 + Math.sin(t * 5) * 0.08;
    }
  }
  // stumps scatter physics
  if (scatterT >= 0) {
    scatterT += dt;
    for (const b of [...stumpsA, ...stumpsB]) {
      if (b.userData.vel.lengthSq() === 0) continue;
      b.userData.vel.y -= 9.81 * dt;
      b.position.addScaledVector(b.userData.vel, dt);
      if (b.position.y < 0.06) { b.position.y = 0.06; b.userData.vel.y *= -0.35; b.userData.vel.x *= 0.7; b.userData.vel.z *= 0.7; b.userData.spin *= 0.7; }
      b.rotation.x += (b.userData.spin || 0) * dt; b.rotation.z += (b.userData.spin || 0) * 0.7 * dt;
    }
    if (scatterT > 1.4) scatterT = -1;
  }
  // trees sway
  if (decor) decor.traverse((o) => { if (o.userData.tree) o.rotation.z = Math.sin(t * 0.7 + o.position.x) * 0.015; });
  if (rainPoints) {
    const pos = rainPoints.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) { let y = pos.getY(i) - dt * 16; if (y < 0) y = 22; pos.setY(i, y); }
    pos.needsUpdate = true;
  }

  if (paused || !match) { /* still render idle below */ }
  else if (ballState === "runup") {
    const u = clamp(1 - (phaseUntil - gameTime) / 0.95, 0, 1);
    bowler.group.position.x = lerp(-11.5, -7.4, u);
    swingLimbs(bowler, t * 1.4, 9, 0.8);
    bowler.armR.rotation.x = -u * Math.PI * 2;
    ballMesh.position.set(bowler.group.position.x + 0.4, 1.25 + Math.sin(t * 8) * 0.08, 0.25);
    if (gameTime >= phaseUntil) { bowler.armR.rotation.x = 0; releaseBall(); }
  } else if (ballState === "flight") {
    const el = (gameTime - flight.t0) / flight.dur;
    // timing ring: shrink as ball approaches ideal contact
    const remain = clamp(1 - el, 0, 1);
    const ring = $("timingRing");
    ring.style.transform = `scale(${0.35 + remain * 0.95})`;
    ring.classList.toggle("perfect", Math.abs(el - 1) < 0.045);
    ballFlightPos(clamp(el, 0, 1.15));
    pushTrail();
    if (match.innings === 2 && !botSwung && gameTime >= botSwingAt && el < 1.3) botSwing();
    if (el >= 1.28 && !swung && !botSwung) noSwingFinish();
    else if (el >= 1.05 && !swung && match.innings === 1 && gameTime > flight.ideal + 0.3) noSwingFinish();
  } else if (ballState === "hit") {
    hitPhysicsStep(dt);
    pushTrail();
  } else if (ballState === "dead") {
    idleLimbs(bowler, t);
    if (gameTime >= phaseUntil) {
      if (match.over) { /* result shown by finishBall timeout */ ballState = "idle"; }
      else if (match.innings === 2 && match.ballsBowled[1] < match.ballsPerOver * match.overs) {
        ballState = "waiting";
        $("deliveryPanel").classList.remove("hidden"); $("touchControls").classList.add("hidden");
      } else if (match.innings === 1) {
        startBall();
      } else {
        ballState = "waiting";
        $("deliveryPanel").classList.remove("hidden");
      }
      if (match.innings === 1 && !match.over) $("touchControls").classList.remove("hidden");
      if (match.innings === 2 && !match.over) $("deliveryPanel").classList.remove("hidden");
    }
  }

  // camera
  let targetPos, targetLook;
  if (camMode === 2) {
    targetPos = ballMesh.position.clone().add(new THREE.Vector3(1.5, 3.2, 8.5));
    targetLook = ballMesh.position.clone();
  } else {
    targetPos = camTargets[camMode].p; targetLook = camTargets[camMode].l;
  }
  camera.position.lerp(targetPos, camMode === 2 ? 0.08 : 0.12);
  const curLook = new THREE.Vector3();
  camera.getWorldDirection(curLook);
  camera.lookAt(targetLook);
}

function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(clock.getDelta(), 0.05);
  if (!paused) gameTime += dt;
  update(paused ? 0 : dt);
  renderer.render(scene, camera);
  if (firstFrame) { firstFrame = false; window.__gameReady = true; }
}
resetPositions();
loop();
