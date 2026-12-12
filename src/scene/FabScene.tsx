import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { RefObject } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildFab, STATION_POSITIONS } from './buildFab';
import type { SimulationSnapshot } from '../hooks/useSimulation';
import { useI18n } from '../i18n/LocaleContext';
import type { Locale, Theme } from '../i18n/types';
import { getTransportContent } from '../data/transport';
import type { TransportItemId } from '../data/transport';
import { createDemandLoop } from '../lib/demandLoop';
import { createSceneLabels } from './sceneLabels';
import { createContextRecovery } from '../lib/contextRecovery';
import { exportFabGLB } from './exportFab';
import { createEnvironment } from './createEnvironment';
import { createDynamicShadowTracker } from './dynamicShadowTracker';
import { fitOverview } from './fitOverview';
import type { ModelProfile } from '../data/modelProfiles';

export type SceneView = 'all' | 'fab' | 'probe';
export interface FabSceneHandle { reset: () => void; focus: (stage: number) => void; exportGLB: () => Promise<void> }
interface Props { stage: number; playing: boolean; playbackPosition: number; showLabels: boolean; view: SceneView; theme: Theme; transport: TransportItemId | null; snapshot: RefObject<SimulationSnapshot>; onSelect: (id: number) => void; onSelectTransport: (id: TransportItemId) => void; onAvailabilityChange: (available: boolean) => void }

interface SceneRuntime {
  camera: THREE.OrthographicCamera;
  controls: OrbitControls;
  model: ReturnType<typeof buildFab>;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  hemisphere: THREE.HemisphereLight;
  sun: THREE.DirectionalLight;
  fill: THREE.DirectionalLight;
  floorMaterial: THREE.MeshStandardMaterial | null;
  desiredTarget: THREE.Vector3;
  desiredCamera: THREE.Vector3;
  desiredZoom: number;
  transitioning: boolean;
  invalidate: () => void;
  labels: ReturnType<typeof createSceneLabels>;
  retryRecovery: () => void;
}

const exportNames: Record<ModelProfile, Record<Locale, string>> = {
  micron: {
    ja: '東広島Fab15_ウェーハ製造工程_公開資料模式モデル.glb',
    en: 'Higashihiroshima_Fab15_Wafer_Fabrication_Public_Information_Model.glb',
    zh: '东广岛Fab15_晶圆制造工程_公开资料示意模型.glb',
  },
  kioxia: {
    ja: 'キオクシア四日市_3D-NAND製造工程_公開資料模式モデル.glb',
    en: 'KIOXIA_Yokkaichi_3D-NAND_Public_Information_Model.glb',
    zh: '凯侠四日市_3D-NAND制造工艺_公开资料示意模型.glb',
  },
};

const modelMetadata: Record<Locale, { purpose: string; representation: string; numberMeaning: string }> = {
  ja: { purpose: '公開資料に基づく工程分類の学習用モデル', representation: '装置外観・寸法・配置は模式表現', numberMeaning: '工程IDは分類番号であり、実際の製造順序を示さない' },
  en: { purpose: 'Learning model of process categories based on public information', representation: 'Equipment appearance, dimensions and arrangement are schematic', numberMeaning: 'Process IDs identify categories, not the actual manufacturing order' },
  zh: { purpose: '基于公开资料的工艺分类学习模型', representation: '设备外观、尺寸与布置均为示意表达', numberMeaning: '工程 ID 是分类编号，不代表实际制造顺序' },
};

function localizeModel(group: THREE.Group, stations: THREE.Group[], localized: ReturnType<typeof useI18n>) {
  const metadata = modelMetadata[localized.locale];
  const transportContent = getTransportContent(localized.locale, localized.profile);
  group.name = localized.modelTitle;
  Object.assign(group.userData, {
    title: localized.modelTitle, language: localized.locale, disclaimer: localized.disclaimer,
    scope: localized.scopeNote, scopeNote: localized.scopeNote, modelPurpose: metadata.purpose,
    representation: metadata.representation, classificationNumberMeaning: metadata.numberMeaning,
    modelType: 'public-information-schematic', sources: localized.sources,
    profile: localized.profile, memoryType: localized.profile === 'kioxia' ? '3D NAND' : 'DRAM',
    transportSystems: Object.values(transportContent.items),
    processes: localized.stages.map(s => ({
      id: s.id, title: s.title, equipment: s.equipment, description: s.description,
      evidenceStatus: s.evidenceStatus, evidenceLabel: localized.evidenceLabels[s.evidenceStatus],
      evidenceStatement: s.evidenceStatement, unconfirmed: s.unconfirmed, sourceIds: s.sourceIds,
    })),
  });
  stations.forEach((station, id) => {
    const s = localized.stages[id];
    station.name = `${String(id + 1).padStart(2, '0')} ${s.title}`;
    Object.assign(station.userData, {
      title: s.title, language: localized.locale, classification: s.title,
      modelPurpose: metadata.purpose, representation: metadata.representation,
      classificationNumberMeaning: metadata.numberMeaning,
      equipment: s.equipment, phase: s.phase, evidenceStatus: s.evidenceStatus,
      evidenceLabel: localized.evidenceLabels[s.evidenceStatus], evidenceStatement: s.evidenceStatement,
      unconfirmed: s.unconfirmed, sourceIds: s.sourceIds,
    });
  });
  // Internal Japanese names are stable lookup keys for the hoist and its cables.
  for (const name of ['学習用クリーンルーム床・模式寸法', 'OHT搬送レール・模式配置', 'OHT・FOUP 搬送キャリア']) {
    const object = group.getObjectByName(name);
    if (object) object.userData.representation = metadata.representation;
  }
  group.traverse(object => {
    const id = object.userData.transportItem as TransportItemId | undefined;
    if (id !== 'oht' && id !== 'foup') return;
    const item = transportContent.items[id];
    Object.assign(object.userData, { language: localized.locale, title: item.title, description: item.description, scopeNote: item.scopeNote, sourceIds: item.sourceIds });
  });
}

function applyTheme(r: SceneRuntime, theme: Theme) {
  const night = theme === 'night';
  r.renderer.setClearColor(night ? '#101b2a' : '#e9eff2');
  r.renderer.toneMappingExposure = night ? 0.94 : 0.98;
  r.scene.environmentIntensity = night ? 0.5 : 1;
  r.hemisphere.color.set(night ? 0x9cbee5 : 0xe5f5ff);
  r.hemisphere.groundColor.set(night ? 0x172638 : 0x70848d);
  r.hemisphere.intensity = night ? 1.05 : 1.6;
  r.sun.color.set(night ? 0xd9e9ff : 0xffffff);
  r.sun.intensity = night ? 2.05 : 2.6;
  r.fill.color.set(night ? 0x87c9e4 : 0xd0e9f3);
  r.fill.intensity = night ? 1.4 : 1.2;
  if (r.floorMaterial) {
    r.floorMaterial.color.set(night ? '#334b62' : '#d8e5eb');
    r.floorMaterial.roughness = night ? 0.58 : 0.33;
  }
  r.model.highlights.forEach(highlight => {
    (highlight.material as THREE.MeshBasicMaterial).color.set(night ? '#45dae0' : '#00afbc');
  });
}

const FabScene = forwardRef<FabSceneHandle, Props>(function FabScene({ stage, playing, playbackPosition, showLabels, view, theme, transport, snapshot, onSelect, onSelectTransport, onAvailabilityChange }, ref) {
  const localized = useI18n();
  const { locale, profile, stages, text } = localized;
  const transportContent = getTransportContent(locale, profile);
  const liveI18n = useRef(localized);
  liveI18n.current = localized;
  const liveTheme = useRef(theme);
  liveTheme.current = theme;
  const host = useRef<HTMLDivElement>(null);
  const labels = useRef<(HTMLButtonElement | null)[]>([]);
  const transportLabels = useRef<Record<TransportItemId, HTMLButtonElement | null>>({ oht: null, foup: null });
  const transportPaths = useRef<Record<TransportItemId, SVGPathElement | null>>({ oht: null, foup: null });
  const transportDots = useRef<Record<TransportItemId, SVGCircleElement | null>>({ oht: null, foup: null });
  const selection = useRef(onSelect);
  selection.current = onSelect;
  const transportSelection = useRef(onSelectTransport);
  transportSelection.current = onSelectTransport;
  const availability = useRef(onAvailabilityChange);
  availability.current = onAvailabilityChange;
  const liveStage = useRef(stage);
  liveStage.current = stage;
  const liveLabels = useRef(showLabels);
  liveLabels.current = showLabels;
  const liveView = useRef(view);
  liveView.current = view;
  const runtime = useRef<SceneRuntime | null>(null);
  const savedView = useRef<{ position: THREE.Vector3; target: THREE.Vector3; zoom: number } | null>(null);
  const appliedView = useRef<SceneView | null>(null);
  const [error, setError] = useState<'webglError' | 'contextLost' | null>(null);
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const retryScene = () => {
    if (runtime.current) runtime.current.retryRecovery();
    else setAttempt(value => value + 1);
  };

  const moveCamera = (target: THREE.Vector3, zoom: number) => {
    const r = runtime.current;
    if (!r) return;
    r.desiredTarget.copy(target);
    r.desiredCamera.copy(target).add(new THREE.Vector3(10, 23, 32));
    r.desiredZoom = zoom;
    r.transitioning = true;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      r.controls.target.copy(r.desiredTarget);
      r.camera.position.copy(r.desiredCamera);
      r.camera.zoom = zoom;
      r.camera.updateProjectionMatrix();
      r.transitioning = false;
    }
    r.invalidate();
  };

  useImperativeHandle(ref, () => ({
    reset: () => moveCamera(new THREE.Vector3(0, 1.1, 0), 1),
    focus: id => moveCamera(new THREE.Vector3(...STATION_POSITIONS[id]).add(new THREE.Vector3(0, 1, 0)), 2.8),
    exportGLB: async () => {
      const r = runtime.current;
      if (!r) throw new Error(liveI18n.current.text.scene.exportLoading);
      const localized = liveI18n.current;
      let result: ArrayBuffer;
      try {
        result = await exportFabGLB(r.model, model => localizeModel(model.group, model.stations, localized));
      } catch {
        throw new Error(liveI18n.current.text.scene.exportFailed);
      }
      const url = URL.createObjectURL(new Blob([result], { type: 'model/gltf-binary' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = exportNames[localized.profile][localized.locale];
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    },
  }));

  useEffect(() => {
    const container = host.current!;
    setError(null);
    setReady(false);
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    } catch {
      setError('webglError');
      availability.current(false);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    // Cache the optional restore extension while the context is still valid.
    renderer.extensions.has('WEBGL_lose_context');
    renderer.setClearColor('#e9eff2');
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.98;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    renderer.domElement.setAttribute('aria-label', liveI18n.current.text.scene.canvasLabel);
    renderer.domElement.setAttribute('role', 'img');
    container.prepend(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-20, 20, 12, -12, 0.1, 200);
    camera.position.set(10, 24.1, 32);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 1.1, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.1;
    controls.minZoom = 0.65;
    controls.maxZoom = 5;
    controls.minPolarAngle = 0.25;
    controls.maxPolarAngle = Math.PI / 2.2;
    if (savedView.current) {
      camera.position.copy(savedView.current.position);
      controls.target.copy(savedView.current.target);
      camera.zoom = savedView.current.zoom;
      camera.updateProjectionMatrix();
    }
    controls.update();
    let environment: THREE.WebGLRenderTarget | null;
    try {
      environment = createEnvironment(renderer);
    } catch {
      controls.dispose(); renderer.dispose(); renderer.domElement.remove();
      setError('webglError'); availability.current(false);
      return;
    }
    scene.environment = environment.texture;
    const hemisphere = new THREE.HemisphereLight(0xe5f5ff, 0x70848d, 1.6);
    scene.add(hemisphere);
    const sun = new THREE.DirectionalLight(0xffffff, 2.6);
    sun.position.set(-10, 25, 16);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -24; sun.shadow.camera.right = 24;
    sun.shadow.camera.top = 20; sun.shadow.camera.bottom = -20;
    sun.shadow.normalBias = 0.05;
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xd0e9f3, 1.2);
    fill.position.set(20, 12, -8);
    scene.add(fill);
    const model = buildFab({ profile });
    localizeModel(model.group, model.stations, liveI18n.current);
    for (const part of model.movingParts) part.object.userData.baseX = part.object.position.x;
    const payload = model.carrier.getObjectByName('FOUP昇降部');
    const movingFoup = model.carrier.getObjectByName('FOUP容器');
    const cables = ['昇降ケーブル左', '昇降ケーブル右'].map(name => model.carrier.getObjectByName(name)).filter((object): object is THREE.Object3D => !!object);
    scene.add(model.group);
    const floor = model.group.getObjectByName('学習用クリーンルーム床・模式寸法');
    const floorMaterial = floor instanceof THREE.Mesh && floor.material instanceof THREE.MeshStandardMaterial ? floor.material : null;
    let demand: ReturnType<typeof createDemandLoop> | null = null;
    const invalidate = () => demand?.invalidate();
    const sceneLabels = createSceneLabels({
      processButtons: labels.current,
      transportButtons: transportLabels.current,
      transportPaths: transportPaths.current,
      transportDots: transportDots.current,
      anchors: model.labelAnchors,
      movingFoup,
    });
    runtime.current = { camera, controls, model, renderer, scene, hemisphere, sun, fill, floorMaterial, desiredTarget: controls.target.clone(), desiredCamera: camera.position.clone(), desiredZoom: 1, transitioning: false, invalidate, labels: sceneLabels, retryRecovery: () => {} };
    applyTheme(runtime.current, liveTheme.current);

    const resize = () => {
      const { width, height } = container.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;
      fitOverview(camera, width, height);
      renderer.setSize(width, height);
      sceneLabels.resize(width, height);
      invalidate();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let down = { x: 0, y: 0 };
    const pointerDown = (event: PointerEvent) => { down = { x: event.clientX, y: event.clientY }; };
    const pointerUp = (event: PointerEvent) => {
      if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects([...model.stations, model.rail, model.carrier], true)
        .filter(hit => hit.object.userData.role !== 'selection');
      if (!hits.length) return;
      let object: THREE.Object3D | null = hits[0].object;
      let stageId: number | undefined;
      // Only ancestors of the actual nearest hit count. A cabinet cannot inherit
      // a sibling FOUP's transport tag, while a FOUP inside a station wins over
      // the general process tag carried by its mesh children.
      while (object) {
        const item = object.userData.transportItem;
        if (item === 'oht' || item === 'foup') {
          transportSelection.current(item);
          return;
        }
        if (stageId === undefined && typeof object.userData.stage === 'number') stageId = object.userData.stage;
        object = object.parent;
      }
      if (stageId !== undefined) selection.current(stageId);
    };
    const cancelTransition = () => { if (runtime.current) runtime.current.transitioning = false; };
    controls.addEventListener('start', cancelTransition);
    controls.addEventListener('change', invalidate);
    renderer.domElement.addEventListener('pointerdown', pointerDown);
    renderer.domElement.addEventListener('pointerup', pointerUp);
    const diagnostics = new URLSearchParams(window.location.search).has('perf');
    let renderedFrames = 0;
    let shadowUpdates = 0;
    const dynamicShadows = createDynamicShadowTracker([model.carrier, ...model.movingParts.map(part => part.object)]);
    if (diagnostics) container.dataset.contextState = 'ready';
    const stationPoint = (id: number) => {
      const [x, , z] = STATION_POSITIONS[id];
      return new THREE.Vector3(x, 4.5, z > 0 ? 2 : -2);
    };
    const railPath = (from: number, to: number, t: number) => {
      const a = stationPoint(from), b = stationPoint(to);
      if (a.z === b.z) return a.lerp(b, t);
      // AMHS uses rail junction at left end, avoiding an impossible diagonal path.
      const junctionX = model.railPoints[0].x;
      const p1 = new THREE.Vector3(junctionX, a.y, a.z);
      const p2 = new THREE.Vector3(junctionX, b.y, b.z);
      const distances = [a.distanceTo(p1), p1.distanceTo(p2), p2.distanceTo(b)];
      let d = t * distances.reduce((sum, value) => sum + value, 0);
      if (d <= distances[0]) return a.lerp(p1, d / Math.max(distances[0], 0.001));
      d -= distances[0];
      if (d <= distances[1]) return p1.lerp(p2, d / distances[1]);
      return p2.lerp(b, (d - distances[1]) / Math.max(distances[2], 0.001));
    };
    const animate = () => {
      const r = runtime.current;
      if (!r) return false;
      const state = snapshot.current;
      if (r.transitioning) {
        controls.target.lerp(r.desiredTarget, 0.12);
        camera.position.lerp(r.desiredCamera, 0.12);
        camera.zoom = THREE.MathUtils.lerp(camera.zoom, r.desiredZoom, 0.12);
        camera.updateProjectionMatrix();
        if (camera.position.distanceTo(r.desiredCamera) < 0.03 && Math.abs(camera.zoom - r.desiredZoom) < 0.01) r.transitioning = false;
      }
      const cameraChanged = controls.update();
      model.highlights.forEach((mesh, id) => { mesh.visible = id === liveStage.current; });
      {
        const to = state.stage, from = state.previousStage;
        const p = railPath(from, to, state.transfer);
        // Trolley stays on the rail. Only its suspended payload descends.
        let dock = 0;
        if (state.transfer < 0.14) dock = 1 - state.transfer / 0.14;
        else if (state.transfer > 0.86) dock = (state.transfer - 0.86) / 0.14;
        model.carrier.position.copy(p);
        if (payload) {
          payload.position.y = THREE.MathUtils.lerp(-1.7, -3.2, dock);
          for (const cable of cables) {
            const bottomY = payload.position.y + cable.userData.attachmentOffsetY;
            cable.position.y = (cable.userData.topY + bottomY) / 2;
            cable.scale.y = (cable.userData.topY - bottomY) / cable.userData.baseLength;
          }
        }
      }
      let toolMoving = false;
      for (const part of model.movingParts) {
        if (part.stage !== state.stage || !state.playing || state.transfer < 1) continue;
        toolMoving = true;
        const t = state.time;
        if (part.kind === 'spin') part.object.rotation.y = t * 1.3;
        else if (part.kind === 'scan') part.object.position.x = (part.object.userData.baseX ?? 0) + Math.sin(t * 1.5) * 0.22;
        else part.object.rotation.y = Math.sin(t * 1.2) * 0.22;
      }
      // Keep cached shadows during camera/UI-only frames, but update them after
      // the trolley, suspended FOUP or processing tools actually move.
      if (dynamicShadows.update()) {
        renderer.shadowMap.needsUpdate = true;
        sun.shadow.needsUpdate = true;
        if (diagnostics) shadowUpdates++;
      }
      sceneLabels.update(camera, { visible: liveLabels.current, stage: liveStage.current, view: liveView.current });
      renderer.render(scene, camera);
      if (diagnostics) {
        container.dataset.renderFrames = String(++renderedFrames);
        container.dataset.renderCalls = String(renderer.info.render.calls);
        container.dataset.renderTriangles = String(renderer.info.render.triangles);
        container.dataset.labelMeasurements = String(sceneLabels.getMeasurementCount());
        container.dataset.shadowUpdates = String(shadowUpdates);
      }
      // The simulation clock continues during static processing. Its next
      // stage change wakes the demand loop for the next carrier transfer.
      return (state.playing && state.transfer < 1) || toolMoving || r.transitioning || cameraChanged;
    };
    demand = createDemandLoop({ requestFrame: requestAnimationFrame, cancelFrame: cancelAnimationFrame, render: animate });
    const releaseRenderTargets = () => {
      scene.environment = null;
      environment?.dispose();
      environment = null;
      sun.shadow.map?.dispose(); sun.shadow.map = null;
      sun.shadow.mapPass?.dispose(); sun.shadow.mapPass = null;
    };
    const recovery = createContextRecovery({
      canvas: renderer.domElement,
      onLost: () => {
        if (diagnostics) container.dataset.contextState = 'lost';
        demand?.setVisible(false);
        // Release handles while the old context is lost. WebKit rejects
        // attempts to delete them from the restored context.
        releaseRenderTargets();
        controls.enabled = false;
        setError('contextLost');
        availability.current(false);
      },
      rebuild: () => {
        if (diagnostics) container.dataset.contextState = 'recovering';
        // Render-target pixels (PMREM and cached shadows) were lost with the
        // context. Three recreates buffers, but these must be rendered again.
        if (environment) releaseRenderTargets();
        environment = createEnvironment(renderer);
        scene.environment = environment.texture;
        renderer.shadowMap.needsUpdate = true;
        sun.shadow.needsUpdate = true;
        dynamicShadows.invalidate();
        renderer.extensions.has('WEBGL_lose_context');
        if (runtime.current) applyTheme(runtime.current, liveTheme.current);
      },
      onRecovered: () => {
        if (diagnostics) container.dataset.contextState = 'ready';
        controls.enabled = true;
        setError(null);
        availability.current(true);
        demand?.setVisible(document.visibilityState !== 'hidden');
        invalidate();
      },
      onFailure: () => {
        if (diagnostics) container.dataset.contextState = 'lost';
        setError('contextLost');
      },
    });
    runtime.current.retryRecovery = () => {
      if (!renderer.getContext().isContextLost()) { void recovery.retry(); return; }
      if (renderer.extensions.has('WEBGL_lose_context')) renderer.forceContextRestore();
      else {
        savedView.current = { position: camera.position.clone(), target: controls.target.clone(), zoom: camera.zoom };
        setAttempt(value => value + 1);
      }
    };
    const visibilityChanged = () => demand?.setVisible(document.visibilityState !== 'hidden' && !recovery.isLost());
    const fontsChanged = () => { sceneLabels.invalidateMeasurements(); invalidate(); };
    document.addEventListener('visibilitychange', visibilityChanged);
    document.fonts?.addEventListener('loadingdone', fontsChanged);
    let disposed = false;
    document.fonts?.ready.then(() => { if (!disposed) fontsChanged(); });
    visibilityChanged();
    invalidate();
    setReady(true);
    savedView.current = null;
    availability.current(true);
    return () => {
      disposed = true;
      demand?.dispose();
      recovery.dispose();
      document.removeEventListener('visibilitychange', visibilityChanged);
      document.fonts?.removeEventListener('loadingdone', fontsChanged);
      controls.removeEventListener('start', cancelTransition);
      controls.removeEventListener('change', invalidate);
      renderer.domElement.removeEventListener('pointerdown', pointerDown);
      renderer.domElement.removeEventListener('pointerup', pointerUp);
      observer.disconnect();
      controls.dispose();
      model.dispose();
      releaseRenderTargets(); renderer.dispose();
      renderer.domElement.remove();
      runtime.current = null;
    };
  }, [snapshot, attempt, profile]);

  useEffect(() => {
    if (runtime.current) { applyTheme(runtime.current, theme); runtime.current.invalidate(); }
  }, [theme, ready]);

  useEffect(() => {
    const r = runtime.current;
    if (!r) return;
    localizeModel(r.model.group, r.model.stations, liveI18n.current);
    r.renderer.domElement.setAttribute('aria-label', liveI18n.current.text.scene.canvasLabel);
    r.labels.invalidateMeasurements();
    r.invalidate();
  }, [locale, ready]);

  useEffect(() => {
    runtime.current?.invalidate();
  }, [stage, playing, showLabels, transport, ready]);

  useEffect(() => {
    // Seeking within one process changes the carrier without changing stage.
    if (!playing) runtime.current?.invalidate();
  }, [playbackPosition, playing]);

  useEffect(() => {
    if (!ready || appliedView.current === view) return;
    appliedView.current = view;
    if (view === 'all') moveCamera(new THREE.Vector3(0, 1.1, 0), 1);
    else if (view === 'fab') moveCamera(new THREE.Vector3(-1.5, 1.1, 0), 1.15);
    else moveCamera(new THREE.Vector3(...STATION_POSITIONS[8]).add(new THREE.Vector3(0, 1, 0)), 2.4);
  }, [view, ready]);

  return <div className="scene-host" ref={host} data-ready={ready ? 'true' : 'false'}>
    {!ready && !error ? <div className="scene-loading">{text.scene.loading}</div> : null}
    {error ? <div className="scene-error" role="alert"><p>{text.scene[error]}</p><button onClick={retryScene}>{text.scene.retry}</button></div> : null}
    <div className="scene-labels" aria-label={text.scene.selectEquipment}>
      <svg className="transport-leaders" aria-hidden="true" focusable="false" width="100%" height="100%"
        style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
        {(['oht', 'foup'] as const).map(id => <g key={id} data-transport={id}>
          <path ref={element => { transportPaths.current[id] = element; }} fill="none" stroke="var(--transport-line, #ae8933)" strokeWidth="1.2" vectorEffect="non-scaling-stroke" style={{ display: 'none' }} />
          <circle ref={element => { transportDots.current[id] = element; }} r="2.4" fill="var(--transport-line, #ae8933)" style={{ display: 'none' }} />
        </g>)}
      </svg>
      <div className="transport-labels" aria-label={transportContent.selectionLabel}>
        {(['oht', 'foup'] as const).map(id => <button key={id}
          ref={element => { transportLabels.current[id] = element; }}
          onClick={() => transportSelection.current(id)}
          className={`machine-label transport-label ${transport === id ? 'selected' : ''}`}
          data-transport={id} aria-pressed={transport === id} aria-label={transportContent.items[id].title}
          style={{ display: 'none' }}>{transportContent.items[id].label}</button>)}
      </div>
      {stages.map(s => <button key={s.id} ref={element => { labels.current[s.id] = element; }}
        onClick={() => selection.current(s.id)} className={`machine-label ${s.id === stage ? 'selected' : ''}`}
        aria-label={`${s.id + 1}. ${s.title} · ${text.scene.equipment}`} aria-pressed={s.id === stage} style={{ display: 'none' }}>
        <span>{String(s.id + 1).padStart(2, '0')}</span>{s.shortTitle}
      </button>)}
    </div>
  </div>;
});

export default FabScene;
