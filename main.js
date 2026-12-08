import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Physics } from './physics.js';

// ===== RÉGLAGES =====
const FORMAT     = 'GLB';
const FRIGO      = 'Frigomadou%20vide.glb';
const CANETTE    = 'Canette.glb';
const ANIM_IDLE  = 'IDLE';
const ANIM_OPEN  = 'OUVERTURE';
const ANIM_CLOSE = 'Fermeture';
const ROT_SPEED = 0.01;        // vitesse de rotation au glisser
const DRAG_THRESHOLD = 5;      // px : en dessous, c'est un clic

// ===== Mesures (poids, chargement, FPS) =====
const statsEl = document.getElementById('stats');
const stats = { bytes: {}, loadMs: null, fps: 0 };
const t0 = performance.now();
function showStats() {
  const total = Object.values(stats.bytes).reduce((a, b) => a + b, 0);
  const ko = total ? (total / 1024).toFixed(0) + ' Ko' : '…';
  const ms = stats.loadMs != null ? stats.loadMs.toFixed(0) + ' ms' : '…';
  statsEl.textContent = `${FORMAT}\nfichiers   ${ko}\nchargement ${ms}\nFPS        ${stats.fps}`;
}
const progress = (name) => (e) => { stats.bytes[name] = e.total || e.loaded || 0; };
let frames = 0, lastFps = performance.now();
function tickFps() {
  frames++;
  const now = performance.now();
  if (now - lastFps >= 1000) { stats.fps = Math.round(frames * 1000 / (now - lastFps)); frames = 0; lastFps = now; showStats(); }
}

// ===== Scène =====
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); // fond transparent : le fond vert est en CSS
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = null;
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;

const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.01, 100);

const sun = new THREE.DirectionalLight(0xffffff, 1.5);
sun.position.set(3, 5, 4);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0005;
scene.add(sun);
const rim = new THREE.DirectionalLight(0xdfe8ff, 1.0);
rim.position.set(-4, 3, -3);
scene.add(rim);

const ground = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.ShadowMaterial({ color: 0x0b2a06, opacity: 0.35 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

const pivot = new THREE.Group();   // c'est lui qu'on fait tourner
scene.add(pivot);
const fridge = new THREE.Group();  // le frigo seul (pour le clic)
pivot.add(fridge);
let physics = null;           // créé après le chargement de Rapier

// ===== Animations de la porte =====
let mixer = null;
const actions = {};
let isOpen = false, busy = false;

function play(name, loop = false) {
  const next = actions[name];
  if (!next) return;
  for (const a of Object.values(actions)) if (a !== next) a.fadeOut(0.15);
  next.reset();
  next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce);
  next.clampWhenFinished = true;
  next.fadeIn(0.15).play();
}

function toggleDoor() {
  if (busy || !mixer) return;
  busy = true;
  play(isOpen ? 'close' : 'open');
}

// ===== Chargement (frigo + canette en parallèle) =====
const loader = new GLTFLoader();
Promise.all([
  loader.loadAsync(FRIGO, progress('frigo')),
  loader.loadAsync(CANETTE, progress('canette')),
  Physics.create(pivot),
]).then(([frigoFile, canFile, phys]) => {
  physics = phys;
  window.app = { physics, get isOpen() { return isOpen; }, get busy() { return busy; }, get mode() { return mode; } }; // débogage console
  const model = frigoFile.scene;
  const clips = frigoFile.animations;
  const canTemplate = canFile.scene;
  // (matériaux du GLB utilisés tels quels)
  model.traverse(o => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });

  // Centrer, poser au sol, ramener à ~2 unités de haut
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  model.scale.multiplyScalar(2 / Math.max(size.x, size.y, size.z));
  box.setFromObject(model);
  const c = box.getCenter(new THREE.Vector3());
  model.position.sub(new THREE.Vector3(c.x, box.min.y, c.z));
  box.setFromObject(model);
  fridge.add(model);

  // Physique : repère calé sur le frigo, porte solide, canettes rangées
  physics.fitTo(box);
  physics.attachDoor(model);
  physics.fill(canTemplate);

  const h = box.max.y - box.min.y;
  camera.position.set(0, h * 0.6, h * 2.4);
  camera.lookAt(0, h * 0.45, 0);

  console.log('Animations du fichier :', clips.map(a => a.name));
  mixer = new THREE.AnimationMixer(model);
  const find = n => clips.find(a => a.name.toLowerCase() === n.toLowerCase());
  for (const [key, n] of [['idle', ANIM_IDLE], ['open', ANIM_OPEN], ['close', ANIM_CLOSE]]) {
    const clip = find(n);
    if (clip) actions[key] = mixer.clipAction(clip);
    else console.warn('Animation introuvable :', n);
  }
  mixer.addEventListener('finished', (e) => {
    if (e.action === actions.open)  { isOpen = true;  busy = false; }
    if (e.action === actions.close) { isOpen = false; busy = false; play('idle', true); }
  });

  play('idle', true);
  stats.loadMs = performance.now() - t0;
  showStats();
  document.getElementById('loader').remove();
}).catch((err) => {
  console.error(err);
  document.getElementById('loader').textContent =
    'Impossible de charger les modèles. Ouvre la page via un serveur local (python3 -m http.server).';
});

// ===== Interaction =====
// - porte fermée : clic sur le frigo = ouvrir, glisser = tourner le frigo
// - porte ouverte : glisser une canette = la déplacer, clic ailleurs sur le frigo = fermer
const canvas = renderer.domElement;
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let mode = null;               // null | 'rotate' | 'can'
let moved = 0, lastX = 0, velocity = 0;

function setRay(e) {
  pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
}
const canGrab = () => isOpen && !busy;
const hitsFridge = () => raycaster.intersectObject(pivot, true).length > 0;
// Canette sous la souris, seulement si rien du frigo n'est devant
const canUnderPointer = () => canGrab() && physics ? physics.pick(raycaster, [fridge]) : null;

canvas.addEventListener('pointerdown', (e) => {
  setRay(e);
  moved = 0; lastX = e.clientX; velocity = 0;
  canvas.setPointerCapture(e.pointerId);
  const hit = canUnderPointer();
  if (hit) {
    mode = 'can';
    physics.startDrag(hit.can, hit.point, camera);
    canvas.classList.add('grabbing');
  } else {
    mode = 'rotate';
  }
});

canvas.addEventListener('pointermove', (e) => {
  setRay(e);
  if (mode === 'can') {
    physics.drag(raycaster);
  } else if (mode === 'rotate') {
    const dx = e.clientX - lastX;
    lastX = e.clientX;
    moved += Math.abs(dx);
    if (moved > DRAG_THRESHOLD) {
      canvas.classList.add('grabbing');
      pivot.rotation.y += dx * ROT_SPEED;
      velocity = dx * ROT_SPEED;
    }
  } else {
    const overCan = !!canUnderPointer();
    canvas.classList.toggle('can', overCan);
    canvas.classList.toggle('hover', !overCan && hitsFridge());
  }
});

canvas.addEventListener('pointerup', (e) => {
  setRay(e);
  if (mode === 'can') physics.endDrag();
  else if (mode === 'rotate' && moved <= DRAG_THRESHOLD && hitsFridge()) toggleDoor();
  mode = null;
  canvas.classList.remove('grabbing');
});

// ===== Boucle =====
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  if (mixer) mixer.update(dt);
  if (physics) physics.update(dt);
  if (mode !== 'rotate' && Math.abs(velocity) > 0.0001) { pivot.rotation.y += velocity; velocity *= 0.92; }
  renderer.render(scene, camera);
  tickFps();
});

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
