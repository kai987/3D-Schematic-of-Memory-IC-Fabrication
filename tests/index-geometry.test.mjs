import test from 'node:test';
import assert from 'node:assert/strict';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { buildFab } from '../src/scene/buildFab.ts';
import { indexGeometry } from '../src/scene/indexGeometry.ts';

test('indexing preserves the exact ordered triangle attributes across normal and UV seams', () => {
  const box = new RoundedBoxGeometry(1.1, 0.4, 0.6, 2, 0.05);
  const original = Object.entries(box.attributes).map(([name, attr]) => [name, attr.array.slice()]);
  const groups = structuredClone(box.groups);
  indexGeometry(box);
  assert.ok(box.attributes.position.count < box.index.count / 2);
  const expanded = box.toNonIndexed();
  for (const [name, array] of original) assert.deepEqual(expanded.attributes[name].array, array);
  assert.deepEqual(expanded.groups, groups);
  expanded.dispose();
  box.dispose();
});

test('both batched scenes stay below the geometry buffer budget', () => {
  for (const profile of ['micron', 'kioxia']) {
    const model = buildFab({ profile });
    try {
      const buffers = new Set();
      model.group.traverse(object => {
        if (!object.isMesh) return;
        const { attributes, index } = object.geometry;
        if (index) buffers.add(index.array.buffer);
        for (const attr of Object.values(attributes)) buffers.add(attr.array.buffer);
      });
      const bytes = [...buffers].reduce((sum, buffer) => sum + buffer.byteLength, 0);
      assert.ok(bytes < 3_600_000, `${profile}: ${bytes} bytes`);
    } finally {
      model.dispose();
    }
  }
});
