import type { OrthographicCamera } from 'three';

/** The projected floor needs 33 units across including its margin.
 * Fit both axes without resetting a zoomed or panned view on resize. */
export function fitOverview(camera: OrthographicCamera, width: number, height: number) {
  const aspect = width / height;
  const span = Math.max(22, 33 / aspect);
  camera.left = -span * aspect / 2;
  camera.right = -camera.left;
  camera.top = span / 2;
  camera.bottom = -camera.top;
  camera.updateProjectionMatrix();
}
