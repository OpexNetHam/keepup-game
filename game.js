// Keep-up: keep a ball in the air with your feet, tracked by the phone camera.
//
// World coordinates: 1 unit = the height of the camera image. y = 0 is the top,
// y = 1 the bottom, and x runs from 0 to the image's aspect ratio. Everything is
// shown mirrored when the front camera is used, so it feels like a mirror.

import { FilesetResolver, PoseLandmarker } from "./lib/vision_bundle.mjs";

const params = new URLSearchParams(location.search);
const MOUSE_MODE = params.has("mouse"); // desktop testing: the mouse pointer is a foot
const DEBUG = params.has("debug");      // draw the whole tracked body

// ---- Tuning ---------------------------------------------------------------
const T = {
  gravity: 1.3,          // units/s²; low so the ball floats, easier for slow tracking
  kickSpeed: 1.35,       // upward speed after a kick: peaks about 0.7 units above the foot
  kickBoostMax: 0.45,    // extra upward speed from a fast upward foot
  sideFromOffset: 3.5,   // sideways speed from hitting the ball off-centre
  sideMax: 0.55,
  ballR: 0.05,
  footR: 0.06,           // generous foot hitbox
  kickCooldown: 0.28,
  liftNeeded: 0.07,      // foot must be this far above the floor…
  upSpeedNeeded: 0.4,    // …or moving up at least this fast    // seconds before the same foot can kick again
  smoothing: 0.55,       // 0..1, share of the new landmark position kept each frame
  floorWindow: 1.5,      // seconds of foot positions used to find the floor
  readyTime: 0.8,        // feet in view this long before the countdown starts
  countdown: 3,
  overTime: 3,           // seconds the score stays up before the next round
};

// ---- DOM ------------------------------------------------------------------
const video = document.getElementById("video");
const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");
const startEl = document.getElementById("start");
const goBtn = document.getElementById("go");
const errEl = document.getElementById("err");
const controls = document.getElementById("controls");

// ---- Landmarks --------------------------------------------------------------
const LM = { lHip: 23, rHip: 24, lAnkle: 27, rAnkle: 28, lHeel: 29, rHeel: 30, lToe: 31, rToe: 32 };
const FOOT_POINTS = [LM.lAnkle, LM.rAnkle, LM.lHeel, LM.rHeel, LM.lToe, LM.rToe];

// ---- State ----------------------------------------------------------------
let landmarker = null;
let delegateUsed = "";
let facing = "user";
let stream = null;
let wakeLock = null;
let lastVideoTime = -1;

const view = { x: 0, y: 0, w: 1, h: 1, aspect: 16 / 9 }; // where the camera image sits on screen

const feet = [makeFoot("left"), makeFoot("right")];
function makeFoot(name) {
  return { name, seen: false, x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, t: 0, lastKick: -9 };
}
let bodyX = null;           // centre between the hips, where the ball is dropped
let feetVisible = false;
let floorSamples = [];      // [time, y]
let floorY = 0.96;
let pose = null;            // smoothed landmarks in world coordinates (for drawing)

const ball = { x: 0, y: 0, vx: 0, vy: 0, spin: 0 };
const game = {
  state: "ready",           // ready → countdown → play → over → ready …
  t: 0,                     // seconds in the current state
  score: 0,
  best: Number(localStorage.getItem("keepup.best") || 0),
  readyFor: 0,
  effects: [],              // kick bursts
};
window.__game = { game, ball, feet, T, get floorY() { return floorY; }, view }; // for testing

const now = () => performance.now() / 1000;

// ---- Camera and tracker ------------------------------------------------------
async function createLandmarker() {
  const fileset = await FilesetResolver.forVisionTasks(new URL("./lib/wasm", location.href).href);
  for (const delegate of ["GPU", "CPU"]) {
    try {
      landmarker = await PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: "./models/pose_landmarker_lite.task", delegate },
        runningMode: "VIDEO",
        numPoses: 1,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      delegateUsed = delegate;
      return;
    } catch (e) {
      console.warn(`Pose tracker failed with ${delegate}`, e);
    }
  }
  throw new Error("Could not start the pose tracker on this device.");
}

async function startCamera() {
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  video.srcObject = stream;
  await video.play();
}

async function keepAwake() {
  try { if ("wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen"); }
  catch (e) { console.warn("Wake lock unavailable", e); }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && (stream || MOUSE_MODE)) keepAwake();
});

// ---- Layout -----------------------------------------------------------------
function layout() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(innerWidth * dpr);
  canvas.height = Math.round(innerHeight * dpr);
  const vw = video.videoWidth || 1280, vh = video.videoHeight || 720;
  view.aspect = vw / vh;
  const s = Math.min(canvas.width / vw, canvas.height / vh);
  view.w = vw * s; view.h = vh * s;
  view.x = (canvas.width - view.w) / 2; view.y = (canvas.height - view.h) / 2;
}
addEventListener("resize", layout);
video.addEventListener("loadedmetadata", layout);
layout();

const sx = x => view.x + x * view.h; // world → screen
const sy = y => view.y + y * view.h;

// ---- Tracking → feet ---------------------------------------------------------
function toWorld(p) {
  const x = facing === "user" && !MOUSE_MODE ? 1 - p.x : p.x;
  return { x: x * view.aspect, y: p.y, v: p.visibility ?? 1 };
}

function updateFoot(foot, pts, t) {
  const seen = pts.filter(p => p.v > 0.5);
  if (seen.length < 2) { foot.seen = false; return; }
  // Foot centre: average of the visible ankle/heel/toe points, nudged toward the toe.
  let x = 0, y = 0, w = 0;
  seen.forEach((p, i) => { const k = i === seen.length - 1 ? 1.5 : 1; x += p.x * k; y += p.y * k; w += k; });
  x /= w; y /= w;
  if (!foot.seen) { foot.x = x; foot.y = y; foot.vx = foot.vy = 0; foot.t = t; }
  const a = T.smoothing;
  const nx = foot.x + (x - foot.x) * a, ny = foot.y + (y - foot.y) * a;
  const dt = Math.max(t - foot.t, 1 / 120);
  foot.vx = (nx - foot.x) / dt; foot.vy = (ny - foot.y) / dt;
  foot.px = foot.x; foot.py = foot.y;
  foot.x = nx; foot.y = ny; foot.t = t; foot.seen = true;
  // Check the path the foot swept since the last frame, so fast kicks aren't missed.
  tryKick(foot, t, true);
}

function onPose(landmarks, t) {
  if (!landmarks) {
    feet.forEach(f => (f.seen = false));
    feetVisible = false; pose = null;
    return;
  }
  pose = landmarks.map(toWorld);
  // With the front camera mirrored, the person's left foot shows on the right; that's fine.
  updateFoot(feet[0], [LM.lAnkle, LM.lHeel, LM.lToe].map(i => pose[i]), t);
  updateFoot(feet[1], [LM.rAnkle, LM.rHeel, LM.rToe].map(i => pose[i]), t);
  feetVisible = FOOT_POINTS.filter(i => pose[i].v > 0.5).length >= 4;
  const lh = pose[LM.lHip], rh = pose[LM.rHip];
  if (lh.v > 0.5 && rh.v > 0.5) bodyX = (lh.x + rh.x) / 2;
  else if (feetVisible) bodyX = (feet[0].x + feet[1].x) / 2;

  // The floor is the lowest point either foot reached recently (the standing foot).
  const lowest = Math.max(...FOOT_POINTS.filter(i => pose[i].v > 0.5).map(i => pose[i].y), 0);
  if (lowest > 0) floorSamples.push([t, lowest]);
  floorSamples = floorSamples.filter(([st]) => t - st < T.floorWindow);
  if (floorSamples.length) floorY = Math.min(0.99, Math.max(...floorSamples.map(s => s[1])) + 0.01);
}

// Distance from point (px,py) to the segment (ax,ay)-(bx,by).
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const k = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  const cx = ax + dx * k, cy = ay + dy * k;
  return { d: Math.hypot(px - cx, py - cy), cx, cy };
}

function tryKick(foot, t, swept) {
  if (game.state !== "play" || !foot.seen) return;
  if (t - foot.lastKick < T.kickCooldown) return;
  if (ball.vy < -0.4) return; // ball is already flying up fast
  // A foot just standing on the floor doesn't count: it has to be lifted or moving up.
  if (floorY - foot.y < T.liftNeeded && foot.vy > -T.upSpeedNeeded) return;
  const hit = swept
    ? segDist(ball.x, ball.y, foot.px, foot.py, foot.x, foot.y)
    : { d: Math.hypot(ball.x - foot.x, ball.y - foot.y), cx: foot.x, cy: foot.y };
  if (hit.d > T.ballR + T.footR) return;
  // Only count touches from below or the side, not the ball resting on top of a raised foot from above.
  if (ball.y > hit.cy + T.footR * 0.6) return;

  foot.lastKick = t;
  const boost = Math.min(Math.max(-foot.vy * 0.25, 0), T.kickBoostMax);
  ball.vy = -(T.kickSpeed + boost);
  const side = (ball.x - hit.cx) * T.sideFromOffset + foot.vx * 0.2;
  ball.vx = Math.max(-T.sideMax, Math.min(T.sideMax, side));
  ball.spin = ball.vx * 8;
  ball.y = Math.min(ball.y, hit.cy - (T.ballR + T.footR) * 0.9);
  game.score++;
  game.effects.push({ x: ball.x, y: ball.y + T.ballR, t });
}

// ---- Game flow -------------------------------------------------------------
function setState(s) { game.state = s; game.t = 0; }

function placeBallAboveBody() {
  ball.x = Math.max(T.ballR, Math.min(view.aspect - T.ballR, bodyX ?? view.aspect / 2));
  ball.y = Math.max(0.12, floorY - 0.75);
  ball.vx = 0; ball.vy = 0; ball.spin = 0;
}

function step(dt, t) {
  game.t += dt;
  switch (game.state) {
    case "ready":
      game.readyFor = feetVisible ? game.readyFor + dt : 0;
      if (game.readyFor >= T.readyTime) { game.score = 0; setState("countdown"); }
      break;
    case "countdown":
      placeBallAboveBody();
      if (game.t >= T.countdown) setState("play");
      break;
    case "play": {
      ball.vy += T.gravity * dt;
      ball.x += ball.vx * dt; ball.y += ball.vy * dt;
      ball.spin *= Math.pow(0.6, dt);
      if (ball.x < T.ballR) { ball.x = T.ballR; ball.vx = Math.abs(ball.vx) * 0.8; }
      if (ball.x > view.aspect - T.ballR) { ball.x = view.aspect - T.ballR; ball.vx = -Math.abs(ball.vx) * 0.8; }
      for (const f of feet) tryKick(f, t, false);
      if (ball.vy > 0 && ball.y + T.ballR >= floorY) {
        ball.y = floorY - T.ballR;
        if (game.score > game.best) { game.best = game.score; localStorage.setItem("keepup.best", String(game.best)); }
        setState("over");
      }
      break;
    }
    case "over":
      if (game.t >= T.overTime) { game.readyFor = 0; setState("ready"); }
      break;
  }
  game.effects = game.effects.filter(e => t - e.t < 0.5);
}

// ---- Drawing ---------------------------------------------------------------
function draw(t) {
  const W = canvas.width, H = canvas.height, u = view.h;
  ctx.fillStyle = "#06140b";
  ctx.fillRect(0, 0, W, H);

  // Camera picture, dimmed, so you can see yourself.
  if (!MOUSE_MODE && video.readyState >= 2) {
    ctx.save();
    if (facing === "user") { ctx.translate(W, 0); ctx.scale(-1, 1); }
    ctx.globalAlpha = 0.45;
    ctx.drawImage(video, view.x, view.y, view.w, view.h);
    ctx.restore();
  }

  // Floor.
  const fy = sy(floorY);
  const grad = ctx.createLinearGradient(0, fy, 0, view.y + view.h);
  grad.addColorStop(0, "rgba(60,200,110,.35)"); grad.addColorStop(1, "rgba(60,200,110,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(view.x, fy, view.w, view.y + view.h - fy);
  ctx.strokeStyle = "rgba(120,255,160,.7)"; ctx.lineWidth = u * 0.004;
  ctx.beginPath(); ctx.moveTo(view.x, fy); ctx.lineTo(view.x + view.w, fy); ctx.stroke();

  if (DEBUG && pose) {
    ctx.strokeStyle = "rgba(255,255,255,.4)"; ctx.lineWidth = u * 0.004;
    for (const { start, end } of PoseLandmarker.POSE_CONNECTIONS) {
      ctx.beginPath(); ctx.moveTo(sx(pose[start].x), sy(pose[start].y));
      ctx.lineTo(sx(pose[end].x), sy(pose[end].y)); ctx.stroke();
    }
  }

  // Feet.
  for (const f of feet) {
    if (!f.seen) continue;
    const hot = t - f.lastKick < 0.2;
    ctx.fillStyle = hot ? "rgba(255,220,80,.9)" : "rgba(80,255,140,.55)";
    ctx.beginPath(); ctx.arc(sx(f.x), sy(f.y), T.footR * u, 0, Math.PI * 2); ctx.fill();
  }

  // Kick bursts.
  for (const e of game.effects) {
    const k = (t - e.t) / 0.5;
    ctx.strokeStyle = `rgba(255,230,120,${1 - k})`; ctx.lineWidth = u * 0.008;
    ctx.beginPath(); ctx.arc(sx(e.x), sy(e.y), u * (0.03 + k * 0.1), 0, Math.PI * 2); ctx.stroke();
  }

  // Ball and its shadow.
  if (game.state !== "ready") {
    const h = Math.max(0, floorY - ball.y);
    const shadow = Math.max(0.25, 1 - h * 1.2);
    ctx.fillStyle = `rgba(0,0,0,${0.45 * shadow})`;
    ctx.beginPath(); ctx.ellipse(sx(ball.x), fy, T.ballR * u * shadow * 1.2, T.ballR * u * 0.3 * shadow, 0, 0, Math.PI * 2); ctx.fill();
    drawBall(sx(ball.x), sy(ball.y), T.ballR * u, t * ball.spin);
  }

  // Text.
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillStyle = "#fff";
  ctx.shadowColor = "rgba(0,0,0,.6)"; ctx.shadowBlur = u * 0.01;
  ctx.font = `800 ${u * 0.12}px -apple-system, system-ui, sans-serif`;
  if (game.state === "play" || game.state === "over") ctx.fillText(String(game.score), W / 2, view.y + u * 0.1);
  ctx.font = `600 ${u * 0.035}px -apple-system, system-ui, sans-serif`;
  ctx.textAlign = "right";
  ctx.fillText(`Best ${game.best}`, view.x + view.w - u * 0.03, view.y + u * 0.05);
  ctx.textAlign = "center";

  if (game.state === "ready") {
    big(feetVisible ? "Hold still…" : "Step back so your feet are in view", 0.075);
  } else if (game.state === "countdown") {
    big(String(Math.ceil(T.countdown - game.t)), 0.22);
  } else if (game.state === "over") {
    big("Ball dropped!", 0.09, -0.06);
    small(game.score >= game.best && game.score > 0 ? "New best!" : `Best ${game.best}`, 0.05);
  }
  ctx.shadowBlur = 0;

  if (DEBUG) {
    ctx.textAlign = "left"; ctx.font = `${u * 0.025}px monospace`;
    ctx.fillText(`${fps} fps · ${delegateUsed} · floor ${floorY.toFixed(2)}`, view.x + u * 0.02, view.y + view.h - u * 0.03);
  }
}

function big(text, size, dy = 0) {
  ctx.font = `800 ${view.h * size}px -apple-system, system-ui, sans-serif`;
  ctx.fillText(text, canvas.width / 2, view.y + view.h * (0.45 + dy));
}
function small(text, dy) {
  ctx.font = `600 ${view.h * 0.05}px -apple-system, system-ui, sans-serif`;
  ctx.fillText(text, canvas.width / 2, view.y + view.h * (0.45 + dy));
}

function drawBall(x, y, r, angle) {
  ctx.save();
  ctx.translate(x, y); ctx.rotate(angle);
  const g = ctx.createRadialGradient(-r * 0.35, -r * 0.35, r * 0.1, 0, 0, r);
  g.addColorStop(0, "#ffffff"); g.addColorStop(1, "#cfd6dc");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#1b1f24";
  const patch = (px, py, pr) => {
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + i * (Math.PI * 2 / 5);
      ctx.lineTo(px + Math.cos(a) * pr, py + Math.sin(a) * pr);
    }
    ctx.closePath(); ctx.fill();
  };
  ctx.save(); ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.clip();
  patch(0, 0, r * 0.33);
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + i * (Math.PI * 2 / 5);
    patch(Math.cos(a) * r * 0.9, Math.sin(a) * r * 0.9, r * 0.28);
  }
  ctx.restore();
  ctx.restore();
}

// ---- Main loop ---------------------------------------------------------------
let fps = 0, fpsFrames = 0, fpsT0 = now();
let lastT = now();

function frame() {
  requestAnimationFrame(frame);
  const t = now();

  if (!MOUSE_MODE && landmarker && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    const result = landmarker.detectForVideo(video, performance.now());
    onPose(result.landmarks?.[0], now());
    fpsFrames++;
  }
  if (t - fpsT0 >= 1) { fps = Math.round(fpsFrames / (t - fpsT0)); fpsFrames = 0; fpsT0 = t; }

  let dt = Math.min(t - lastT, 0.05);
  lastT = t;
  const sub = Math.max(1, Math.ceil(dt / (1 / 120)));
  for (let i = 0; i < sub; i++) step(dt / sub, t);
  draw(t);
}

// ---- Desktop test mode: the mouse is one foot, the other stands on the floor ----
if (MOUSE_MODE) {
  const fake = (x, y) => {
    const pts = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0 }));
    const set = (i, px, py) => (pts[i] = { x: px, y: py, visibility: 1 });
    const a = view.aspect;
    set(LM.lHip, 0.47, 0.55); set(LM.rHip, 0.53, 0.55);
    set(LM.lAnkle, 0.45, 0.9); set(LM.lHeel, 0.445, 0.93); set(LM.lToe, 0.455, 0.94);
    set(LM.rAnkle, x / a, y - 0.03); set(LM.rHeel, x / a - 0.005, y); set(LM.rToe, x / a + 0.01, y + 0.005);
    return pts;
  };
  let mx = 0.55 * view.aspect, my = 0.9;
  const feed = () => { onPose(fake(mx, my), now()); fpsFrames++; };
  addEventListener("pointermove", e => {
    const dpr = canvas.width / innerWidth;
    mx = (e.clientX * dpr - view.x) / view.h; my = (e.clientY * dpr - view.y) / view.h;
  });
  setInterval(feed, 1000 / 30); // like a 30 fps tracker
  window.__game.setFoot = (x, y) => { mx = x; my = y; };
}

// ---- Start -----------------------------------------------------------------
goBtn.addEventListener("click", async () => {
  errEl.textContent = "";
  try {
    if (!MOUSE_MODE) {
      if (!window.isSecureContext) throw new Error("The camera only works over a secure (https) link.");
      await startCamera();
      layout();
    }
    await keepAwake();
    startEl.hidden = true;
    if (!MOUSE_MODE) controls.hidden = false;
    lastT = now();
    requestAnimationFrame(frame);
  } catch (e) {
    errEl.textContent = `Could not start the camera: ${e.message || e}`;
  }
});

document.getElementById("flip").addEventListener("click", async () => {
  facing = facing === "user" ? "environment" : "user";
  try { await startCamera(); layout(); } catch (e) { console.warn(e); }
});

if (MOUSE_MODE) {
  goBtn.disabled = false; goBtn.textContent = "Start (mouse test)";
} else {
  try {
    await createLandmarker();
    goBtn.disabled = false; goBtn.textContent = "Start";
  } catch (e) {
    errEl.textContent = e.message || String(e);
    goBtn.textContent = "Tracker failed to load";
  }
}
