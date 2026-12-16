// Retro PS2-style look prototype: a low-poly footballer doing keep-ups in a small stadium.
// The animation is automatic here; in the real game the avatar's legs will follow your tracked feet.

import * as THREE from "./lib/three/three.module.js";

const canvas = document.getElementById("view");
const scoreEl = document.getElementById("score");

const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
renderer.setPixelRatio(1);

const SKY = 0x8fb8e8;
const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY);
scene.fog = new THREE.Fog(SKY, 18, 55);

const camera = new THREE.PerspectiveCamera(58, 16 / 9, 0.1, 120);

// ---- Retro settings ----------------------------------------------------------
let renderHeight = 360;            // 0 = full resolution
const snap = { value: 0 };         // PS1 vertex wobble grid; 0 = off

// Every material gets the optional PS1 vertex snapping.
function retro(material) {
  material.onBeforeCompile = shader => {
    shader.uniforms.uSnap = snap;
    shader.vertexShader = "uniform float uSnap;\n" + shader.vertexShader.replace(
      "#include <project_vertex>",
      `#include <project_vertex>
      if (uSnap > 0.0) {
        vec4 p = gl_Position;
        p.xyz /= p.w;
        p.xy = floor(p.xy * uSnap + 0.5) / uSnap;
        p.xyz *= p.w;
        gl_Position = p;
      }`);
  };
  return material;
}
const lambert = (color, extra = {}) => retro(new THREE.MeshLambertMaterial({ color, flatShading: true, ...extra }));

// Small canvas textures with hard pixels.
function pixelTexture(w, h, paint, repeatX = 1, repeatY = 1) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  paint(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeatX, repeatY);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

// ---- Lights ------------------------------------------------------------------
scene.add(new THREE.HemisphereLight(0xdfefff, 0x3a5a2a, 1.6));
const sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
sun.position.set(6, 12, 8);
scene.add(sun);

// ---- Pitch -------------------------------------------------------------------
const grass = pixelTexture(32, 32, (g, w, h) => {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const stripe = y < h / 2;
    const n = rand() * 14 - 7;
    const base = stripe ? [70, 140, 55] : [82, 156, 64];
    g.fillStyle = `rgb(${base[0] + n},${base[1] + n},${base[2] + n})`;
    g.fillRect(x, y, 1, 1);
  }
}, 20, 14);
const pitch = new THREE.Mesh(new THREE.PlaneGeometry(70, 50), lambert(0xffffff, { map: grass }));
pitch.rotation.x = -Math.PI / 2;
scene.add(pitch);

// Pitch markings: thin white strips.
const lineMat = lambert(0xf4f4f4);
function line(x, z, w, d) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.01, d), lineMat);
  m.position.set(x, 0.006, z);
  scene.add(m);
}
const GOAL_Z = -11;
line(0, GOAL_Z, 40, 0.15);                 // goal line
line(-8.06 - 0.05, GOAL_Z + 8.25, 0.15, 16.5); line(8.06 + 0.05, GOAL_Z + 8.25, 0.15, 16.5);
line(0, GOAL_Z + 16.5, 16.32, 0.15);       // penalty box
line(-2.75 - 3, GOAL_Z + 2.75, 0.15, 5.5); line(2.75 + 3, GOAL_Z + 2.75, 0.15, 5.5);
line(0, GOAL_Z + 5.5, 11.6, 0.15);         // six-yard box
const spot = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.01, 6), lineMat);
spot.position.set(0, 0.007, GOAL_Z + 11); scene.add(spot);

// Goal with a pixel net.
const postMat = lambert(0xffffff);
const post = (w, h, d, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), postMat); m.position.set(x, y, z); scene.add(m); };
post(0.12, 2.44, 0.12, -3.66, 1.22, GOAL_Z); post(0.12, 2.44, 0.12, 3.66, 1.22, GOAL_Z);
post(7.44, 0.12, 0.12, 0, 2.44, GOAL_Z);
const netTex = pixelTexture(8, 8, (g, w, h) => {
  g.clearRect(0, 0, w, h); g.fillStyle = "#fff";
  g.fillRect(0, 0, w, 1); g.fillRect(0, 0, 1, h);
}, 30, 10);
const netMat = lambert(0xffffff, { map: netTex, transparent: true, alphaTest: 0.5, side: THREE.DoubleSide });
const back = new THREE.Mesh(new THREE.PlaneGeometry(7.32, 2.44), netMat);
back.position.set(0, 1.22, GOAL_Z - 1.8); scene.add(back);
for (const s of [-1, 1]) {
  const side = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 2.44), netMat);
  side.rotation.y = Math.PI / 2; side.position.set(s * 3.66, 1.22, GOAL_Z - 0.9); scene.add(side);
}
const roof = new THREE.Mesh(new THREE.PlaneGeometry(7.32, 1.8), netMat);
roof.rotation.x = Math.PI / 2; roof.position.set(0, 2.44, GOAL_Z - 0.9); scene.add(roof);

// Stands full of pixel crowd.
const crowd = pixelTexture(64, 16, (g, w, h) => {
  const shirts = ["#d33", "#fff", "#24d", "#fd3", "#222", "#e83", "#3a3"];
  g.fillStyle = "#3b3f4a"; g.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x++) {
    if (rand() < 0.82) {
      g.fillStyle = shirts[Math.floor(rand() * shirts.length)]; g.fillRect(x, y + 1, 1, 1);
      g.fillStyle = rand() < 0.5 ? "#e9c29b" : "#8d5a3b"; g.fillRect(x, y, 1, 1);
    }
  }
}, 6, 1);
const standMat = lambert(0xffffff, { map: crowd });
const concrete = lambert(0x9a9da6);
function stand(x, z, width, rotY) {
  const g = new THREE.Group();
  for (let i = 0; i < 5; i++) {
    const step = new THREE.Mesh(new THREE.BoxGeometry(width, 1.2, 1.6), [concrete, concrete, concrete, concrete, standMat, concrete]);
    step.position.set(0, 0.6 + i * 1.1, -i * 1.6);
    g.add(step);
  }
  const roofM = new THREE.Mesh(new THREE.BoxGeometry(width, 0.3, 9), lambert(0x5d6a7c));
  roofM.position.set(0, 7.6, -3.5); g.add(roofM);
  g.position.set(x, 0, z); g.rotation.y = rotY;
  scene.add(g);
}
stand(0, GOAL_Z - 7, 44, 0);
stand(-22, 0, 40, Math.PI / 2);
stand(22, 0, 40, -Math.PI / 2);

// Floodlights.
for (const [x, z] of [[-20, -18], [20, -18], [-20, 18], [20, 18]]) {
  const pole = new THREE.Mesh(new THREE.BoxGeometry(0.5, 16, 0.5), concrete);
  pole.position.set(x, 8, z); scene.add(pole);
  const lamp = new THREE.Mesh(new THREE.BoxGeometry(3, 1.6, 0.4), lambert(0xffffff, { emissive: 0xfff6c0 }));
  lamp.position.set(x, 16.5, z); lamp.lookAt(0, 0, 0); scene.add(lamp);
}

// ---- Ball: a low-poly icosphere with football-style dark patches ----------------
const BALL_R = 0.11;
const ballGeo = new THREE.IcosahedronGeometry(BALL_R, 2); // 180 faces, non-indexed
{
  const pos = ballGeo.attributes.position;
  const ico = new THREE.IcosahedronGeometry(1, 0).attributes.position; // the 12 patch centres
  const centres = [];
  for (let i = 0; i < ico.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(ico, i).normalize();
    if (!centres.some(c => c.distanceTo(v) < 1e-3)) centres.push(v);
  }
  const colors = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); c.fromBufferAttribute(pos, i + 2);
    const centroid = a.add(b).add(c).normalize();
    const dark = centres.some(p => p.dot(centroid) > 0.95);
    const col = dark ? [0.08, 0.08, 0.1] : [0.95, 0.95, 0.95];
    for (let k = 0; k < 3; k++) colors.push(...col);
  }
  ballGeo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
}
const ball = new THREE.Mesh(ballGeo, lambert(0xffffff, { vertexColors: true }));
scene.add(ball);
const ballShadow = new THREE.Mesh(new THREE.CircleGeometry(BALL_R * 1.1, 8),
  retro(new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35 })));
ballShadow.rotation.x = -Math.PI / 2;
scene.add(ballShadow);

// ---- Blocky footballer -----------------------------------------------------------
const kit = { shirt: 0xd8242c, shorts: 0xf5f5f5, socks: 0xd8242c, boots: 0x161616, skin: 0xe2b48c, hair: 0x2b1b12 };
const box = (w, h, d, color, x = 0, y = 0, z = 0) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), lambert(color));
  m.position.set(x, y, z);
  return m;
};
const player = new THREE.Group();
const hips = new THREE.Group(); hips.position.y = 0.95; player.add(hips);
hips.add(box(0.34, 0.18, 0.2, kit.shorts, 0, 0.02, 0));
const torso = new THREE.Group(); hips.add(torso);
torso.add(box(0.4, 0.52, 0.22, kit.shirt, 0, 0.36, 0));
torso.add(box(0.12, 0.06, 0.05, 0xffffff, 0, 0.5, 0.115));               // collar
const numberTex = pixelTexture(8, 8, (g) => {
  g.fillStyle = "#d8242c"; g.fillRect(0, 0, 8, 8); g.fillStyle = "#fff";
  [[2,1],[3,1],[4,1],[5,1],[5,2],[4,3],[3,4],[3,5],[3,6]].forEach(([x, y]) => g.fillRect(x, y, 1, 1)); // a "7"
});
const back7 = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.2), lambert(0xffffff, { map: numberTex }));
back7.position.set(0, 0.38, -0.112); back7.rotation.y = Math.PI; torso.add(back7);
const head = new THREE.Group(); head.position.y = 0.68; torso.add(head);
head.add(box(0.08, 0.06, 0.08, kit.skin, 0, -0.03, 0));                   // neck
head.add(box(0.2, 0.22, 0.2, kit.skin, 0, 0.1, 0));
head.add(box(0.22, 0.07, 0.22, kit.hair, 0, 0.23, -0.005));
head.add(box(0.03, 0.03, 0.01, 0x111111, -0.05, 0.12, 0.101));            // eyes
head.add(box(0.03, 0.03, 0.01, 0x111111, 0.05, 0.12, 0.101));

const arms = [];
for (const s of [-1, 1]) {
  const shoulder = new THREE.Group(); shoulder.position.set(s * 0.25, 0.56, 0); torso.add(shoulder);
  shoulder.add(box(0.11, 0.26, 0.12, kit.shirt, 0, -0.12, 0));
  const elbow = new THREE.Group(); elbow.position.y = -0.26; shoulder.add(elbow);
  elbow.add(box(0.09, 0.24, 0.1, kit.skin, 0, -0.12, 0));
  arms.push({ shoulder, elbow, s });
}

const legs = [];
for (const s of [-1, 1]) {
  const hip = new THREE.Group(); hip.position.set(s * 0.1, -0.02, 0); hips.add(hip);
  hip.add(box(0.15, 0.45, 0.17, kit.shorts, 0, -0.17, 0));
  const knee = new THREE.Group(); knee.position.y = -0.45; hip.add(knee);
  knee.add(box(0.12, 0.12, 0.13, kit.skin, 0, -0.04, 0));
  knee.add(box(0.13, 0.32, 0.14, kit.socks, 0, -0.25, 0));
  const ankle = new THREE.Group(); ankle.position.y = -0.43; knee.add(ankle);
  const boot = box(0.13, 0.08, 0.27, kit.boots, 0, -0.02, 0.05);
  ankle.add(boot);
  legs.push({ hip, knee, ankle, boot, s });
}
scene.add(player);

function poseLeg(leg, lift, t) {
  // lift 0 = standing, 1 = foot raised in front for a touch.
  const idle = Math.sin(t * 3 + leg.s) * 0.03;
  leg.hip.rotation.x = -1.0 * lift + idle;
  leg.knee.rotation.x = 1.25 * lift + 0.08;
  leg.ankle.rotation.x = -0.35 * lift;
  leg.hip.rotation.z = leg.s * 0.04;
}

// Where the top of the boot is at full lift: that's where the ball is touched.
function contactPoint(i) {
  poseLeg(legs[i], 1, 0); poseLeg(legs[1 - i], 0, 0);
  player.updateMatrixWorld(true);
  const p = new THREE.Vector3(0, 0.04 + BALL_R, 0.06);
  return legs[i].boot.localToWorld(p);
}
const contacts = [contactPoint(0), contactPoint(1)];

// ---- Animation: automatic keep-ups ---------------------------------------------
const PERIOD = 1.05;   // seconds between touches
const APEX = 1.05;     // how high the ball goes above the foot
const smooth = (a, b, x) => { const k = Math.min(Math.max((x - a) / (b - a), 0), 1); return k * k * (3 - 2 * k); };
let score = 0, lastTouch = -1;
const order = [1, 0, 1, 1, 0, 0, 1, 0];   // which foot touches next; a little irregular

function animate(t) {
  const n = Math.floor(t / PERIOD), s = t / PERIOD - n;
  const from = order[n % order.length], to = order[(n + 1) % order.length];
  if (n !== lastTouch) { lastTouch = n; score++; scoreEl.textContent = score; }

  // Legs: the foot that just touched comes down, the next one rises to meet the ball.
  for (let i = 0; i < 2; i++) {
    let lift = 0;
    if (i === to) lift = Math.max(lift, smooth(0.62, 1, s));
    if (i === from) lift = Math.max(lift, 1 - smooth(0, 0.32, s));
    poseLeg(legs[i], lift, t);
  }
  // Upper body balances.
  const lean = (from === 0 ? -1 : 1) * (1 - s) + (to === 0 ? -1 : 1) * s;
  hips.position.y = 0.95 - 0.03 * Math.sin(s * Math.PI);
  hips.rotation.z = lean * 0.05;
  torso.rotation.x = 0.12;
  for (const a of arms) {
    a.shoulder.rotation.z = a.s * (0.45 + 0.15 * Math.sin(t * 4 + a.s));
    a.shoulder.rotation.x = -0.2;
    a.elbow.rotation.x = -0.5;
  }

  // Ball flies from one contact point to the next on a parabola.
  const A = contacts[from], B = contacts[to];
  ball.position.set(
    THREE.MathUtils.lerp(A.x, B.x, s),
    THREE.MathUtils.lerp(A.y, B.y, s) + APEX * 4 * s * (1 - s),
    THREE.MathUtils.lerp(A.z, B.z, s));
  ball.rotation.x = t * 5; ball.rotation.z = t * 1.3;
  head.rotation.x = -0.25 * (ball.position.y - 0.8);
  ballShadow.position.set(ball.position.x, 0.008, ball.position.z);
  ballShadow.scale.setScalar(Math.max(0.4, 1 - ball.position.y * 0.35));
}

// ---- Camera -----------------------------------------------------------------------
let cameraMode = "tv";
function placeCamera(t) {
  if (cameraMode === "tv") {
    // Roughly where the phone stands: in front of the player at knee-to-hip height.
    camera.position.set(0, 1.0, 3.6);
    camera.lookAt(0, 0.95, 0);
  } else {
    const a = t * 0.25;
    camera.position.set(Math.sin(a) * 5.5, 2.2 + Math.sin(t * 0.4) * 0.4, Math.cos(a) * 5.5);
    camera.lookAt(0, 0.9, 0);
  }
}

// ---- Sizing: render small, scale up with hard pixels ------------------------------
function resize() {
  const aspect = innerWidth / innerHeight;
  const h = renderHeight || Math.round(innerHeight * Math.min(devicePixelRatio, 2));
  renderer.setSize(Math.round(h * aspect), h, false);
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
  if (snap.value) snap.value = Math.max(40, h / 3);
}
addEventListener("resize", resize);
resize();

// ---- Controls ---------------------------------------------------------------------
document.querySelectorAll("[data-res]").forEach(b => b.addEventListener("click", () => {
  renderHeight = Number(b.dataset.res);
  document.querySelectorAll("[data-res]").forEach(x => x.classList.toggle("on", x === b));
  resize();
}));
const wobbleBtn = document.getElementById("wobble");
wobbleBtn.addEventListener("click", () => {
  snap.value = snap.value ? 0 : 1;
  wobbleBtn.textContent = `PS1 wobble: ${snap.value ? "on" : "off"}`;
  wobbleBtn.classList.toggle("on", !!snap.value);
  resize();
});
const camBtn = document.getElementById("cam");
camBtn.addEventListener("click", () => {
  cameraMode = cameraMode === "tv" ? "orbit" : "tv";
  camBtn.textContent = `Camera: ${cameraMode === "tv" ? "TV view" : "orbit"}`;
});

// ---- Loop -------------------------------------------------------------------------
const t0 = performance.now();
let manualTime = null; // for testing: window.__retro.at(seconds) renders one frame at that time
function render(t) {
  animate(t);
  placeCamera(t);
  renderer.render(scene, camera);
}
renderer.setAnimationLoop(() => { if (manualTime === null) render((performance.now() - t0) / 1000); });
window.__retro = {
  at(t) { manualTime = t; render(t); return canvas.toDataURL("image/jpeg", 0.9); },
  set(opts) {
    if ("res" in opts) { renderHeight = opts.res; resize(); }
    if ("wobble" in opts) { snap.value = opts.wobble ? 1 : 0; resize(); }
    if ("camera" in opts) cameraMode = opts.camera;
  },
};
