// Pure deterministic core — adapted from docs/opus-core-draft.js (Opus 5.6 draft),
// fixed by integrating agent: proper Bengali names, speeds in m/s (spec 16-28),
// signed timing, no-swing bowled, sixOut house rule, first-ball trial, idempotent scoring.

export const DELIVERIES = [
  { id: "fast",     nameBn: "সোজা ফাস্ট",   speedMin: 23, speedMax: 28, bounceFrac: 0.55, bounce: 0.55, swing: 0.1,  isYorker: false, isBouncer: false },
  { id: "inswing",  nameBn: "ইন-সুইং",      speedMin: 21, speedMax: 26, bounceFrac: 0.50, bounce: 0.55, swing: 0.9,  isYorker: false, isBouncer: false },
  { id: "outswing", nameBn: "আউট-সুইং",     speedMin: 21, speedMax: 26, bounceFrac: 0.50, bounce: 0.55, swing: -0.9, isYorker: false, isBouncer: false },
  { id: "offspin",  nameBn: "অফ স্পিন",     speedMin: 16, speedMax: 20, bounceFrac: 0.45, bounce: 0.45, swing: -0.5, isYorker: false, isBouncer: false },
  { id: "legspin",  nameBn: "লেগ স্পিন",    speedMin: 16, speedMax: 20, bounceFrac: 0.45, bounce: 0.50, swing: 0.6,  isYorker: false, isBouncer: false },
  { id: "yorker",   nameBn: "ইয়র্কার",      speedMin: 23, speedMax: 28, bounceFrac: 0.92, bounce: 0.25, swing: 0.3,  isYorker: true,  isBouncer: false },
  { id: "bouncer",  nameBn: "বাউন্সার",      speedMin: 22, speedMax: 27, bounceFrac: 0.30, bounce: 0.95, swing: 0.1,  isYorker: false, isBouncer: true },
  { id: "slower",   nameBn: "স্লোয়ার",      speedMin: 16, speedMax: 19, bounceFrac: 0.45, bounce: 0.65, swing: 0.0,  isYorker: false, isBouncer: false },
];

export const DIFFICULTY = {
  easy:   { labelBn: "সহজ",   reactionMs: 350, sigmaMs: 110, catchProb: 0.55, fieldSpeed: 5.5 },
  medium: { labelBn: "মাঝারি", reactionMs: 250, sigmaMs: 70,  catchProb: 0.75, fieldSpeed: 7.5 },
  hard:   { labelBn: "কঠিন",  reactionMs: 180, sigmaMs: 40,  catchProb: 0.90, fieldSpeed: 9.5 },
};

export const VENUES = [
  { id: "para",    nameBn: "পাড়ার মাঠ",    bounce: 0.55, boundX: 30, boundZ: 22, ground: 0x8fae5a, pitch: 0xcbb489, sky: 0xffe9c4, sun: 0xfff1d6, fog: 0xf5dfae },
  { id: "gully",   nameBn: "গলি",          bounce: 0.70, boundX: 24, boundZ: 7,  ground: 0x9aa0a3, pitch: 0xb0b6ba, sky: 0xd6ecff, sun: 0xffffff, fog: 0xdfe9ee },
  { id: "rooftop", nameBn: "ছাদ",          bounce: 0.70, boundX: 17, boundZ: 12, ground: 0xb5aea0, pitch: 0xcfc8ba, sky: 0xbfe3ff, sun: 0xffffff, fog: 0xd8ecf7 },
  { id: "paddy",   nameBn: "ধানক্ষেত",     bounce: 0.45, boundX: 26, boundZ: 19, ground: 0xc9a852, pitch: 0xa98a5a, sky: 0xffd9a0, sun: 0xffdfae, fog: 0xf7dfae },
  { id: "night",   nameBn: "রাতের গলি",    bounce: 0.65, boundX: 24, boundZ: 15, ground: 0x556052, pitch: 0x8b8f7d, sky: 0x0b1020, sun: 0xdfeaff, fog: 0x111a30 },
  { id: "rainy",   nameBn: "বর্ষার মাঠ",   bounce: 0.30, boundX: 27, boundZ: 20, ground: 0x5f7a44, pitch: 0x77664e, sky: 0x8fa3ad, sun: 0xdfe8ec, fog: 0xa7b8bf },
];

export const PLAYER_NAMES = ["রাকিব", "তানভীর", "সাকিব", "নাঈম", "আরিফ", "হৃদয়", "মেহেদী", "শান্ত"];
export const BANTER = {
  six: ["ছক্কা! পুরা পাড়া কাঁপলো!", "আকাশে উড়লো টেপ বল!", "এমন ছক্কা বছরে একবার!"],
  four: ["চার! মাটি কামড়ে বাউন্ডারি!", "দারুণ শট, কোনো সুযোগ নাই!", "গ্যালারি স্তব্ধ!"],
  wicket: ["বোল্ড! ইটের স্টাম্প উড়লো!", "ক্যাচ! হাতের মুঠোয় বল!", "আউট! পাড়া নীরব..."],
  dot: ["ডট বল, চাপ বাড়ছে।", "ভালো বল, ব্যাটসম্যান সতর্ক!", "মিস! বুক ধুকপুক করছে।"],
};

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(rng) {
  let u = 0, v = 0;
  while (!u) u = rng();
  while (!v) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function timingGrade(signedMs) {
  const ms = Math.abs(signedMs);
  if (ms <= 40) return "Perfect";
  if (ms <= 90) return "Good";
  if (ms <= 160) return signedMs < 0 ? "Early" : "Late";
  return "Miss";
}

export function pickDelivery(rng, recentIds = []) {
  const last3 = recentIds.slice(-3);
  let d, tries = 0;
  do { d = DELIVERIES[Math.floor(rng() * DELIVERIES.length)]; tries++; }
  while (tries < 12 && last3.length === 3 && last3.every((x) => x === d.id));
  return d;
}

/**
 * Resolve a swing.
 * opts: { timingMs (signed, - early + late), shot: 'ground'|'loft'|'defend',
 *         aim: -1|0|1 (off/straight/leg), delivery, rng,
 *         firstBallTrial: bool, sixOutRule: bool }
 * returns { grade, runs, outcome: 'runs'|'bowled'|'caught'|'sixout', dirAngleDeg, launchSpeed, elevationDeg, textBn }
 */
export function resolveShot({ timingMs, shot, aim = 0, delivery, rng = Math.random, firstBallTrial = false, sixOutRule = false }) {
  const grade = timingGrade(timingMs);
  const isPerfect = grade === "Perfect", isGood = grade === "Good", isMiss = grade === "Miss";
  const dirAngleDeg = aim * 40; // from straight-back direction, + = leg side (toward camera at start)
  let runs = 0, outcome = "runs";
  const swingEdge = Math.abs(delivery.swing) > 0.8;

  if (isMiss) {
    if (delivery.isYorker || (shot !== "defend" && rng() < 0.35)) outcome = "bowled";
    else if (shot === "loft") outcome = "caught";
  } else if (shot === "defend") {
    runs = isPerfect ? 1 : 0;
    if ((grade === "Early" || grade === "Late") && delivery.isYorker && rng() < 0.35) outcome = "bowled";
  } else if (shot === "ground") {
    if (isPerfect) runs = rng() < 0.45 ? 4 : 2;
    else if (isGood) runs = rng() < 0.65 ? 1 : 2;
    else runs = rng() < 0.45 ? 1 : 0;
    if (grade === "Late" && rng() < 0.10) outcome = "caught"; // edge held
    if (aim !== 0 && swingEdge && rng() < 0.12) runs = Math.min(runs + 1, 4);
  } else if (shot === "loft") {
    if (isPerfect) runs = rng() < 0.55 ? 6 : 4;
    else if (isGood) { if (rng() < 0.28) outcome = "caught"; else runs = rng() < 0.5 ? 4 : 2; }
    else { if (rng() < 0.5) outcome = "caught"; else runs = rng() < 0.5 ? 1 : 0; } // skier
  }

  if (outcome === "runs" && runs === 6 && sixOutRule) outcome = "sixout";
  let trialUsed = false;
  if (outcome !== "runs" && firstBallTrial) { outcome = "runs"; runs = 0; trialUsed = true; }
  if (outcome !== "runs") runs = 0;

  const textBn = trialUsed ? "প্রথম বল মাফ!" :
    outcome === "bowled" ? "বোল্ড! ইট উড়লো!" :
    outcome === "caught" ? "ক্যাচ আউট!" :
    outcome === "sixout" ? "ছক্কা মারলে আউট!" :
    runs === 6 ? "ছক্কা!" : runs === 4 ? "চার!" : runs === 0 ? "ডট বল" : `${runs} রান`;

  return {
    grade, runs, outcome, textBn, trialUsed,
    dirAngleDeg,
    launchSpeed: outcome !== "runs" ? 16 : runs >= 6 ? 27 : runs === 4 ? 23 : runs >= 2 ? 18 : runs === 1 ? 13 : 7,
    elevationDeg: shot === "loft" ? (runs >= 4 ? 30 : 22) : shot === "ground" ? 8 : 3,
  };
}

/** Ball passes bat with no swing. */
export function resolveNoSwing({ delivery, onStumps, rng = Math.random, firstBallTrial = false }) {
  let outcome = "runs", runs = 0;
  if (onStumps && (delivery.isYorker ? rng() < 0.85 : rng() < 0.5)) outcome = "bowled";
  let trialUsed = false;
  if (outcome === "bowled" && firstBallTrial) { outcome = "runs"; trialUsed = true; }
  return { grade: "Miss", runs, outcome, trialUsed, textBn: trialUsed ? "প্রথম বল মাফ!" : outcome === "bowled" ? "বোল্ড! কিছুই করতে পারল না!" : "ডট বল — ব্যাট ঘোরালোই না!" };
}

/** Bot batter signed timing error (ms). */
export function botTimingMs(rng, difficultyKey) {
  const d = DIFFICULTY[difficultyKey] || DIFFICULTY.medium;
  return gaussian(rng) * d.sigmaMs;
}

export function createMatch({ ballsPerOver = 6, overs = 1, firstBallTrial = true, sixOutRule = false, maxWickets = 10 } = {}) {
  return {
    ballsPerOver, overs, firstBallTrial, sixOutRule, maxWickets,
    innings: 1, score: [0, 0], wickets: [0, 0], ballsBowled: [0, 0],
    target: null, seen: {}, history: [], over: false, winner: null,
    firstBallDone: false, recentDeliveries: [],
  };
}

/** Idempotent: same deliveryId applies exactly once. outcomeObj from resolveShot/resolveNoSwing. */
export function applyBall(match, deliveryId, outcomeObj) {
  if (match.seen[deliveryId]) return { applied: false };
  match.seen[deliveryId] = true;
  const inn = match.innings - 1;
  const isWicket = outcomeObj.outcome && outcomeObj.outcome !== "runs";
  if (isWicket) match.wickets[inn]++; else match.score[inn] += outcomeObj.runs || 0;
  match.ballsBowled[inn]++;
  match.history.push({ deliveryId, innings: match.innings, ...outcomeObj });
  const ballsInInnings = match.ballsPerOver * match.overs;
  const chaseDone = match.innings === 2 && match.target !== null && match.score[1] >= match.target;
  const inningsDone = match.ballsBowled[inn] >= ballsInInnings || match.wickets[inn] >= match.maxWickets;
  if (chaseDone) { match.over = true; match.winner = 2; }
  else if (inningsDone) {
    if (match.innings === 1) {
      match.innings = 2; match.target = match.score[0] + 1;
      match.firstBallDone = false;
    } else {
      match.over = true;
      match.winner = match.score[0] === match.score[1] ? 0 : match.score[0] > match.score[1] ? 1 : 2;
    }
  }
  if (match.ballsBowled[0] + match.ballsBowled[1] === 1) match.firstBallDone = true;
  return { applied: true };
}

export function formatBn(n) {
  const digits = "০১২৩৪৫৬৭৮৯";
  return String(n).replace(/\d/g, (d) => digits[+d]);
}

export function oversText(match) {
  const inn = match.innings - 1;
  const b = match.ballsBowled[inn];
  return `${formatBn(Math.floor(b / match.ballsPerOver))}.${formatBn(b % match.ballsPerOver)}`;
}
