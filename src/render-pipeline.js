import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';

const TIERS = ['eco', 'balanced', 'high'];
const clampNumber = (value, min, max, fallback) =>
  Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
export const DEFAULT_SUN_DIRECTION = Object.freeze([-0.46, 0.81, 0.37]);

/** Pure quality-tier configuration for post-processing, shadows and exposure. */
export function renderPipelineConfig(tier = 'balanced', { mobile = false, reducedMotion = false } = {}) {
  const safeTier = TIERS.includes(tier) ? tier : 'balanced';
  const enabled = safeTier === 'high' && !mobile && !reducedMotion;
  return Object.freeze({
    tier: safeTier,
    enabled,
    exposure: safeTier === 'high' ? 1.08 : safeTier === 'balanced' ? 1.02 : 1,
    bloom: enabled
      ? Object.freeze({ strength: clampNumber(0.32, 0.25, 0.45, 0.32), radius: 0.4, threshold: 0.85 })
      : null,
    smaa: enabled,
    shadow: Object.freeze({
      mapSize: safeTier === 'high' ? 2048 : safeTier === 'balanced' ? 1024 : 512,
      extent: safeTier === 'high' ? 60 : safeTier === 'balanced' ? 35 : 20,
      far: safeTier === 'high' ? 200 : safeTier === 'balanced' ? 120 : 80,
      bias: -0.0002,
      normalBias: safeTier === 'high' ? 0.02 : 0.03
    })
  });
}

/** Symmetric orthographic shadow bounds centred on the followed focus. */
export function shadowCameraBounds(extent = 60, far = 200) {
  const e = clampNumber(extent, 4, 250, 60);
  const f = clampNumber(far, e + 10, 1200, 200);
  return { left: -e, right: e, top: e, bottom: -e, near: 1, far: f };
}

function normalizedDirection(direction) {
  const source = Array.isArray(direction) ? direction : [direction?.x, direction?.y, direction?.z];
  const x = Number.isFinite(source[0]) ? source[0] : DEFAULT_SUN_DIRECTION[0];
  const y = Number.isFinite(source[1]) ? source[1] : DEFAULT_SUN_DIRECTION[1];
  const z = Number.isFinite(source[2]) ? source[2] : DEFAULT_SUN_DIRECTION[2];
  const length = Math.hypot(x, y, z);
  if (!Number.isFinite(length) || length < 1e-5) return [...DEFAULT_SUN_DIRECTION];
  return [x / length, y / length, z / length];
}

/** Re-centres a directional light and its shadow frustum on the followed object. */
export function followShadowLight(light, focus, direction = DEFAULT_SUN_DIRECTION, distance = 160) {
  if (!light?.position || !light?.target?.position) return false;
  const fx = Number.isFinite(focus?.x) ? focus.x : 0;
  const fy = Number.isFinite(focus?.y) ? focus.y : 0;
  const fz = Number.isFinite(focus?.z) ? focus.z : 0;
  const [dx, dy, dz] = normalizedDirection(direction);
  const d = clampNumber(distance, 10, 600, 160);
  light.target.position.set(fx, fy, fz);
  light.position.set(fx + dx * d, fy + dy * d, fz + dz * d);
  light.target.updateMatrixWorld?.();
  light.updateMatrixWorld?.();
  return true;
}

/** Sky dome gradient palette for day/night and weather states. */
export function skyPalette(nightMode = false, weather = 'clear') {
  const night = Boolean(nightMode);
  if (weather === 'rain') {
    return night ? { top: 0x050a12, horizon: 0x1a2633 } : { top: 0x51606e, horizon: 0x9aa6b0 };
  }
  if (weather === 'fog') {
    return night ? { top: 0x08101c, horizon: 0x1d2836 } : { top: 0x74808c, horizon: 0xc0c8d0 };
  }
  return night ? { top: 0x040a18, horizon: 0x0d1c33 } : { top: 0x3b7fc4, horizon: 0xcfe2ef };
}

/** Gradient sky dome mesh; follows the camera and exposes setPalette(). */
export function createSkyDome() {
  const geometry = new THREE.SphereGeometry(1400, 32, 16);
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      topColor: { value: new THREE.Color(0x3b7fc4) },
      horizonColor: { value: new THREE.Color(0xcfe2ef) },
      offset: { value: 120 },
      exponent: { value: 0.7 }
    },
    vertexShader: `
      varying vec3 vWorldPosition;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPosition = worldPosition.xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 horizonColor;
      uniform float offset;
      uniform float exponent;
      varying vec3 vWorldPosition;
      void main() {
        float h = normalize(vWorldPosition + vec3(0.0, offset, 0.0)).y;
        gl_FragColor = vec4(mix(horizonColor, topColor, pow(max(h, 0.0), exponent)), 1.0);
      }`
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'sky-dome';
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  mesh.userData.setPalette = palette => {
    material.uniforms.topColor.value.set(palette?.top ?? 0x3b7fc4);
    material.uniforms.horizonColor.value.set(palette?.horizon ?? 0xcfe2ef);
  };
  mesh.userData.dispose = () => { geometry.dispose(); material.dispose(); };
  return mesh;
}

function defaultComposerFactory({ renderer, scene, camera, config, width, height }) {
  const composer = new EffectComposer(renderer);
  const passes = [];
  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);
  passes.push(renderPass);
  if (config.bloom) {
    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      config.bloom.strength,
      config.bloom.radius,
      config.bloom.threshold
    );
    composer.addPass(bloomPass);
    passes.push(bloomPass);
  }
  if (config.smaa) {
    const smaaPass = new SMAAPass(Math.max(1, width), Math.max(1, height));
    composer.addPass(smaaPass);
    passes.push(smaaPass);
  }
  const outputPass = new OutputPass();
  composer.addPass(outputPass);
  passes.push(outputPass);
  return { composer, passes };
}

/** Bounded post-processing pipeline: EffectComposer on high tier, direct render elsewhere. */
export class RenderPipeline {
  constructor({ renderer, scene, camera, tier = 'balanced', mobile = false, reducedMotion = false, width = 1, height = 1, pixelRatio = 1, composerFactory = defaultComposerFactory } = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.composerFactory = composerFactory;
    this.mobile = Boolean(mobile);
    this.reducedMotion = Boolean(reducedMotion);
    this.width = Math.max(1, Math.floor(Number.isFinite(width) ? width : 1));
    this.height = Math.max(1, Math.floor(Number.isFinite(height) ? height : 1));
    this.pixelRatio = clampNumber(pixelRatio, 0.5, 4, 1);
    this.composer = null;
    this.passes = [];
    this.config = renderPipelineConfig('balanced');
    this.fallbackReason = null;
    this.setTier(tier, { mobile: this.mobile, reducedMotion: this.reducedMotion });
  }

  get enabled() {
    return Boolean(this.config?.enabled && this.composer);
  }

  setTier(tier = 'balanced', { mobile = this.mobile, reducedMotion = this.reducedMotion, width = this.width, height = this.height, pixelRatio = this.pixelRatio } = {}) {
    this.mobile = Boolean(mobile);
    this.reducedMotion = Boolean(reducedMotion);
    this.width = Math.max(1, Math.floor(Number.isFinite(width) ? width : this.width));
    this.height = Math.max(1, Math.floor(Number.isFinite(height) ? height : this.height));
    this.pixelRatio = clampNumber(pixelRatio, 0.5, 4, this.pixelRatio);
    const previous = this.config;
    this.config = renderPipelineConfig(tier, { mobile: this.mobile, reducedMotion: this.reducedMotion });
    const stackChanged = !previous || previous.enabled !== this.config.enabled || previous.smaa !== this.config.smaa;
    if (!this.config.enabled) {
      this.teardown();
      return this.config;
    }
    if (!this.composer || stackChanged) {
      this.build();
    } else {
      this.applyPassConfig();
    }
    if (this.renderer?.toneMappingExposure !== undefined) this.renderer.toneMappingExposure = this.config.exposure;
    return this.config;
  }

  build() {
    this.teardown();
    try {
      const built = this.composerFactory({
        renderer: this.renderer,
        scene: this.scene,
        camera: this.camera,
        config: this.config,
        width: this.width,
        height: this.height
      });
      if (!built?.composer) throw new Error('Composer factory returned no composer');
      this.composer = built.composer;
      this.passes = Array.isArray(built.passes) ? built.passes : [];
      this.composer.setPixelRatio?.(this.pixelRatio);
      this.composer.setSize?.(this.width, this.height);
      this.fallbackReason = null;
    } catch (error) {
      this.composer = null;
      this.passes = [];
      this.fallbackReason = error?.message ?? 'composer unavailable';
    }
  }

  applyPassConfig() {
    if (!this.config?.bloom) return;
    for (const pass of this.passes) {
      if (pass?.strength !== undefined) pass.strength = this.config.bloom.strength;
      if (pass?.radius !== undefined) pass.radius = this.config.bloom.radius;
      if (pass?.threshold !== undefined) pass.threshold = this.config.bloom.threshold;
    }
  }

  setSize(width, height, pixelRatio = this.pixelRatio) {
    this.width = Math.max(1, Math.floor(Number.isFinite(width) ? width : this.width));
    this.height = Math.max(1, Math.floor(Number.isFinite(height) ? height : this.height));
    this.pixelRatio = clampNumber(pixelRatio, 0.5, 4, this.pixelRatio);
    if (!this.composer) return;
    this.composer.setPixelRatio?.(this.pixelRatio);
    this.composer.setSize?.(this.width, this.height);
  }

  render(dt = 0) {
    if (this.enabled && typeof this.composer?.render === 'function') {
      this.composer.render(Math.max(0, Number.isFinite(dt) ? dt : 0));
      return true;
    }
    this.renderer?.render?.(this.scene, this.camera);
    return false;
  }

  teardown() {
    for (const pass of this.passes) {
      try { pass?.dispose?.(); } catch {}
    }
    this.passes = [];
    if (this.composer) {
      try { this.composer.dispose?.(); } catch {}
      this.composer = null;
    }
  }

  dispose() {
    this.teardown();
    this.config = renderPipelineConfig('eco');
  }
}
