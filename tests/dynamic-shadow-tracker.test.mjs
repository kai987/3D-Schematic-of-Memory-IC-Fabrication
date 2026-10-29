import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildFab } from '../src/scene/buildFab.ts';
import { createDynamicShadowTracker } from '../src/scene/dynamicShadowTracker.ts';

for (const profile of ['micron', 'kioxia']) {
  test(`${profile}: real caster movement updates shadows while camera/UI-only frames reuse the map`, () => {
    const model = buildFab({ profile });
    try {
      const scene = new THREE.Scene();
      scene.add(model.group);
      const camera = new THREE.PerspectiveCamera();
      scene.add(camera);
      const tracker = createDynamicShadowTracker([model.carrier, ...model.movingParts.map(part => part.object)]);
      assert.equal(tracker.update(), true, 'initial map');
      assert.equal(tracker.update(), false, 'initial map is consumed once');
      camera.position.set(8, 14, 20);
      camera.lookAt(0, 1, 0);
      scene.updateMatrixWorld(true);
      model.highlights[3].visible = true;
      model.group.userData.language = 'en';
      assert.equal(tracker.update(), false, 'camera, selection and UI metadata do not change caster transforms');

      const change = (label, mutate) => {
        mutate();
        assert.equal(tracker.update(), true, label);
        assert.equal(tracker.update(), false, `${label} remains stationary afterwards`);
      };
      change('carrier transport', () => { model.carrier.position.x += 0.3; });
      change('nested payload lowering', () => { model.carrier.getObjectByName('FOUP昇降部').position.y = -3.2; });
      change('left cable extension', () => { model.carrier.getObjectByName('昇降ケーブル左').scale.y += 0.2; });
      change('right cable center', () => { model.carrier.getObjectByName('昇降ケーブル右').position.y -= 0.1; });
      model.movingParts.forEach((part, i) => change(`${part.kind} actor ${i}`, () => {
        if (part.kind === 'scan') part.object.position.x += 0.12;
        else part.object.rotation.y += 0.17;
      }));
      change('ancestor model transform', () => { model.group.position.z += 0.25; });
    } finally { model.dispose(); }
  });
}

test('explicit invalidation coalesces and simultaneous changes snapshot every overlapping subtree', () => {
  const root = new THREE.Group();
  const child = new THREE.Group();
  root.add(child);
  const geometry = new THREE.BoxGeometry();
  const material = new THREE.MeshBasicMaterial();
  const first = new THREE.Mesh(geometry, material), second = new THREE.Mesh(geometry, material);
  first.castShadow = second.castShadow = true;
  root.add(first); child.add(second);
  try {
    const tracker = createDynamicShadowTracker([root, child, root]);
    assert.equal(tracker.update(), true);
    assert.equal(tracker.update(), false);
    tracker.invalidate(); tracker.invalidate();
    assert.equal(tracker.update(), true, 'context/static changes require one fresh map');
    assert.equal(tracker.update(), false);
    first.position.x = 2;
    second.position.y = 3;
    assert.equal(tracker.update(), true);
    assert.equal(tracker.update(), false, 'both changed objects were captured in the same update');
  } finally { geometry.dispose(); material.dispose(); }
});

test('ancestor visibility and castShadow changes clear stale shadows once and ignore hidden movement', () => {
  const root = new THREE.Group();
  const geometry = new THREE.BoxGeometry();
  const material = new THREE.MeshBasicMaterial();
  const caster = new THREE.Mesh(geometry, material);
  root.add(caster);
  try {
    const tracker = createDynamicShadowTracker([root]);
    assert.equal(tracker.update(), true);
    assert.equal(tracker.update(), false);
    caster.position.x = 1;
    assert.equal(tracker.update(), false, 'a renderable with castShadow disabled is not a caster');
    caster.castShadow = true;
    assert.equal(tracker.update(), true);
    assert.equal(tracker.update(), false);
    root.visible = false;
    assert.equal(tracker.update(), true, 'hide the formerly visible caster');
    caster.position.x = 2;
    assert.equal(tracker.update(), false, 'moving a hidden caster cannot affect the map');
    root.visible = true;
    assert.equal(tracker.update(), true);
    assert.equal(tracker.update(), false);
    caster.castShadow = false;
    assert.equal(tracker.update(), true, 'remove its last cached shadow');
    assert.equal(tracker.update(), false);
  } finally { geometry.dispose(); material.dispose(); }
});

test('uploaded per-instance transforms and instance counts invalidate the cached shadow', () => {
  const geometry = new THREE.BoxGeometry();
  const material = new THREE.MeshBasicMaterial();
  const caster = new THREE.InstancedMesh(geometry, material, 2);
  caster.castShadow = true;
  try {
    const tracker = createDynamicShadowTracker([caster]);
    assert.equal(tracker.update(), true);
    assert.equal(tracker.update(), false);
    caster.setMatrixAt(1, new THREE.Matrix4().makeTranslation(2, 0, 0));
    caster.instanceMatrix.needsUpdate = true;
    assert.equal(tracker.update(), true);
    assert.equal(tracker.update(), false);
    caster.count = 1;
    assert.equal(tracker.update(), true);
    assert.equal(tracker.update(), false);
  } finally { caster.dispose(); geometry.dispose(); material.dispose(); }
});
