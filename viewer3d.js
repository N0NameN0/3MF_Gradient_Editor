// Aperçu 3D (three.js) : l'objet est coloré couche par couche via une texture 1D.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const MAX_TEX = 8192;

export class Viewer3D {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setClearColor(0x101215);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 5000);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;

    this.texData = new Uint8Array(MAX_TEX * 4);
    this.tex = new THREE.DataTexture(this.texData, MAX_TEX, 1, THREE.RGBAFormat);
    this.tex.magFilter = THREE.NearestFilter;
    this.tex.minFilter = THREE.NearestFilter;
    this.tex.needsUpdate = true;

    this.uniforms = {
      uLayers: { value: this.tex },
      uCount: { value: 1 },
      uH0: { value: 0.2 },
      uH: { value: 0.2 },
      uZMin: { value: 0 },
      uLight: { value: new THREE.Vector3(0.4, -0.6, 0.8).normalize() },
      uLight2: { value: new THREE.Vector3(-0.5, 0.7, 0.3).normalize() },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */`
        varying float vZ;
        varying vec3 vN;
        void main() {
          vZ = position.z;
          vN = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */`
        uniform sampler2D uLayers;
        uniform float uCount, uH0, uH, uZMin;
        uniform vec3 uLight, uLight2;
        varying float vZ;
        varying vec3 vN;
        void main() {
          float z = vZ - uZMin;
          float idx = z < uH0 ? 0.0 : 1.0 + floor((z - uH0) / uH + 1e-4);
          idx = clamp(idx, 0.0, uCount - 1.0);
          vec3 c = texelFetch(uLayers, ivec2(int(idx), 0), 0).rgb;
          vec3 n = normalize(vN);
          if (!gl_FrontFacing) n = -n;
          float d = 0.45 + 0.45 * max(dot(n, uLight), 0.0) + 0.2 * max(dot(n, uLight2), 0.0);
          // léger relief de couche
          float f = fract(z < uH0 ? z / uH0 : (z - uH0) / uH);
          d *= 0.94 + 0.06 * smoothstep(0.0, 0.25, f) * smoothstep(1.0, 0.75, f);
          gl_FragColor = vec4(c * d, 1.0);
        }`,
      side: THREE.DoubleSide,
    });

    const grid = new THREE.GridHelper(400, 40, 0x3a414d, 0x262b33);
    grid.rotation.x = Math.PI / 2;
    this.grid = grid;
    this.scene.add(grid);

    this.mesh = null;
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.resize();
    const loop = () => {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      requestAnimationFrame(loop);
    };
    loop();
  }

  resize() {
    const w = this.container.clientWidth || 300;
    const h = this.container.clientHeight || 300;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = w + 'px';
    this.renderer.domElement.style.height = h + 'px';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** mesh = {positions, indices, zMin, zMax} en coordonnées plateau */
  setMesh(m) {
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
    }
    if (!m || !m.positions.length) { this.mesh = null; return; }
    // centre en XY, base à z = 0
    let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
    const P = m.positions;
    for (let i = 0; i < P.length; i += 3) {
      if (P[i] < xmin) xmin = P[i]; if (P[i] > xmax) xmax = P[i];
      if (P[i + 1] < ymin) ymin = P[i + 1]; if (P[i + 1] > ymax) ymax = P[i + 1];
    }
    const cx = (xmin + xmax) / 2, cy = (ymin + ymax) / 2;
    const pos = new Float32Array(P.length);
    for (let i = 0; i < P.length; i += 3) {
      pos[i] = P[i] - cx; pos[i + 1] = P[i + 1] - cy; pos[i + 2] = P[i + 2] - m.zMin;
    }
    // non indexé pour des normales de facette nettes
    const g0 = new THREE.BufferGeometry();
    g0.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g0.setIndex(m.indices);
    const g = g0.toNonIndexed();
    g0.dispose();
    g.computeVertexNormals();
    this.mesh = new THREE.Mesh(g, this.material);
    this.scene.add(this.mesh);
    this.uniforms.uZMin.value = 0;

    const sx = xmax - xmin, sy = ymax - ymin, sz = m.zMax - m.zMin;
    const r = Math.max(sx, sy, sz) * 0.5 || 10;
    this.controls.target.set(0, 0, sz / 2);
    this.camera.position.set(r * 2.6, -r * 4.2, sz / 2 + r * 2.4);
    this.camera.near = r / 100;
    this.camera.far = r * 100;
    this.camera.updateProjectionMatrix();
    const gs = Math.ceil(Math.max(sx, sy) * 1.6 / 10) * 10 || 100;
    this.grid.scale.setScalar(gs / 400);
  }

  /** colors = tableau de [r,g,b] (0..255) par couche */
  setLayers(colors, h0, h) {
    const n = Math.min(colors.length, MAX_TEX);
    for (let i = 0; i < n; i++) {
      const c = colors[i];
      this.texData[i * 4] = c[0]; this.texData[i * 4 + 1] = c[1]; this.texData[i * 4 + 2] = c[2]; this.texData[i * 4 + 3] = 255;
    }
    this.tex.needsUpdate = true;
    this.uniforms.uCount.value = Math.max(1, n);
    this.uniforms.uH0.value = h0;
    this.uniforms.uH.value = h;
  }
}
