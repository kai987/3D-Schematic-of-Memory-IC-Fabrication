import { BufferAttribute, BufferGeometry } from 'three';

/** Index the factory's triangle lists once, before instancing, batching or export. */
export function indexGeometry(geometry: BufferGeometry): void {
  if (geometry.index || Object.keys(geometry.morphAttributes).length) return;
  const attributes = Object.entries(geometry.attributes);
  const count = geometry.getAttribute('position').count;
  if (!count || !attributes.every(([, attr]) => attr instanceof BufferAttribute
    && attr.array instanceof Float32Array && attr.count === count)) return;

  // Compare all attribute bits, including normals and UVs at hard edges and seams.
  // Hash collisions probe the next slot, never weld a different vertex.
  const streams = attributes.map(([, attr]) => ({
    bits: new Uint32Array(attr.array.buffer, attr.array.byteOffset, attr.array.length),
    size: attr.itemSize,
  }));
  const slots = new Int32Array(2 ** Math.ceil(Math.log2(count * 2))).fill(-1);
  const mask = slots.length - 1;
  const indices = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
  let unique = 0;
  function equal(a: number, b: number) {
    for (const { bits, size } of streams) {
      for (let k = 0; k < size; k++) {
        if (bits[a * size + k] !== bits[b * size + k]) return false;
      }
    }
    return true;
  }
  for (let i = 0; i < count; i++) {
    let hash = 2166136261;
    for (const { bits, size } of streams) {
      for (let k = 0; k < size; k++) hash = Math.imul(hash ^ bits[i * size + k], 16777619);
    }
    let slot = (hash ^ (hash >>> 16)) & mask;
    while (slots[slot] !== -1 && !equal(slots[slot], i)) slot = (slot + 1) & mask;
    if (slots[slot] === -1) {
      // The compact prefix never overwrites an unread vertex.
      for (const { bits, size } of streams) {
        bits.copyWithin(unique * size, i * size, (i + 1) * size);
      }
      slots[slot] = unique++;
    }
    indices[i] = slots[slot];
  }
  for (const [name, attr] of attributes) {
    const array = attr.array.slice(0, unique * attr.itemSize);
    geometry.setAttribute(name, new BufferAttribute(array, attr.itemSize, attr.normalized));
  }
  geometry.setIndex(new BufferAttribute(indices, 1));
}
