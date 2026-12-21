// Live rooftop scene for the Today hero.
// Three.js is loaded on demand; the numbers on the page never wait for it, and if WebGL is missing
// the hero keeps its sky gradient and simply has no 3D.

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mixHex = (a, b, t) => { const A = hex(a), B = hex(b); return `#${A.map((v, i) => Math.round(mix(v, B[i], t)).toString(16).padStart(2, '0')).join('')}`; };

// Where the sun is and what the sky looks like, from the minute of day and the panels' own sunrise/sunset.
export function sky({ minute, rise, set, dark, wx }) {
  const u = (minute - rise) / (set - rise);
  const elev = u > 0 && u < 1 ? Math.sin(Math.PI * u) : -0.3;
  const day = smooth(-0.04, 0.16, elev);       // 0 at night, 1 in daylight
  const golden = 1 - smooth(0.08, 0.42, elev);  // warm light near the horizon
  const P = dark
    ? { dayTop: '#1f5fae', dayBot: '#6f9fd6', goldTop: '#33508f', goldBot: '#d98a55', nightTop: '#02040c', nightBot: '#121d3b' }
    : { dayTop: '#3d8fea', dayBot: '#b9dcff', goldTop: '#5f86cf', goldBot: '#ffc08a', nightTop: '#0a1330', nightBot: '#28386a' };
  // cloud and rain grey the sky: overcast blends towards a flat, darker palette
  const w = wx || {};
  const oc = clamp((w.cloud || 0) * 0.75 + (w.rain || 0) * 0.55 + (w.storm ? 0.3 : 0) + (w.fog || 0) * 0.4);
  const G = dark
    ? { dayTop: '#38424f', dayBot: '#737d8a', goldTop: '#3a4256', goldBot: '#8c7a72', nightTop: '#05070c', nightBot: '#161b26' }
    : { dayTop: '#74818f', dayBot: '#c2c8cf', goldTop: '#5d6880', goldBot: '#b49b8d', nightTop: '#0f1524', nightBot: '#2a3245' };
  const pick = (K) => [mixHex(K.nightTop, mixHex(K.dayTop, K.goldTop, golden), day), mixHex(K.nightBot, mixHex(K.dayBot, K.goldBot, golden), day)];
  const [cTop, cBot] = pick(P), [gTop, gBot] = pick(G);
  const top = mixHex(cTop, gTop, oc), bot = mixHex(cBot, gBot, oc);
  return { u: clamp(u), elev, day, golden, oc, top, bot };
}

export async function createScene(host, onTopColor) {
  const T = await import('/vendor/three.module.min.js');
  const canvas = document.createElement('canvas');
  canvas.className = 'scene-canvas';
  let renderer;
  try {
    renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  } catch { return null; }
  host.prepend(canvas);
  renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;

  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(30, 1, 0.1, 200);
  const camBase = new T.Vector3(-5.6, 5.2, 13.5);
  const lookAt = new T.Vector3(0.9, 3.9, 0);

  // ---------- textures drawn on a 2D canvas ----------
  const tex = (w, h, draw, srgb = true) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new T.CanvasTexture(c);
    if (srgb) t.colorSpace = T.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  };
  // Soft shapes are computed pixel by pixel: iOS Safari dithers canvas gradients, and that dither
  // shows up as grain once a small texture is stretched across the sky.
  const pix = (w, h, fn) => tex(w, h, (g) => {
    const img = g.createImageData(w, h), d = img.data, c = [0, 0, 0, 0];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      fn((x + 0.5) / w, (y + 0.5) / h, c);
      const o = (y * w + x) * 4;
      d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = c[3];
    }
    g.putImageData(img, 0, 0);
  });
  // radial falloff through [t, r, g, b, a] stops, smoothed between stops
  const radial = (size, stops) => pix(size, size, (u, v, c) => {
    const t = Math.min(1, Math.hypot(u - 0.5, v - 0.5) * 2);
    let i = 0; while (i < stops.length - 2 && t > stops[i + 1][0]) i++;
    const [t0, ...a] = stops[i], [t1, ...b] = stops[i + 1];
    let k = clamp((t - t0) / (t1 - t0 || 1)); k = k * k * (3 - 2 * k);
    for (let j = 0; j < 4; j++) c[j] = (a[j] + (b[j] - a[j]) * k) * (j === 3 ? 255 : 1);
  });
  const COLS = 6, ROWS = 10; // cells per panel
  const cellTex = tex(256, 432, (g, w, h) => {
    g.fillStyle = '#c9d2de'; g.fillRect(0, 0, w, h);
    const cw = w / COLS, ch = h / ROWS;
    for (let i = 0; i < COLS; i++) for (let j = 0; j < ROWS; j++) {
      const x = i * cw + 1.5, y = j * ch + 1.5, gr = g.createLinearGradient(x, y, x + cw, y + ch);
      gr.addColorStop(0, '#16264a'); gr.addColorStop(1, '#0c1630');
      g.fillStyle = gr; g.fillRect(x, y, cw - 3, ch - 3);
      g.fillStyle = 'rgba(190,205,230,.22)';
      for (let k = 1; k <= 3; k++) g.fillRect(x + (k * (cw - 3)) / 4 - 0.5, y, 1, ch - 3); // busbars
    }
  });
  const glowTex = tex(256, 432, (g, w, h) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
    const cw = w / COLS, ch = h / ROWS;
    g.fillStyle = '#fff';
    for (let i = 0; i < COLS; i++) for (let j = 0; j < ROWS; j++) g.fillRect(i * cw + 3, j * ch + 3, cw - 6, ch - 6);
  });
  const dotTex = radial(64, [[0, 255, 255, 255, 1], [0.35, 255, 255, 255, 0.55], [1, 255, 255, 255, 0]]);
  const sunTex = radial(256, [[0, 255, 255, 250, 1], [0.16, 255, 250, 225, 1], [0.24, 255, 214, 120, 0.55], [0.5, 255, 190, 90, 0.16], [1, 255, 180, 80, 0]]);
  const moonTex = radial(128, [[0, 240, 244, 255, 1], [0.28, 225, 232, 250, 0.95], [0.34, 200, 215, 255, 0.18], [1, 200, 215, 255, 0]]);

  // Cumulus: overlapping soft puffs, roughened by low-frequency noise, with a flatter base and a
  // slightly shaded underside. Three variants so the sky never repeats one shape.
  const vnoise = (seed) => {
    const hash = (x, y) => { const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453; return n - Math.floor(n); };
    const n2 = (x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf);
      const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
      return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    };
    return (x, y) => n2(x, y) * 0.5 + n2(x * 2.03, y * 2.03) * 0.28 + n2(x * 4.1, y * 4.1) * 0.15 + n2(x * 8.3, y * 8.3) * 0.07;
  };
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  const cloudTex = [0, 1, 2].map((v) => {
    const fbm = vnoise(v + 1), rnd = (k) => { const n = Math.sin((v + 1) * 91.3 + k * 17.7) * 9631.7; return n - Math.floor(n); };
    // a row of round puffs along a flat base, biggest in the middle, so the top line billows
    const puffs = [];
    const n = 5 + Math.floor(rnd(0) * 3);
    for (let k = 0; k < n; k++) {
      const x = 0.2 + (0.6 * (k + 0.5)) / n + (rnd(k + 1) - 0.5) * 0.06;
      const mid = 1 - Math.abs(x - 0.5) * 1.6;
      const r = (0.07 + mid * 0.08) * (0.8 + rnd(k + 7) * 0.45);
      puffs.push([x, 0.72 - r * 1.55, r]);
    }
    for (let k = 0; k < 3; k++) puffs.push([0.38 + rnd(k + 30) * 0.24, 0.42 + rnd(k + 40) * 0.1, 0.07 + rnd(k + 50) * 0.05]); // second tier
    return pix(256, 128, (u, y, c) => {
      let d = 0;
      for (const [px, py, r] of puffs) { const dx = (u - px) / r, dy = (y - py) / (r * 2); d = Math.max(d, 1 - Math.hypot(dx, dy)); }
      const n1 = fbm(u * 6, y * 3);
      d += (n1 - 0.5) * 0.32;
      const base = 1 - sstep(0.68, 0.76, y + (n1 - 0.5) * 0.04); // flat, slightly ragged underside
      const a = sstep(0.0, 0.3, d) * base;
      const depth = clamp(d * 2.2); // puff centres denser and brighter than their rims
      const shade = (0.88 + 0.12 * depth) * (1 - 0.18 * sstep(0.45, 0.74, y)) + (n1 - 0.5) * 0.05;
      c[0] = 255 * Math.min(1, shade * 0.98); c[1] = 255 * Math.min(1, shade * 0.99); c[2] = 255 * Math.min(1, shade * 1.02); c[3] = 255 * a;
    });
  });

  // sky backdrop inside the scene (an opaque canvas keeps the additive light rays bright)
  const skyCanvas = document.createElement('canvas'); skyCanvas.width = 2; skyCanvas.height = 256;
  const skyTex = new T.CanvasTexture(skyCanvas); skyTex.colorSpace = T.SRGBColorSpace;
  scene.background = skyTex;
  function paintSkyTex(top, bot) {
    const g = skyCanvas.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, top); gr.addColorStop(0.78, bot); gr.addColorStop(1, bot);
    g.fillStyle = gr; g.fillRect(0, 0, 2, 256); skyTex.needsUpdate = true;
  }

  // ---------- the house and roof ----------
  const house = new T.Mesh(new T.BoxGeometry(8.6, 7, 5.8), [
    new T.MeshStandardMaterial({ color: 0xe9e4dc, roughness: 0.95 }), new T.MeshStandardMaterial({ color: 0xe9e4dc, roughness: 0.95 }),
    new T.MeshStandardMaterial({ color: 0xd6d1c8, roughness: 0.92 }), new T.MeshStandardMaterial({ color: 0xe9e4dc, roughness: 0.95 }),
    new T.MeshStandardMaterial({ color: 0xf3efe8, roughness: 0.95 }), new T.MeshStandardMaterial({ color: 0xe9e4dc, roughness: 0.95 }),
  ]);
  house.position.set(0.2, -3.5, 0.2);
  house.receiveShadow = true;
  scene.add(house);
  // low parapet along the front edge
  const parapetMat = new T.MeshStandardMaterial({ color: 0xf1ece4, roughness: 0.9 });
  const parapet = new T.Mesh(new T.BoxGeometry(8.6, 0.34, 0.14), parapetMat);
  parapet.position.set(0.2, 0.17, 3.03); parapet.castShadow = true; parapet.receiveShadow = true;
  scene.add(parapet);

  // ---------- the panel array: 2 rows × 5 (the real layout), tilted towards the sun ----------
  const TILT = 0.2;
  const array = new T.Group();
  array.position.set(0, 1.05, -0.2);
  array.rotation.x = TILT;
  scene.add(array);
  const frameMat = new T.MeshStandardMaterial({ color: 0xc8ccd2, metalness: 0.85, roughness: 0.35 });
  const panels = [];
  const PW = 1.0, PL = 1.7, GAP = 0.07;
  for (let r = 0; r < 2; r++) for (let c = 0; c < 5; c++) {
    const p = new T.Group();
    p.position.set((c - 2) * (PW + GAP), 0, (r - 0.5) * (PL + GAP));
    const frame = new T.Mesh(new T.BoxGeometry(PW, 0.05, PL), frameMat);
    frame.castShadow = true; frame.receiveShadow = true;
    const glassMat = new T.MeshPhysicalMaterial({
      map: cellTex, color: 0xffffff, roughness: 0.22, metalness: 0.15, clearcoat: 1, clearcoatRoughness: 0.06,
      emissive: new T.Color(1, 0.72, 0.36), emissiveMap: glowTex, emissiveIntensity: 0, envMapIntensity: 1,
    });
    const glass = new T.Mesh(new T.PlaneGeometry(PW - 0.06, PL - 0.06), glassMat);
    glass.rotation.x = -Math.PI / 2; glass.position.y = 0.027; glass.receiveShadow = true;
    p.add(frame, glass);
    p.userData = { glow: 0, mat: glassMat };
    array.add(p);
    panels.push(p);
  }
  // mounting structure: rails under each row and legs down to the roof
  const steel = new T.MeshStandardMaterial({ color: 0x9aa0a8, metalness: 0.7, roughness: 0.45 });
  for (const z of [-1.45, -0.35, 0.35, 1.45]) {
    const rail = new T.Mesh(new T.BoxGeometry(5.5, 0.06, 0.06), steel);
    rail.position.set(0, -0.06, z); rail.castShadow = true; array.add(rail);
  }
  array.updateMatrixWorld(true);
  for (const x of [-2.5, -0.85, 0.85, 2.5]) for (const z of [-1.45, 1.45]) {
    const top = new T.Vector3(x, -0.08, z).applyMatrix4(array.matrixWorld);
    const leg = new T.Mesh(new T.CylinderGeometry(0.035, 0.035, top.y, 8), steel);
    leg.position.set(top.x, top.y / 2, top.z); leg.castShadow = true;
    scene.add(leg);
  }

  // ---------- inverter and the cable runs ----------
  const inverter = new T.Group();
  const invBody = new T.Mesh(new T.BoxGeometry(0.62, 0.78, 0.26), new T.MeshStandardMaterial({ color: 0xf6f6f4, roughness: 0.5, metalness: 0.05 }));
  invBody.castShadow = true; invBody.receiveShadow = true;
  const ledMat = new T.MeshBasicMaterial({ color: 0x34c759 });
  const led = new T.Mesh(new T.CircleGeometry(0.035, 16), ledMat);
  led.position.set(0.18, 0.24, 0.131);
  const invFace = new T.Mesh(new T.PlaneGeometry(0.34, 0.16), new T.MeshStandardMaterial({ color: 0x1d2633, roughness: 0.3 }));
  invFace.position.set(-0.06, 0.18, 0.131);
  inverter.add(invBody, led, invFace);
  inverter.position.set(3.55, 0.6, 2.25);
  inverter.rotation.y = -0.35;
  scene.add(inverter);
  const cableMat = new T.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.6 });
  const dcPath = new T.CatmullRomCurve3([
    new T.Vector3(2.7, 0.82, 1.25), new T.Vector3(3.05, 0.35, 1.5), new T.Vector3(3.4, 0.08, 1.85), new T.Vector3(3.52, 0.12, 2.1), new T.Vector3(3.55, 0.3, 2.2),
  ]);
  const acPath = new T.CatmullRomCurve3([
    new T.Vector3(3.6, 0.22, 2.32), new T.Vector3(3.72, 0.06, 2.6), new T.Vector3(3.9, 0.05, 2.95), new T.Vector3(3.95, -0.2, 3.12), new T.Vector3(3.95, -3.5, 3.12),
  ]);
  for (const path of [dcPath, acPath]) {
    const tube = new T.Mesh(new T.TubeGeometry(path, 48, 0.026, 6, false), cableMat);
    tube.castShadow = true; scene.add(tube);
  }

  // ---------- sky objects ----------
  const sunSprite = new T.Sprite(new T.SpriteMaterial({ map: sunTex, transparent: true, depthWrite: false, toneMapped: false, fog: false }));
  sunSprite.scale.set(9, 9, 1);
  scene.add(sunSprite);
  const moon = new T.Sprite(new T.SpriteMaterial({ map: moonTex, transparent: true, depthWrite: false, opacity: 0, toneMapped: false, fog: false }));
  moon.scale.set(4.6, 4.6, 1); // placed in screen space in apply(): right side, clear of the hero text
  scene.add(moon);
  const starGeo = new T.BufferGeometry();
  const sp = [];
  for (let i = 0; i < 160; i++) sp.push((Math.random() - 0.5) * 70, 4 + Math.random() * 26, -30 - Math.random() * 10);
  starGeo.setAttribute('position', new T.Float32BufferAttribute(sp, 3));
  const starMat = new T.PointsMaterial({ size: 2.2, sizeAttenuation: false, map: dotTex, transparent: true, depthWrite: false, opacity: 0, color: 0xdfe8ff, fog: false });
  scene.add(new T.Points(starGeo, starMat));

  // ---------- weather: drifting clouds, rain streaks, lightning, mist ----------
  const MAX_CLOUDS = 14;
  const clouds = Array.from({ length: MAX_CLOUDS }, (_, i) => {
    const m = new T.SpriteMaterial({ map: cloudTex[i % 3], transparent: true, depthWrite: false, opacity: 0, toneMapped: false, fog: false });
    const c = new T.Sprite(m);
    const w = 9 + Math.random() * 9;
    c.scale.set(w, w * (0.42 + Math.random() * 0.12), 1);
    c.position.set(-24 + ((i * 7) % MAX_CLOUDS / MAX_CLOUDS) * 48 + Math.random() * 3, 8 + Math.random() * 10, -10 - Math.random() * 7);
    c.userData = { speed: 0.25 + Math.random() * 0.35, depth: Math.random() };
    c.visible = false;
    scene.add(c);
    return c;
  });
  const MAX_DROPS = 700, DROP = 0.5;
  const dropPos = new Float32Array(MAX_DROPS * 6), dropSpeed = new Float32Array(MAX_DROPS);
  const seedDrop = (i, anyY) => {
    const x = -10 + Math.random() * 21, z = -8 + Math.random() * 18, y = anyY ? -6 + Math.random() * 22 : 16 + Math.random() * 3;
    dropPos.set([x, y, z, x + 0.06, y - DROP, z], i * 6);
    dropSpeed[i] = 15 + Math.random() * 7;
  };
  for (let i = 0; i < MAX_DROPS; i++) seedDrop(i, true);
  const rainGeo = new T.BufferGeometry();
  rainGeo.setAttribute('position', new T.BufferAttribute(dropPos, 3));
  const rainMat = new T.LineBasicMaterial({ color: 0xd4dce8, transparent: true, opacity: 0, depthWrite: false, fog: false });
  const rain = new T.LineSegments(rainGeo, rainMat);
  rain.frustumCulled = false;
  rain.renderOrder = 4;
  scene.add(rain);
  let dropsOn = 0, flash = 0, nextFlash = 3;

  // ---------- light ----------
  const hemi = new T.HemisphereLight(0xcfe3ff, 0xb8a58c, 1.2);
  scene.add(hemi);
  const sunLight = new T.DirectionalLight(0xfff2dd, 2.6);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  Object.assign(sunLight.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 1, far: 60 });
  sunLight.shadow.bias = -0.0006;
  sunLight.shadow.normalBias = 0.02;
  scene.add(sunLight, sunLight.target);
  const moonLight = new T.DirectionalLight(0x9db4ff, 0);
  moonLight.position.set(9, 13, -18); // lights the panels from behind for the moonlit sheen
  scene.add(moonLight);

  // sky reflection for the glass
  const pmrem = new T.PMREMGenerator(renderer);
  let envRT = null, envKey = '';
  function setEnv(top, bot) {
    const key = top + bot;
    if (key === envKey) return;
    envKey = key;
    const es = new T.Scene();
    const g = new T.SphereGeometry(20, 24, 12), pos = g.attributes.position, col = [];
    const ct = new T.Color(top), cb = new T.Color(bot), cg = new T.Color(0x8a8378), c = new T.Color();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / 20;
      if (y >= 0) c.copy(cb).lerp(ct, Math.pow(y, 0.6)); else c.copy(cb).lerp(cg, Math.min(1, -y * 3));
      col.push(c.r, c.g, c.b);
    }
    g.setAttribute('color', new T.Float32BufferAttribute(col, 3));
    es.add(new T.Mesh(g, new T.MeshBasicMaterial({ vertexColors: true, side: T.BackSide })));
    const next = pmrem.fromScene(es, 0.04);
    scene.environment = next.texture;
    envRT?.dispose();
    envRT = next;
    g.dispose();
  }

  // ---------- light: photons with short trails that travel from the sun into the cells ----------
  const MAX_RAYS = 70, TRAIL = 6;
  const NP = MAX_RAYS * TRAIL;
  const rayPos = new Float32Array(NP * 3), raySize = new Float32Array(NP), rayAlpha = new Float32Array(NP);
  const rayGeo = new T.BufferGeometry();
  rayGeo.setAttribute('position', new T.BufferAttribute(rayPos, 3));
  rayGeo.setAttribute('size', new T.BufferAttribute(raySize, 1));
  rayGeo.setAttribute('alpha', new T.BufferAttribute(rayAlpha, 1));
  const rayMat = new T.ShaderMaterial({
    uniforms: { scale: { value: 300 }, color: { value: new T.Color(1, 0.8, 0.32) } },
    vertexShader: `attribute float size; attribute float alpha; varying float vA; uniform float scale;
      void main() { vA = alpha; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = size * scale / -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 color; varying float vA;
      void main() { float d = length(gl_PointCoord - 0.5) * 2.0; float a = smoothstep(1.0, 0.0, d); a *= a;
        vec3 c = mix(color, vec3(1.0, 0.98, 0.9), smoothstep(0.55, 0.0, d)); gl_FragColor = vec4(c, a * vA); }`,
    transparent: true, depthWrite: false,
  });
  const rays = new T.Points(rayGeo, rayMat);
  rays.frustumCulled = false;
  rays.renderOrder = 5;
  scene.add(rays);
  const R = Array.from({ length: MAX_RAYS }, () => ({ live: false, t: 0, from: new T.Vector3(), to: new T.Vector3(), panel: 0, speed: 1, delay: 0 }));
  const tmp = new T.Vector3(), dir = new T.Vector3();
  const panelPoint = (i, out) => {
    const p = panels[i];
    out.set((Math.random() - 0.5) * (PW - 0.12), 0.03, (Math.random() - 0.5) * (PL - 0.12));
    return p.localToWorld(out);
  };
  function spawn(ray, stagger) {
    ray.panel = (Math.random() * panels.length) | 0;
    panelPoint(ray.panel, ray.to);
    ray.from.copy(sunSprite.position).add(tmp.set((Math.random() - 0.5) * 1.4, (Math.random() - 0.5) * 1.4, (Math.random() - 0.5) * 1.4));
    ray.t = 0;
    ray.speed = 0.55 + Math.random() * 0.25; // fraction of the trip per second
    ray.delay = stagger ? Math.random() * 1.8 : Math.random() * 0.25;
    ray.live = true;
  }

  // ---------- energy pulses along the cables ----------
  const MAX_PULSES = 14;
  const pulsePos = new Float32Array(MAX_PULSES * 2 * 3);
  const pulseGeo = new T.BufferGeometry();
  pulseGeo.setAttribute('position', new T.BufferAttribute(pulsePos, 3));
  const pulseMat = new T.PointsMaterial({ size: 0.26, map: dotTex, color: 0xffb340, transparent: true, depthWrite: false, blending: T.AdditiveBlending });
  const pulses = new T.Points(pulseGeo, pulseMat);
  pulses.frustumCulled = false;
  scene.add(pulses);

  // ---------- state ----------
  const st = { minute: 720, rise: 375, set: 1090, share: 0, tone: '', dark: false, flowing: false, sky: null, wx: { cloud: 0, rain: 0, storm: false, fog: 0 } };
  let raysOn = 0, pulsesOn = 0, phase = 0, baseHemi = 1, baseExposure = 1;

  function apply() {
    const s = sky(st);
    st.sky = s;
    host.style.setProperty('--sky-top', s.top);
    host.style.setProperty('--sky-bot', s.bot);
    // the sun's arc runs left (east) to right (west) behind the roof
    const a = Math.PI * (1 - clamp(s.u, 0.03, 0.97));
    camera.position.copy(camBase); camera.lookAt(lookAt); camera.updateMatrixWorld();
    tmp.set(0.36 + Math.cos(a) * 0.68, 0.0 + Math.sin(a) * 0.7, 0.5).unproject(camera).sub(camera.position).normalize();
    sunSprite.position.copy(camera.position).addScaledVector(tmp, 34);
    tmp.set(0.74, 0.3, 0.5).unproject(camera).sub(camera.position).normalize();
    moon.position.copy(camera.position).addScaledVector(tmp, 34);
    const oc = s.oc, wx = st.wx || {};
    sunSprite.material.opacity = s.day * (1 - 0.82 * oc);
    sunSprite.material.color.setRGB(1, mix(1, 0.82, s.golden), mix(1, 0.62, s.golden));
    sunLight.position.copy(sunSprite.position);
    sunLight.target.position.set(0, 0, 0);
    sunLight.intensity = 3.1 * s.day * mix(1, 0.55, s.golden) * (1 - 0.7 * oc);
    sunLight.color.setRGB(1, mix(0.96, 0.78, s.golden), mix(0.9, 0.6, s.golden));
    hemi.intensity = mix(0.32, 1.15, s.day);
    hemi.color.set(mixHex('#53628f', '#d3e6ff', s.day));
    hemi.groundColor.set(mixHex('#2a2620', '#b8a58c', s.day));
    moon.material.opacity = (1 - s.day) * (1 - 0.85 * oc);
    moonLight.intensity = (1 - s.day) * 0.3 * (1 - 0.6 * oc);
    starMat.opacity = (1 - s.day) * 0.9 * (1 - oc);
    // clouds: how many and how grey follow the forecast's cloud cover and rain
    const cover = clamp(Math.max(wx.cloud || 0, (wx.rain || 0) * 0.9, wx.storm ? 1 : 0));
    const nClouds = cover < 0.06 ? 0 : Math.round(2 + cover * (MAX_CLOUDS - 2));
    const dayCol = mixHex(mixHex('#ffffff', '#ffd9bf', s.golden), '#8d96a3', clamp((wx.rain || 0) * 0.8 + (wx.storm ? 0.4 : 0)));
    const cloudCol = mixHex(st.dark ? '#5a6782' : '#6b7894', dayCol, s.day); // night clouds catch a little moonlight
    clouds.forEach((c, i) => {
      c.visible = i < nClouds;
      c.material.color.set(cloudCol);
      c.material.opacity = (0.55 + c.userData.depth * 0.35) * mix(0.45, 1, cover) * mix(0.8, 1, s.day);
    });
    dropsOn = Math.round(clamp(wx.rain || 0) * MAX_DROPS);
    rainGeo.setDrawRange(0, dropsOn * 2);
    rain.visible = dropsOn > 0;
    rainMat.opacity = mix(0.22, 0.5, clamp(wx.rain || 0)) * mix(0.45, 1, s.day);
    const mist = clamp(Math.max(wx.fog || 0, (wx.rain || 0) * 0.55));
    scene.fog = mist > 0.02 ? new T.Fog(s.bot, mix(60, 14, mist), mix(160, 48, mist)) : null;
    renderer.toneMappingExposure = mix(0.85, 1.05, s.day) * mix(1, 0.92, oc);
    baseHemi = hemi.intensity; baseExposure = renderer.toneMappingExposure;
    setEnv(s.top, s.bot);
    paintSkyTex(s.top, s.bot);
    // energy only flows when the inverter is actually reporting production
    st.flowing = st.tone === 'on' && st.share > 0.005;
    raysOn = st.flowing ? Math.round(10 + clamp(st.share) * (MAX_RAYS - 10)) : 0;
    pulsesOn = st.flowing ? Math.round(3 + clamp(st.share) * (MAX_PULSES - 3)) : 0;
    ledMat.color.set(st.flowing ? 0x34c759 : st.tone === 'bad' || st.tone === 'warn' ? 0xff9f0a : 0x3a3f47);
    for (const p of panels) p.userData.base = st.flowing ? 0.015 + st.share * 0.05 : 0;
  }

  // The colour actually on screen at the top edge (after tone mapping), so the page can paint the
  // iOS status bar to match. Read right after a render, at most twice a second.
  let lastTop = '', lastRead = 0;
  const px = new Uint8Array(4);
  function readTop(now) {
    if (!onTopColor || now - lastRead < 500) return;
    lastRead = now;
    const gl = renderer.getContext();
    gl.readPixels(Math.floor(canvas.width * 0.08), canvas.height - 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const c = `rgb(${px[0]}, ${px[1]}, ${px[2]})`;
    if (c !== lastTop && px[3]) { lastTop = c; onTopColor([px[0], px[1], px[2]]); }
  }

  // ---------- loop ----------
  let running = false, visible = true, active = true, raf = 0, last = 0, clock = 0;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  function step(dt) {
    clock += dt;
    // photons
    for (let i = 0; i < MAX_RAYS; i++) {
      const r = R[i];
      if (i >= raysOn) r.live = false;
      else if (!r.live) spawn(r, true);
      const o = i * TRAIL;
      if (!r.live || r.delay > 0) {
        if (r.live) r.delay -= dt;
        rayAlpha.fill(0, o, o + TRAIL);
        continue;
      }
      r.t += r.speed * dt;
      if (r.t >= 1) {
        panels[r.panel].userData.glow = Math.min(1, panels[r.panel].userData.glow + 0.45);
        spawn(r, false);
        rayAlpha.fill(0, o, o + TRAIL);
        continue;
      }
      const fadeIn = Math.min(1, r.t * 4);
      for (let k = 0; k < TRAIL; k++) {
        const tt = Math.max(0, r.t - k * 0.018);
        const e = tt * tt * (1.6 - 0.6 * tt); // accelerates into the panel
        tmp.copy(r.from).lerp(r.to, e);
        rayPos[(o + k) * 3] = tmp.x; rayPos[(o + k) * 3 + 1] = tmp.y; rayPos[(o + k) * 3 + 2] = tmp.z;
        raySize[o + k] = (k === 0 ? 0.42 : 0.3 * (1 - k / TRAIL));
        rayAlpha[o + k] = fadeIn * (k === 0 ? 1 : 0.75 * (1 - k / TRAIL));
      }
    }
    rayGeo.attributes.position.needsUpdate = true;
    rayGeo.attributes.size.needsUpdate = true;
    rayGeo.attributes.alpha.needsUpdate = true;
    // panel glow from absorbed light
    const k = Math.exp(-dt * 2.2);
    for (const p of panels) {
      p.userData.glow *= k;
      p.userData.mat.emissiveIntensity = (p.userData.base || 0) + p.userData.glow * 0.55;
    }
    // pulses: DC run to the inverter, then AC down the wall
    phase = (phase + dt * (0.35 + st.share * 0.5)) % 1;
    for (let i = 0; i < MAX_PULSES; i++) {
      const o = i * 6;
      if (i >= pulsesOn) { pulsePos.fill(0, o, o + 6); pulsePos[o + 1] = -99; pulsePos[o + 4] = -99; continue; }
      const f = (phase + i / pulsesOn) % 1;
      dcPath.getPointAt(f, tmp); pulsePos[o] = tmp.x; pulsePos[o + 1] = tmp.y; pulsePos[o + 2] = tmp.z;
      acPath.getPointAt(f, tmp); pulsePos[o + 3] = tmp.x; pulsePos[o + 4] = tmp.y; pulsePos[o + 5] = tmp.z;
    }
    pulseGeo.attributes.position.needsUpdate = true;
    pulses.visible = pulsesOn > 0;
    // the LED breathes while producing
    if (st.flowing) ledMat.color.setRGB(0.2, mix(0.55, 0.85, (Math.sin(clock * 3) + 1) / 2), 0.35);
    // weather
    for (const c of clouds) {
      if (!c.visible) continue;
      c.position.x += dt * c.userData.speed;
      if (c.position.x > 26) c.position.x = -26;
    }
    if (dropsOn) {
      for (let i = 0; i < dropsOn; i++) {
        const o = i * 6, dy = dropSpeed[i] * dt;
        dropPos[o + 1] -= dy; dropPos[o + 4] -= dy; dropPos[o] += dy * 0.12; dropPos[o + 3] += dy * 0.12;
        if (dropPos[o + 1] < -6) seedDrop(i, false);
      }
      rainGeo.attributes.position.needsUpdate = true;
    }
    if (st.wx?.storm && dt > 0) {
      nextFlash -= dt;
      if (nextFlash <= 0) { flash = 1; nextFlash = 5 + Math.random() * 9; }
    }
    if (flash > 0.01) {
      flash *= Math.exp(-dt * 7);
      const f = flash * (0.6 + 0.4 * Math.sin(clock * 60)); // a quick flicker
      hemi.intensity = baseHemi + f * 2.4;
      renderer.toneMappingExposure = baseExposure + f * 0.5;
    } else if (flash) { flash = 0; hemi.intensity = baseHemi; renderer.toneMappingExposure = baseExposure; }
    // slow drift so the scene feels alive
    camera.position.set(camBase.x + Math.sin(clock * 0.12) * 0.45, camBase.y + Math.sin(clock * 0.09) * 0.15, camBase.z);
    camera.lookAt(lookAt);
  }

  function frame(t) {
    raf = 0;
    if (!running) return;
    const dt = Math.min(0.05, last ? (t - last) / 1000 : 0.016);
    last = t;
    step(dt);
    renderer.render(scene, camera); readTop(performance.now());
    raf = requestAnimationFrame(frame);
  }
  function still() { // one considered frame for reduced motion and for while paused
    if (!raysOn) step(0); else { for (let i = 0; i < 40; i++) step(0.05); }
    renderer.render(scene, camera); readTop(performance.now());
  }
  function sync() {
    const want = visible && active && !document.hidden && !reduced.matches && !lost;
    if (want && !running) { running = true; last = 0; raf = requestAnimationFrame(frame); }
    else if (!want && running) { running = false; cancelAnimationFrame(raf); raf = 0; }
  }

  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // keep the whole array in frame on narrow phones, without blowing it up on wide screens
    const hFov = 38 * Math.PI / 180;
    camera.fov = Math.max(38, (2 * Math.atan(Math.tan(hFov / 2) / camera.aspect)) * 180 / Math.PI);
    camera.updateProjectionMatrix();
    rayMat.uniforms.scale.value = h * renderer.getPixelRatio() / (2 * Math.tan((camera.fov * Math.PI) / 360));
    apply(); // the sun is placed in screen space, so it follows the new aspect
    if (!running) still();
  }

  let lost = false;
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; sync(); });
  canvas.addEventListener('webglcontextrestored', () => { lost = false; envKey = ''; apply(); sync(); if (!running) still(); });
  new ResizeObserver(resize).observe(host);
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; sync(); }).observe(host);
  document.addEventListener('visibilitychange', sync);
  reduced.addEventListener?.('change', () => { sync(); if (!running) still(); });

  apply();
  resize();
  sync();
  host.classList.add('has-scene');

  return {
    set(next) { Object.assign(st, next); apply(); if (!running) still(); },
    setActive(on) { active = on; sync(); },
    state: () => ({ ...st, raysOn, pulsesOn, running }),
  };
}
