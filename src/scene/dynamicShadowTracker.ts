import * as THREE from 'three';

export interface DynamicShadowTracker {
  /** Capture current caster state and report whether the cached shadow map is stale. */
  update: () => boolean;
  /** Use after context restoration or changes to lighting/static shadow geometry. */
  invalidate: () => void;
}

interface CasterState {
  object: THREE.Object3D;
  world: THREE.Matrix4;
  active: boolean;
  instance: THREE.InstancedMesh | null;
  instanceVersion: number;
  instanceCount: number;
}

function isVisible(object: THREE.Object3D): boolean {
  let ancestor: THREE.Object3D | null = object;
  while (ancestor) {
    if (!ancestor.visible) return false;
    ancestor = ancestor.parent;
  }
  return true;
}

/**
 * Tracks the fixed dynamic subtrees of a model, independently of the camera.
 * Recreate the tracker if those subtrees gain/remove renderable objects; use
 * invalidate for static geometry, lighting or material changes. update performs
 * no per-frame allocations and only requests one map update per changed state.
 */
export function createDynamicShadowTracker(roots: readonly THREE.Object3D[]): DynamicShadowTracker {
  const rootSet = new Set(roots);
  const trackedRoots = [...rootSet].filter(root => {
    let ancestor = root.parent;
    while (ancestor) {
      if (rootSet.has(ancestor)) return false;
      ancestor = ancestor.parent;
    }
    return true;
  });
  const states: CasterState[] = [];
  const visited = new Set<THREE.Object3D>();
  for (const root of trackedRoots) root.traverse(object => {
    if (visited.has(object)) return;
    visited.add(object);
    // Keep currently disabled renderables too, so enabling their castShadow
    // flag later invalidates the map. Groups themselves never render shadows.
    if (!(object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points)) return;
    const instance = object instanceof THREE.InstancedMesh ? object : null;
    states.push({
      object, world: new THREE.Matrix4(), active: false, instance,
      instanceVersion: instance?.instanceMatrix.version ?? -1,
      instanceCount: instance?.count ?? 0,
    });
  });
  let invalidated = true;

  return {
    update() {
      // This is called before renderer.render, which normally updates these
      // matrices. Include ancestors and descendants for nested payload/cables.
      for (const root of trackedRoots) root.updateWorldMatrix(true, true);
      let changed = invalidated;
      invalidated = false;
      for (const state of states) {
        const active = state.object.castShadow && isVisible(state.object);
        const version = state.instance?.instanceMatrix.version ?? -1;
        const count = state.instance?.count ?? 0;
        if (active !== state.active || (active && (
          !state.world.equals(state.object.matrixWorld)
          || version !== state.instanceVersion || count !== state.instanceCount
        ))) changed = true;
        // Snapshot every object, even after finding a change. Otherwise several
        // actors moving in one frame could trigger extra stale-map updates.
        state.world.copy(state.object.matrixWorld);
        state.active = active;
        state.instanceVersion = version;
        state.instanceCount = count;
      }
      return changed;
    },
    invalidate() { invalidated = true; },
  };
}
