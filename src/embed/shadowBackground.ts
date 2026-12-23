// Shadow Studio scene as a live background: no UI, just the processed photogram output of a
// saved scene (with its slow sway), cover-fitted and cropped into a canvas.
//
// Usage on a page:
//   <canvas data-shadow-bg data-crop="x y w h" data-sway="1" data-grain="0"></canvas>
//   <script type="module" src="shadow-bg.js"></script>
// data-crop is the visible region of the studio output in 0–1 output coordinates (top-left
// origin); the canvas cover-fits that region, keeping its centre.
import * as THREE from 'three';
import { FlowerSet, type SavedFlower } from '../studio/flowers';
import { DEFAULT_HALFTONE, DEFAULT_PARAMS, type HalftoneParams, type StudioParams } from '../studio/params';
import { ShadowPipeline, type Look, type StudioMode } from '../studio/pipeline';
import sceneFile from '../../scenes/thosewhopaintbreath-bg.json';

type SceneFile = {
  canvas?: { aspect: string; outputWidth: number };
  light?: [number, number, number];
  sway?: boolean;
  mode?: StudioMode;
  params?: Partial<StudioParams>;
  halftone?: Partial<HalftoneParams>;
  flowers?: SavedFlower[];
};

// Same canvas geometry as the studio (src/studio/main.ts).
const ASPECTS: Record<string, number> = { '16:10': 16 / 10, '3:2': 3 / 2, '4:3': 4 / 3, '1:1': 1, '4:5': 4 / 5, '2:3': 2 / 3, '1512:713': 1512 / 713 }; // 1512:713 = the Those Who Paint Breath hero
const WALL_CENTER = new THREE.Vector3(0, 1.15, -0.9);
const WALL_HEIGHT = 1.62;
const MAX_TARGET = 4096; // longest side of the full-output render target

export function mountShadowBackground(canvas: HTMLCanvasElement, file: SceneFile = sceneFile as unknown as SceneFile) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.autoClear = false;

  const params: StudioParams = { ...DEFAULT_PARAMS, ...pick(file.params, DEFAULT_PARAMS) };
  // data-grain overrides the scene's film grain (0 = none); the grain is drawn in output pixels,
  // so it gets coarse when the crop zooms in.
  if (canvas.dataset.grain !== undefined) params.grain = Number(canvas.dataset.grain) || 0;
  const halftone: HalftoneParams = { ...DEFAULT_HALFTONE, ...pick(file.halftone, DEFAULT_HALFTONE) };
  const look: Look = { mode: file.mode ?? 'Photogram', photo: params, halftone };
  const lightPos = new THREE.Vector3(...(file.light ?? [0.42, 1.05, 1.45]));
  const sway = file.sway ?? true;

  const scene = new THREE.Scene();
  const set = new FlowerSet(scene);
  set.load(file.flowers ?? []);
  // data-sway: multiplies the flowers' sway amplitude (1 = as in the studio).
  const swayGain = Number(canvas.dataset.sway ?? 1) || 1;
  scene.traverse((o) => { if (o.userData.tick) o.userData.swayGain = swayGain; });

  const aspect = ASPECTS[file.canvas?.aspect ?? '16:10'] ?? 1.6;
  const wallH = aspect >= 1 ? Math.min(WALL_HEIGHT, 2.7 / aspect) : WALL_HEIGHT;
  const baseW = file.canvas?.outputWidth ?? 1600;
  const pipeline = new ShadowPipeline(renderer);
  pipeline.setCanvas({ center: WALL_CENTER.clone(), width: wallH * aspect, height: wallH }, new THREE.Vector2(baseW, Math.round(baseW / aspect)));

  // Crop region of the output (top-left origin), cover-fitted to the canvas.
  const crop = (canvas.dataset.crop ?? '0 0 1 1').split(/[\s,]+/).map(Number);
  const [cx0, cy0, cw0, ch0] = crop.length === 4 && crop.every(Number.isFinite) ? crop : [0, 0, 1, 1];

  const outMat = new THREE.ShaderMaterial({
    uniforms: { tOut: { value: null }, uvOffset: { value: new THREE.Vector2() }, uvScale: { value: new THREE.Vector2(1, 1) } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: `uniform sampler2D tOut; uniform vec2 uvOffset, uvScale; varying vec2 vUv;
      void main(){ gl_FragColor = texture2D(tOut, uvOffset + vUv * uvScale); }`,
    depthTest: false,
    depthWrite: false,
  });
  const quadScene = new THREE.Scene();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), outMat);
  quad.frustumCulled = false;
  quadScene.add(quad);
  const quadCam = new THREE.Camera();

  let out: THREE.WebGLRenderTarget | null = null;
  let mask: THREE.WebGLRenderTarget | null = null;

  function layout() {
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    renderer.setSize(w, h, false);
    // Cover-fit the crop region (in output pixels) to the canvas, keeping its centre.
    const outA = aspect;
    const regionA = (cw0 * outA) / ch0, viewA = w / h;
    let cw = cw0, ch = ch0;
    if (viewA > regionA) ch = (cw0 * outA) / viewA; // canvas wider: trim top/bottom
    else cw = (ch0 * viewA) / outA;                 // canvas taller: trim the sides
    const cx = cx0 + (cw0 - cw) / 2, cy = cy0 + (ch0 - ch) / 2;
    outMat.uniforms.uvOffset.value.set(cx, 1 - cy - ch); // texture origin is bottom-left
    outMat.uniforms.uvScale.value.set(cw, ch);
    // Render the whole output large enough that the cropped part is sharp on this screen.
    const dpr = renderer.getPixelRatio();
    let tw = (w * dpr) / cw, th = tw / outA;
    const k = Math.min(1, MAX_TARGET / Math.max(tw, th));
    tw = Math.round(tw * k); th = Math.round(th * k);
    if (!out || out.width !== tw || out.height !== th) {
      out?.dispose(); mask?.dispose();
      const opts = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
      out = new THREE.WebGLRenderTarget(tw, th, { ...opts, type: THREE.UnsignedByteType });
      mask = new THREE.WebGLRenderTarget(tw, th, { ...opts, type: THREE.HalfFloatType });
      outMat.uniforms.tOut.value = out.texture;
    }
  }

  let resizeTimer = 0;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = window.setTimeout(layout, 120); });
  layout();

  const timer = new THREE.Timer();
  let elapsed = 0;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  renderer.setAnimationLoop((t) => {
    timer.update(t);
    elapsed += Math.min(timer.getDelta(), 0.1);
    if (sway && !reduceMotion) set.tick(elapsed);
    pipeline.update(scene, lightPos, look, elapsed, out!, mask!);
    renderer.setRenderTarget(null);
    renderer.clear();
    renderer.render(quadScene, quadCam);
  });

  return { renderer, scene, pipeline, set };
}

function pick<T extends object>(saved: Partial<T> | undefined, defaults: T): Partial<T> {
  return Object.fromEntries(Object.entries(saved ?? {}).filter(([k]) => k in defaults)) as Partial<T>;
}

for (const el of document.querySelectorAll<HTMLCanvasElement>('canvas[data-shadow-bg]')) {
  const handle = mountShadowBackground(el);
  (window as unknown as Record<string, unknown>).__shadowBg = handle;
}
