// physics.js — physique des canettes avec Rapier (https://rapier.rs)
// Le monde physique travaille dans les coordonnées du frigo dans Blender, en mètres :
// le groupe `root` (enfant du pivot) est calé sur le frigo affiché.
// Comme le pivot ne tourne qu'autour de Y, la gravité reste vers le bas.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';

// ---- Dimensions mesurées sur le modèle Blender (mètres) ----
export const FRIDGE_RAW = { min: new THREE.Vector3(-0.244, 0, -0.25), height: 0.846 };
const CAN = { h: 0.168, r: 0.033, mass: 0.53 };            // canette 50 cl pleine
const LEVELS = [0.065, 0.276, 0.489];                       // fond de cuve, clayette 1, clayette 2
const COLS = [-0.148, -0.074, 0, 0.074, 0.148];
const ROWS = [-0.160, -0.0825, -0.005, 0.0725, 0.150];
const DOOR_NAME = 'Frigo_boissons_porte';
// Ouverture de la cuve (pour guider les canettes tenues)
const OPENING = { x: 0.2, yMin: 0.065, yMax: 0.8, zFront: 0.205, zOut: 0.3 };

// Formes de collision du frigo : [centre x, y, z, demi-taille x, y, z]
// (boîtes simples, bien plus rapides que le maillage exact)
const FRIDGE_BOXES = [
  [0, 0.0325, -0.0225,   0.24, 0.0325, 0.2275],   // socle / fond de cuve
  [-0.22, 0.42, -0.0225, 0.02, 0.42, 0.2275],     // paroi gauche
  [ 0.22, 0.42, -0.0225, 0.02, 0.42, 0.2275],     // paroi droite
  [0, 0.42, -0.225,      0.24, 0.42, 0.025],      // paroi du fond
  [0, 0.82, -0.0225,     0.24, 0.02, 0.2275],     // dessus
  [0, 0.274, 0.001,      0.197, 0.002, 0.198],    // clayette basse
  [0, 0.487, 0.001,      0.197, 0.002, 0.198],    // clayette haute
  [0, 0.77, 0.1655,      0.145, 0.022, 0.0255],   // bandeau de commande
];

const FIXED_DT = 1 / 60;

export class Physics {
  static async create(pivot) {
    await RAPIER.init();
    return new Physics(pivot);
  }

  constructor(pivot) {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = FIXED_DT;
    this.root = new THREE.Group();
    this.root.name = 'Physique';
    pivot.add(this.root);
    this.cans = [];
    this.door = null;
    this.held = null;
    this.acc = 0;
    this.plane = new THREE.Plane();
    this.offset = new THREE.Vector3();
    this.target = new THREE.Vector3();
    this._v = new THREE.Vector3();
    this._m = new THREE.Matrix4();
    this._goal = new THREE.Vector3();

    // Sol de la scène
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(5, 0.05, 5).setTranslation(0, -0.05, 0).setFriction(0.8));
    // Frigo
    const fridgeBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    for (const [x, y, z, hx, hy, hz] of FRIDGE_BOXES) {
      this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(0.6), fridgeBody);
    }
  }

  // Aligne le repère « Blender » sur le frigo affiché (box : boîte du frigo dans le repère du pivot)
  fitTo(box) {
    const s = (box.max.y - box.min.y) / FRIDGE_RAW.height;
    this.root.scale.setScalar(s);
    this.root.position.copy(box.min).sub(FRIDGE_RAW.min.clone().multiplyScalar(s));
    this.root.updateWorldMatrix(true, true);
  }

  // Matrice d'un objet exprimée dans le repère physique
  _rawMatrix(obj, out) {
    obj.updateWorldMatrix(true, false);
    return out.copy(this.root.matrixWorld).invert().multiply(obj.matrixWorld);
  }

  // La porte devient un corps « cinématique » : elle suit l'animation et pousse les canettes
  attachDoor(model) {
    const door = model.getObjectByName(DOOR_NAME);
    if (!door) { console.warn('Porte introuvable :', DOOR_NAME); return; }
    model.updateWorldMatrix(true, true);
    // Boîte de la porte (fermée) dans le repère physique
    const inv = new THREE.Matrix4().copy(this.root.matrixWorld).invert();
    const box = new THREE.Box3();
    door.traverse(o => {
      if (!o.isMesh) return;
      o.geometry.computeBoundingBox();
      const m = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
      box.union(o.geometry.boundingBox.clone().applyMatrix4(m));
    });
    const center = box.getCenter(new THREE.Vector3());
    const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    // Pose de la porte au repos (sans l'échelle)
    const p0 = new THREE.Vector3(), q0 = new THREE.Quaternion(), s0 = new THREE.Vector3();
    this._rawMatrix(door, this._m).decompose(p0, q0, s0);
    const qInv = q0.clone().invert();
    const local = center.clone().sub(p0).applyQuaternion(qInv);

    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(p0.x, p0.y, p0.z).setRotation(q0));
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z)
        .setTranslation(local.x, local.y, local.z).setRotation(qInv).setFriction(0.4), body);
    this.door = { obj: door, body };
  }

  // Range les canettes dans le frigo à partir d'une canette modèle
  fill(template) {
    // Normaliser : 16,8 cm de haut, centre de la canette en (0,0,0)
    const box = new THREE.Box3().setFromObject(template);
    template.scale.multiplyScalar(CAN.h / box.getSize(this._v).y);
    box.setFromObject(template);
    template.position.sub(box.getCenter(new THREE.Vector3()));
    const volume = Math.PI * CAN.r * CAN.r * CAN.h;

    for (const y of LEVELS) for (const z of ROWS) for (const x of COLS) {
      const mesh = new THREE.Group();
      mesh.add(template.clone());
      mesh.userData.isCan = true;
      mesh.traverse(o => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
      this.root.add(mesh);

      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.random() * Math.PI * 2);
      const body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(x, y + CAN.h / 2 + 0.0005, z)
          .setRotation(q)
          .setLinearDamping(0.1).setAngularDamping(0.3)
          .setCanSleep(true)
          .setCcdEnabled(true));                           // évite de traverser les clayettes si on lance fort
      this.world.createCollider(
        RAPIER.ColliderDesc.cylinder(CAN.h / 2, CAN.r)
          .setDensity(CAN.mass / volume).setFriction(0.5).setRestitution(0.15), body);
      mesh.userData.body = body;
      this.cans.push(mesh);
      this._sync(mesh);
    }
  }

  // Canette sous la souris (seulement si rien d'autre n'est devant)
  pick(raycaster, otherObjects = []) {
    const hits = raycaster.intersectObjects([this.root, ...otherObjects], true);
    if (!hits.length) return null;
    let o = hits[0].object;
    while (o && !o.userData.isCan) o = o.parent;
    return o ? { can: o, point: hits[0].point } : null;
  }

  // ---- Grab : la canette est tirée vers la souris comme au bout d'un élastique ----
  startDrag(can, worldPoint, camera) {
    const body = can.userData.body;
    this.held = can;
    body.wakeUp();
    body.setGravityScale(0, true);
    body.setAngularDamping(6);
    this.plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(this._v).negate(), worldPoint);
    const t = body.translation();
    this.offset.set(t.x, t.y, t.z).sub(this.root.worldToLocal(worldPoint.clone()));
    this.target.set(t.x, t.y, t.z);
  }

  drag(raycaster) {
    if (!this.held) return;
    const p = raycaster.ray.intersectPlane(this.plane, this._v);
    if (!p) return;
    this.target.copy(this.root.worldToLocal(p.clone())).add(this.offset);
    this.target.y = Math.max(CAN.h / 2, this.target.y);
  }

  endDrag() {
    if (!this.held) return;
    const body = this.held.userData.body;
    body.setGravityScale(1, true);
    body.setAngularDamping(0.3);
    // On limite la vitesse au lâcher (lancer) à 4 m/s
    const v = body.linvel(), speed = Math.hypot(v.x, v.y, v.z), max = 4;
    if (speed > max) body.setLinvel({ x: v.x * max / speed, y: v.y * max / speed, z: v.z * max / speed }, true);
    this.held = null;
  }

  // La souris ne bouge que dans un plan face à la caméra : pour entrer ou sortir du frigo
  // sans buter contre les parois, on fait passer la canette par l'ouverture, face à la porte.
  _throughOpening(pos, target) {
    const inside = (p) => Math.abs(p.x) < OPENING.x && p.z < OPENING.zFront && p.y > OPENING.yMin && p.y < OPENING.yMax;
    const canIn = inside(pos), targetIn = inside(target);
    if (canIn === targetIn) return target;                 // même côté : on va droit
    const goal = this._goal.set(
      THREE.MathUtils.clamp(target.x, -OPENING.x + CAN.r + 0.01, OPENING.x - CAN.r - 0.01),
      THREE.MathUtils.clamp(target.y, OPENING.yMin + CAN.h / 2 + 0.01, OPENING.yMax - CAN.h / 2 - 0.01),
      OPENING.zOut);
    if (canIn) return goal.set(pos.x, pos.y, OPENING.zOut); // 1) sortir tout droit vers l'avant, à sa hauteur
    // 2) pour rentrer : se placer devant l'ouverture, puis avancer dedans
    const aligned = Math.abs(pos.x - goal.x) < 0.02 && Math.abs(pos.y - goal.y) < 0.02;
    return aligned ? target : goal;
  }

  // ---- Boucle ----
  update(dt) {
    // Porte : suit l'animation
    if (this.door) {
      const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
      this._rawMatrix(this.door.obj, this._m).decompose(p, q, s);
      const last = this.door.last;
      if (!last || last.p.distanceToSquared(p) > 1e-12 || Math.abs(last.q.dot(q)) < 1 - 1e-9) {
        this.door.body.setNextKinematicTranslation(p);
        this.door.body.setNextKinematicRotation(q);
        this.door.last = { p, q };
      }
    }
    // Canette tenue : vitesse vers la cible (ressort amorti)
    if (this.held) {
      const b = this.held.userData.body, t = b.translation();
      const goal = this._throughOpening(t, this.target);
      const k = 12;                                        // raideur de l'élastique
      b.setLinvel({ x: (goal.x - t.x) * k, y: (goal.y - t.y) * k, z: (goal.z - t.z) * k }, true);
    }
    // Pas de temps fixe (simulation stable quelle que soit la fréquence d'affichage)
    this.acc = Math.min(this.acc + dt, 0.1);
    while (this.acc >= FIXED_DT) { this.world.step(); this.acc -= FIXED_DT; }
    for (const c of this.cans) this._sync(c);
  }

  _sync(mesh) {
    const b = mesh.userData.body;
    if (b.isSleeping() && mesh.userData.synced) return;
    const t = b.translation(), r = b.rotation();
    mesh.position.set(t.x, t.y, t.z);
    mesh.quaternion.set(r.x, r.y, r.z, r.w);
    mesh.userData.synced = true;
  }
}
