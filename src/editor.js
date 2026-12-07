import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { computeAssetStats, disposeObject, exportAssetToGLTF } from './loaders.js';
import { normalizeSceneMaterialsToPBR } from './materials.js';
import { getMeshBVH, invalidateMeshBVH } from './spatialIndex.js';
import {
  snapshotGeometry,
  recomputeWeldedNormals,
  smoothBrushDab,
  paintColorBrushDab,
  floodSelectRegion,
  selectFacesByScreenLasso,
  sampleMeshColorHex,
} from './meshOps.js';

const BACKDROP_PRESETS = {
  studio: {
    bg: 0x14171f,
    gridCenter: 0x465066,
    gridLines: 0x242a36,
  },
  neutral: {
    bg: 0x3b4048,
    gridCenter: 0x626a78,
    gridLines: 0x4b525e,
  },
  light: {
    bg: 0xe6e9ef,
    gridCenter: 0x9aa3b2,
    gridLines: 0xc9cfd9,
  },
  midnight: {
    bg: 0x090b10,
    gridCenter: 0x28324a,
    gridLines: 0x151a26,
  },
};

const SURFACE_TOOLS = new Set([
  'brush-select',
  'lasso-select',
  'wand-select',
  'paint-brush',
  'smooth-brush',
  'eyedropper',
]);

export class AssetEditor {
  constructor(container, lassoCanvas, callbacks = {}) {
    this.container = container;
    this.lassoCanvas = lassoCanvas;
    this.lassoCtx = lassoCanvas?.getContext('2d') || null;
    this.callbacks = callbacks;

    this.clock = new THREE.Clock();
    this.raycaster = new THREE.Raycaster();

    this.cleanups = [];
    this.animations = [];
    this.mixer = null;
    this.activeAction = null;
    this.isPlaying = true;
    this.animSpeed = 1.0;

    this.selectedObject = null;
    // Tool modes: 'select' | 'translate' | 'rotate' | 'scale' | 'brush-select' | 'lasso-select' | 'wand-select' | 'paint-brush' | 'smooth-brush' | 'eyedropper'
    this.toolMode = 'select';
    this.previousToolBeforeEyedropper = 'select';
    this.transformSpace = 'world';
    this.snapEnabled = false;
    this.showSelectionOutline = true;
    this.showRegionHighlight = true;
    this.wireframe = false;

    // Region Selection & Brush State
    this.selectedFaceMask = null; // Uint8Array(triCount) on current selectedObject mesh
    this.selectedFaceCount = 0;

    this.brushRadiusRatio = 0.06; // fraction of modelRadius
    this.brushSubtract = false;
    this.lassoThroughMesh = true;

    this.wandMode = 'smart'; // 'smart' | 'color' | 'angle' | 'island'
    this.wandColorTolerance = 0.22;
    this.wandMaxAngle = 42;

    this.paintColorHex = '#ff6b6b';
    this.paintBlendMode = 'tint';
    this.paintStrength = 0.85;
    this.smoothBrushStrength = 0.45;
    this.preserveBordersOnSmooth = true;

    this.isGltfOrigin = true;
    this.modelRadius = 1.5;
    this.modelCenter = new THREE.Vector3(0, 0.5, 0);
    this.backdropKey = 'studio';

    this._dragTransformStart = null;
    this._wasGizmoDragging = false;
    this._activeSurfaceStroke = null;
    this._lassoPointsPx = [];
    this._lassoPointsNdc = [];

    this._initScene();
    this._initLights();
    this._initHelpers();
    this._initTransformControls();
    this._bindViewportInteractions();
    this._bindResize();
    this._animate();
  }

  _initScene() {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(BACKDROP_PRESETS.studio.bg);

    this.assetRoot = new THREE.Group();
    this.assetRoot.name = 'Scene';
    this.scene.add(this.assetRoot);

    this.camera = new THREE.PerspectiveCamera(45, width / height, 0.01, 2000);
    this.camera.position.set(2.8, 2.0, 3.2);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.container.appendChild(this.renderer.domElement);

    if (this.lassoCanvas) {
      this.lassoCanvas.width = width;
      this.lassoCanvas.height = height;
    }

    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.envRenderTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = 1.0;
    pmremGenerator.dispose();

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.screenSpacePanning = true;
    this.controls.minDistance = 0.02;
    this.controls.maxDistance = 1000;
    this.controls.target.set(0, 0.5, 0);
    this.controls.update();
  }

  _initLights() {
    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0x2a2f3d, 0.45);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
    this.keyLight.position.set(4, 7, 5);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.bias = -0.0005;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    this.rimLight = new THREE.DirectionalLight(0x9ec5ff, 0.5);
    this.rimLight.position.set(-5, 3, -4);
    this.scene.add(this.rimLight);
  }

  _initHelpers() {
    this.gridHelper = new THREE.GridHelper(
      12,
      24,
      BACKDROP_PRESETS.studio.gridCenter,
      BACKDROP_PRESETS.studio.gridLines
    );
    this.scene.add(this.gridHelper);

    this.axesHelper = new THREE.AxesHelper(1.5);
    this.axesHelper.visible = false;
    this.scene.add(this.axesHelper);

    const shadowGeo = new THREE.PlaneGeometry(24, 24);
    const shadowMat = new THREE.ShadowMaterial({ opacity: 0.22 });
    this.shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
    this.shadowPlane.rotation.x = -Math.PI / 2;
    this.shadowPlane.position.y = -0.001;
    this.shadowPlane.receiveShadow = true;
    this.scene.add(this.shadowPlane);

    this.boundsHelper = new THREE.BoxHelper(this.assetRoot, 0x475569);
    this.boundsHelper.visible = false;
    this.scene.add(this.boundsHelper);

    this.selectionBox = new THREE.BoxHelper(this.assetRoot, 0x4f8cff);
    this.selectionBox.visible = false;
    this.scene.add(this.selectionBox);

    // 1. Selected Region Highlight Overlay (shares vertex position buffer with selected mesh!)
    this.regionOverlayGeo = new THREE.BufferGeometry();
    this.regionOverlayMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.regionOverlayMesh = new THREE.Mesh(this.regionOverlayGeo, this.regionOverlayMat);
    this.regionOverlayMesh.visible = false;
    this.regionOverlayMesh.frustumCulled = false;
    this.regionOverlayMesh.renderOrder = 10;
    this.regionOverlayMesh.matrixAutoUpdate = false;
    this.regionOverlayMesh.userData.isEditorHelper = true;
    this.scene.add(this.regionOverlayMesh);

    // 2. Open Boundary Gaps Highlight Lines (visualizes holes/gaps in glowing amber-cyan)
    this.gapLinesGeo = new THREE.BufferGeometry();
    this.gapLinesMat = new THREE.LineBasicMaterial({
      color: 0xff9f1c,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    this.gapLinesHelper = new THREE.LineSegments(this.gapLinesGeo, this.gapLinesMat);
    this.gapLinesHelper.visible = false;
    this.gapLinesHelper.frustumCulled = false;
    this.gapLinesHelper.renderOrder = 15;
    this.gapLinesHelper.matrixAutoUpdate = false;
    this.gapLinesHelper.userData.isEditorHelper = true;
    this.scene.add(this.gapLinesHelper);

    // 3. 3D Surface Brush Ring Cursor
    const ringGeo = new THREE.RingGeometry(0.92, 1.0, 48);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x60a5fa,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      depthWrite: false,
    });
    this.brushCursor = new THREE.Mesh(ringGeo, ringMat);
    this.brushCursor.visible = false;
    this.brushCursor.renderOrder = 20;
    this.brushCursor.userData.isEditorHelper = true;
    this.scene.add(this.brushCursor);
  }

  _initTransformControls() {
    this.transformControls = new TransformControls(this.camera, this.renderer.domElement);
    this.transformControls.size = 0.85;
    this.transformControls.space = this.transformSpace;

    const helper = this.transformControls.getHelper();
    helper.userData.isEditorHelper = true;
    this.scene.add(helper);

    this.transformControls.addEventListener('dragging-changed', (event) => {
      const dragging = Boolean(event.value);
      this.controls.enabled = !dragging;

      if (dragging && this.selectedObject) {
        this._wasGizmoDragging = true;
        this._dragTransformStart = this.snapshotTransform(this.selectedObject);
      } else if (!dragging && this.selectedObject && this._dragTransformStart) {
        const after = this.snapshotTransform(this.selectedObject);
        const before = this._dragTransformStart;
        this._dragTransformStart = null;

        if (!this._transformsEqual(before, after)) {
          this.callbacks.onTransformCommitted?.(this.selectedObject, before, after);
        }
        setTimeout(() => {
          this._wasGizmoDragging = false;
        }, 30);
      }
    });

    this.transformControls.addEventListener('objectChange', () => {
      this._syncOverlayMatrices();
      if (this.selectionBox.visible) this.selectionBox.update();
      if (this.boundsHelper.visible) this.boundsHelper.update();
      if (this.selectedObject) {
        this.callbacks.onObjectTransformLive?.(this.selectedObject);
      }
    });
  }

  get worldBrushRadius() {
    return Math.max(this.modelRadius * this.brushRadiusRatio, 0.002);
  }

  _getNdcFromEvent(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
  }

  /**
   * Fast BVH-accelerated raycast against either a specific mesh or all visible meshes in assetRoot.
   */
  raycastSceneFast(ndc, targetMeshOnly = null) {
    this.raycaster.setFromCamera(ndc, this.camera);
    const worldRay = this.raycaster.ray;

    if (targetMeshOnly && targetMeshOnly.isMesh) {
      targetMeshOnly.updateMatrixWorld();
      return getMeshBVH(targetMeshOnly.geometry).raycastMesh(targetMeshOnly, worldRay);
    }

    let closestHit = null;
    this.assetRoot.traverse((node) => {
      if (!node.isMesh || !this._isNodeEffectivelyVisible(node)) return;
      node.updateMatrixWorld();
      const hit = getMeshBVH(node.geometry).raycastMesh(node, worldRay);
      if (hit && (!closestHit || hit.distance < closestHit.distance)) {
        closestHit = hit;
      }
    });
    return closestHit;
  }

  _bindViewportInteractions() {
    let downX = 0;
    let downY = 0;
    let downButton = -1;

    const dom = this.renderer.domElement;

    dom.addEventListener('pointerdown', (e) => {
      downX = e.clientX;
      downY = e.clientY;
      downButton = e.button;

      if (e.button !== 0) return;
      if (this._wasGizmoDragging || this.transformControls.dragging) return;

      const ndc = this._getNdcFromEvent(e);

      // 1. 2D Screen Lasso Selection Mode
      if (this.toolMode === 'lasso-select') {
        if (!this.selectedObject?.isMesh) {
          const hitAny = this.raycastSceneFast(ndc);
          if (hitAny) this.selectObject(hitAny.object);
        }
        if (this.selectedObject?.isMesh) {
          this.controls.enabled = false;
          const rect = dom.getBoundingClientRect();
          this._lassoPointsPx = [{ x: e.clientX - rect.left, y: e.clientY - rect.top }];
          this._lassoPointsNdc = [{ x: ndc.x, y: ndc.y }];
          this._activeSurfaceStroke = {
            type: 'lasso',
            subtract: e.altKey || this.brushSubtract,
            additive: e.shiftKey,
          };
          dom.setPointerCapture?.(e.pointerId);
        }
        return;
      }

      // 2. Surface Brush / Click Tools (orbit still works if clicking empty background!)
      if (SURFACE_TOOLS.has(this.toolMode)) {
        const hit = this.raycastSceneFast(ndc);
        if (!hit) {
          // Clicked empty space: allow OrbitControls to orbit smoothly!
          return;
        }

        if (hit.object !== this.selectedObject) {
          this.selectObject(hit.object);
        }

        const mesh = hit.object;
        this.ensureFaceMaskForMesh(mesh);

        if (this.toolMode === 'eyedropper') {
          const hex = sampleMeshColorHex(mesh, hit.faceIndex);
          this.paintColorHex = hex;
          this.callbacks.onColorSampled?.(hex);
          this.setToolMode(this.previousToolBeforeEyedropper || 'select');
          return;
        }

        if (this.toolMode === 'wand-select') {
          this.controls.enabled = false;
          const subtract = e.altKey || this.brushSubtract;
          if (subtract) {
            const tempMask = new Uint8Array(this.selectedFaceMask.length);
            floodSelectRegion(mesh.geometry, hit.faceIndex, tempMask, {
              mode: this.wandMode,
              colorTolerance: this.wandColorTolerance,
              maxAngleDeg: this.wandMaxAngle,
              additive: true,
            });
            for (let i = 0; i < tempMask.length; i++) {
              if (tempMask[i]) this.selectedFaceMask[i] = 0;
            }
          } else {
            floodSelectRegion(mesh.geometry, hit.faceIndex, this.selectedFaceMask, {
              mode: this.wandMode,
              colorTolerance: this.wandColorTolerance,
              maxAngleDeg: this.wandMaxAngle,
              additive: e.shiftKey || this._countSelectedFaces() > 0,
            });
          }
          this.updateRegionHighlight();
          setTimeout(() => {
            this.controls.enabled = true;
          }, 20);
          return;
        }

        // Continuous drag brushes: brush-select, paint-brush, smooth-brush
        this.controls.enabled = false;
        dom.setPointerCapture?.(e.pointerId);

        const beforeGeoSnap =
          this.toolMode === 'paint-brush' || this.toolMode === 'smooth-brush'
            ? snapshotGeometry(mesh.geometry)
            : null;
        const beforeMatClone =
          this.toolMode === 'paint-brush' && mesh.material && !Array.isArray(mesh.material)
            ? {
                materialRef: mesh.material,
                colorHex: mesh.material.color ? mesh.material.color.getHex() : 0xffffff,
                vertexColors: Boolean(mesh.material.vertexColors),
              }
            : null;

        this._activeSurfaceStroke = {
          type: this.toolMode,
          mesh,
          subtract: e.altKey || this.brushSubtract,
          beforeGeoSnap,
          beforeMatClone,
          modified: false,
        };

        this._applySurfaceBrushAtHit(hit, this._activeSurfaceStroke);
      }
    });

    dom.addEventListener('pointermove', (e) => {
      const ndc = this._getNdcFromEvent(e);

      // Handle active 2D Lasso drawing
      if (this._activeSurfaceStroke?.type === 'lasso') {
        const rect = dom.getBoundingClientRect();
        this._lassoPointsPx.push({ x: e.clientX - rect.left, y: e.clientY - rect.top });
        this._lassoPointsNdc.push({ x: ndc.x, y: ndc.y });
        this._drawLassoOverlay();
        return;
      }

      // Update 3D Brush Ring Cursor & active surface stroke
      const isBrushTool =
        this.toolMode === 'brush-select' ||
        this.toolMode === 'paint-brush' ||
        this.toolMode === 'smooth-brush';

      if (isBrushTool || this._activeSurfaceStroke) {
        const target = this._activeSurfaceStroke?.mesh || null;
        const hit = this.raycastSceneFast(ndc, target);

        if (hit && isBrushTool) {
          this._updateBrushCursor(hit);
        } else {
          this.brushCursor.visible = false;
        }

        if (this._activeSurfaceStroke && hit && hit.object === this._activeSurfaceStroke.mesh) {
          this._applySurfaceBrushAtHit(hit, this._activeSurfaceStroke);
        }
      } else {
        this.brushCursor.visible = false;
      }
    });

    const finishPointerUp = (e) => {
      if (this._activeSurfaceStroke) {
        const stroke = this._activeSurfaceStroke;
        this._activeSurfaceStroke = null;
        this.controls.enabled = true;
        dom.releasePointerCapture?.(e.pointerId);

        if (stroke.type === 'lasso') {
          this._clearLassoOverlay();
          if (this.selectedObject?.isMesh && this._lassoPointsNdc.length >= 3) {
            this.ensureFaceMaskForMesh(this.selectedObject);
            if (!stroke.additive && !stroke.subtract && this._countSelectedFaces() === 0) {
              this.selectedFaceMask.fill(0);
            }
            selectFacesByScreenLasso(
              this.selectedObject,
              this.camera,
              this._lassoPointsNdc,
              this.selectedFaceMask,
              {
                throughMesh: this.lassoThroughMesh,
                subtract: stroke.subtract,
              }
            );
            this.updateRegionHighlight();
          }
          this._lassoPointsPx = [];
          this._lassoPointsNdc = [];
          return;
        }

        if (stroke.type === 'brush-select') {
          this.updateRegionHighlight();
          return;
        }

        if (
          (stroke.type === 'paint-brush' || stroke.type === 'smooth-brush') &&
          stroke.modified
        ) {
          const mesh = stroke.mesh;
          if (stroke.type === 'smooth-brush') {
            mesh.geometry.computeBoundingBox();
            mesh.geometry.computeBoundingSphere();
            recomputeWeldedNormals(mesh.geometry);
            invalidateMeshBVH(mesh.geometry);
            this.refreshHelpers();
          }
          const afterGeoSnap = snapshotGeometry(mesh.geometry);
          const afterMatClone =
            mesh.material && !Array.isArray(mesh.material)
              ? {
                  materialRef: mesh.material,
                  colorHex: mesh.material.color ? mesh.material.color.getHex() : 0xffffff,
                  vertexColors: Boolean(mesh.material.vertexColors),
                }
              : null;

          this.callbacks.onMeshStrokeCommitted?.({
            mesh,
            label: stroke.type === 'paint-brush' ? 'Paint Color Stroke' : 'Smooth Brush Stroke',
            beforeGeoSnap: stroke.beforeGeoSnap,
            afterGeoSnap,
            beforeMatClone: stroke.beforeMatClone,
            afterMatClone,
          });
        }
        return;
      }

      // Standard click-to-select when in 'select' / gizmo modes
      if (downButton !== 0) return;
      if (SURFACE_TOOLS.has(this.toolMode)) return;
      if (this._wasGizmoDragging || this.transformControls.dragging) return;

      const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
      if (dist > 5) return;

      const ndc = this._getNdcFromEvent(e);
      const hit = this.raycastSceneFast(ndc);
      this.selectObject(hit ? hit.object : null);
    };

    dom.addEventListener('pointerup', finishPointerUp);
    dom.addEventListener('pointerleave', () => {
      this.brushCursor.visible = false;
    });
  }

  _updateBrushCursor(hit) {
    const r = this.worldBrushRadius;
    this.brushCursor.visible = true;
    this.brushCursor.scale.setScalar(r);
    this.brushCursor.position.copy(hit.point).addScaledVector(hit.worldNormal, r * 0.03);
    const targetPt = _tmpCursorTarget.copy(this.brushCursor.position).add(hit.worldNormal);
    this.brushCursor.lookAt(targetPt);

    if (this.toolMode === 'paint-brush') {
      this.brushCursor.material.color.set(this.paintColorHex);
    } else if (this.toolMode === 'smooth-brush') {
      this.brushCursor.material.color.setHex(0x34d399);
    } else {
      this.brushCursor.material.color.setHex(
        this.brushSubtract ? 0xf87171 : 0x38bdf8
      );
    }
  }

  _applySurfaceBrushAtHit(hit, stroke) {
    const mesh = stroke.mesh;
    const worldScale = mesh.getWorldScale(_tmpScaleVec);
    const avgScale = Math.max((worldScale.x + worldScale.y + worldScale.z) / 3, 1e-5);
    const localRadius = this.worldBrushRadius / avgScale;

    if (stroke.type === 'brush-select') {
      const bvh = getMeshBVH(mesh.geometry);
      const tris = bvh.queryTrianglesInSphere(
        hit.localPoint.x,
        hit.localPoint.y,
        hit.localPoint.z,
        localRadius
      );
      const val = stroke.subtract ? 0 : 1;
      let changed = false;
      for (let i = 0; i < tris.length; i++) {
        const t = tris[i];
        if (this.selectedFaceMask[t] !== val) {
          this.selectedFaceMask[t] = val;
          changed = true;
        }
      }
      if (changed) {
        this.updateRegionHighlight();
      }
    } else if (stroke.type === 'paint-brush') {
      const didPaint = paintColorBrushDab(
        mesh,
        hit.localPoint,
        localRadius,
        this.paintColorHex,
        this.paintStrength * 0.45,
        this.paintBlendMode,
        this.assetRoot
      );
      if (didPaint) stroke.modified = true;
    } else if (stroke.type === 'smooth-brush') {
      const didSmooth = smoothBrushDab(
        mesh.geometry,
        hit.localPoint,
        localRadius,
        this.smoothBrushStrength * 0.6,
        this.preserveBordersOnSmooth
      );
      if (didSmooth) stroke.modified = true;
    }
  }

  _drawLassoOverlay() {
    if (!this.lassoCtx || !this.lassoCanvas) return;
    const ctx = this.lassoCtx;
    ctx.clearRect(0, 0, this.lassoCanvas.width, this.lassoCanvas.height);
    if (this._lassoPointsPx.length < 2) return;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(this._lassoPointsPx[0].x, this._lassoPointsPx[0].y);
    for (let i = 1; i < this._lassoPointsPx.length; i++) {
      ctx.lineTo(this._lassoPointsPx[i].x, this._lassoPointsPx[i].y);
    }
    ctx.closePath();

    ctx.fillStyle = this.brushSubtract
      ? 'rgba(248, 113, 113, 0.16)'
      : 'rgba(56, 189, 248, 0.16)';
    ctx.fill();

    ctx.lineWidth = 1.75;
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = this.brushSubtract ? '#f87171' : '#38bdf8';
    ctx.stroke();
    ctx.restore();
  }

  _clearLassoOverlay() {
    if (!this.lassoCtx || !this.lassoCanvas) return;
    this.lassoCtx.clearRect(0, 0, this.lassoCanvas.width, this.lassoCanvas.height);
  }

  // ==========================
  // FACE REGION MASK & OVERLAY
  // ==========================
  ensureFaceMaskForMesh(mesh) {
    if (!mesh?.isMesh) {
      this.selectedFaceMask = null;
      this.selectedFaceCount = 0;
      return null;
    }
    const geo = mesh.geometry;
    const pos = geo.getAttribute('position');
    const triCount = geo.index
      ? Math.floor(geo.index.count / 3)
      : Math.floor((pos?.count || 0) / 3);

    if (!this.selectedFaceMask || this.selectedFaceMask.length !== triCount) {
      this.selectedFaceMask = new Uint8Array(triCount);
      this.selectedFaceCount = 0;
    }
    return this.selectedFaceMask;
  }

  _countSelectedFaces() {
    if (!this.selectedFaceMask) return 0;
    let c = 0;
    for (let i = 0; i < this.selectedFaceMask.length; i++) {
      if (this.selectedFaceMask[i]) c++;
    }
    this.selectedFaceCount = c;
    return c;
  }

  clearRegionSelection() {
    if (this.selectedFaceMask) {
      this.selectedFaceMask.fill(0);
    }
    this.selectedFaceCount = 0;
    this.updateRegionHighlight();
  }

  selectAllFaces() {
    if (!this.selectedObject?.isMesh) return;
    this.ensureFaceMaskForMesh(this.selectedObject);
    this.selectedFaceMask.fill(1);
    this.updateRegionHighlight();
  }

  invertFaceSelection() {
    if (!this.selectedObject?.isMesh) return;
    this.ensureFaceMaskForMesh(this.selectedObject);
    for (let i = 0; i < this.selectedFaceMask.length; i++) {
      this.selectedFaceMask[i] = this.selectedFaceMask[i] ? 0 : 1;
    }
    this.updateRegionHighlight();
  }

  updateRegionHighlight() {
    const mesh = this.selectedObject;
    if (!mesh?.isMesh || !this.selectedFaceMask) {
      this.regionOverlayMesh.visible = false;
      this.selectedFaceCount = 0;
      this.callbacks.onRegionSelectionChanged?.(0, 0);
      return;
    }

    const totalTris = this.selectedFaceMask.length;
    const selCount = this._countSelectedFaces();

    if (selCount === 0 || !this.showRegionHighlight) {
      this.regionOverlayMesh.visible = false;
      this.callbacks.onRegionSelectionChanged?.(selCount, totalTris);
      return;
    }

    const geo = mesh.geometry;
    const pos = geo.getAttribute('position');
    const srcIdx = geo.index ? geo.index.array : null;

    const IdxCtor = pos.count > 65535 ? Uint32Array : Uint16Array;
    const overlayIdx = new IdxCtor(selCount * 3);
    let w = 0;
    for (let t = 0; t < totalTris; t++) {
      if (!this.selectedFaceMask[t]) continue;
      overlayIdx[w++] = srcIdx ? srcIdx[t * 3] : t * 3;
      overlayIdx[w++] = srcIdx ? srcIdx[t * 3 + 1] : t * 3 + 1;
      overlayIdx[w++] = srcIdx ? srcIdx[t * 3 + 2] : t * 3 + 2;
    }

    this.regionOverlayGeo.setAttribute('position', pos);
    this.regionOverlayGeo.setIndex(new THREE.BufferAttribute(overlayIdx, 1));
    this._syncOverlayMatrices();
    this.regionOverlayMesh.visible = true;

    this.callbacks.onRegionSelectionChanged?.(selCount, totalTris);
  }

  setRegionHighlightVisible(visible) {
    this.showRegionHighlight = visible;
    this.updateRegionHighlight();
  }

  showGapHighlightLines(mesh, edgeSegments) {
    if (!mesh || !edgeSegments || edgeSegments.length === 0) {
      this.gapLinesHelper.visible = false;
      return;
    }
    this.gapLinesGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(edgeSegments, 3)
    );
    this.gapLinesGeo.computeBoundingSphere();
    mesh.updateMatrixWorld(true);
    this.gapLinesHelper.matrix.copy(mesh.matrixWorld);
    this.gapLinesHelper.visible = true;
  }

  hideGapHighlightLines() {
    this.gapLinesHelper.visible = false;
  }

  _syncOverlayMatrices() {
    if (this.selectedObject?.isMesh) {
      this.selectedObject.updateMatrixWorld();
      this.regionOverlayMesh.matrix.copy(this.selectedObject.matrixWorld);
      if (this.gapLinesHelper.visible) {
        this.gapLinesHelper.matrix.copy(this.selectedObject.matrixWorld);
      }
    }
  }

  _isNodeEffectivelyVisible(obj) {
    let cur = obj;
    while (cur) {
      if (!cur.visible) return false;
      cur = cur.parent;
    }
    return true;
  }

  _bindResize() {
    this._onResize = () => {
      const width = this.container.clientWidth || window.innerWidth;
      const height = this.container.clientHeight || window.innerHeight;
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(width, height);
      if (this.lassoCanvas) {
        this.lassoCanvas.width = width;
        this.lassoCanvas.height = height;
      }
    };
    window.addEventListener('resize', this._onResize);
  }

  _animate() {
    this._rafId = requestAnimationFrame(() => this._animate());
    const dt = this.clock.getDelta();

    if (this.mixer && this.isPlaying) {
      this.mixer.update(dt * this.animSpeed);
      if (this.selectionBox.visible) this.selectionBox.update();
      if (this.boundsHelper.visible) this.boundsHelper.update();
      this._syncOverlayMatrices();
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  snapshotTransform(obj) {
    return {
      position: obj.position.clone(),
      quaternion: obj.quaternion.clone(),
      scale: obj.scale.clone(),
    };
  }

  applyTransformSnapshot(obj, snap) {
    obj.position.copy(snap.position);
    obj.quaternion.copy(snap.quaternion);
    obj.scale.copy(snap.scale);
    obj.updateMatrixWorld(true);
    this.refreshHelpers();
  }

  _transformsEqual(a, b) {
    const eps = 1e-5;
    return (
      a.position.distanceToSquared(b.position) < eps &&
      a.scale.distanceToSquared(b.scale) < eps &&
      1 - Math.abs(a.quaternion.dot(b.quaternion)) < eps
    );
  }

  clearScene() {
    this.selectObject(null);
    this.hideGapHighlightLines();

    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer = null;
    }
    this.animations = [];
    this.activeAction = null;

    while (this.assetRoot.children.length > 0) {
      const child = this.assetRoot.children[0];
      this.assetRoot.remove(child);
      disposeObject(child);
    }

    this.cleanups.forEach((fn) => fn?.());
    this.cleanups = [];
  }

  _prepareImportedObject(object) {
    normalizeSceneMaterialsToPBR(object);
    object.traverse((child) => {
      if (child.isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    if (this.wireframe) {
      this._applyWireframeToSubtree(object, true);
    }
  }

  setModel(object, animations = [], cleanup = null, isGltfOrigin = true) {
    this.clearScene();
    if (cleanup) this.cleanups.push(cleanup);
    this.isGltfOrigin = isGltfOrigin;

    this._prepareImportedObject(object);
    this.assetRoot.add(object);
    this.assetRoot.updateMatrixWorld(true);

    this.animations = animations || [];
    if (this.animations.length > 0) {
      this.mixer = new THREE.AnimationMixer(this.assetRoot);
      this.playAnimation(0);
    }

    this._adaptSceneToBounds();
    this.setCameraPreset('iso');

    const firstMesh = this.findFirstMesh(this.assetRoot);
    this.selectObject(firstMesh || object);

    return this.getSceneSummary();
  }

  mergeModel(object, animations = [], cleanup = null) {
    if (cleanup) this.cleanups.push(cleanup);
    this._prepareImportedObject(object);
    this.assetRoot.add(object);
    this.assetRoot.updateMatrixWorld(true);

    if (animations && animations.length > 0) {
      this.animations.push(...animations);
      if (!this.mixer) {
        this.mixer = new THREE.AnimationMixer(this.assetRoot);
      }
    }

    this._adaptSceneToBounds();
    this.selectObject(this.findFirstMesh(object) || object);
    return this.getSceneSummary();
  }

  findFirstMesh(root) {
    let found = null;
    root.traverse((node) => {
      if (!found && node.isMesh) found = node;
    });
    return found;
  }

  getSceneSummary() {
    this.assetRoot.updateMatrixWorld(true);
    const stats = computeAssetStats(this.assetRoot);
    return {
      stats,
      animations: this.animations.map((clip, i) => clip.name || `Clip ${i + 1}`),
    };
  }

  _adaptSceneToBounds() {
    this.assetRoot.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.assetRoot);

    if (box.isEmpty()) {
      this.modelCenter.set(0, 0.5, 0);
      this.modelRadius = 1.5;
      return;
    }

    const sphere = new THREE.Sphere();
    box.getBoundingSphere(sphere);

    this.modelCenter.copy(sphere.center);
    this.modelRadius = Math.max(sphere.radius, 0.05);

    const r = this.modelRadius;
    const gridUnit = Math.pow(10, Math.floor(Math.log10(Math.max(r * 2, 0.1))));
    const gridScale = Math.max(gridUnit, 0.1);
    this.gridHelper.scale.setScalar(gridScale);
    this.axesHelper.scale.setScalar(r * 0.8);

    const floorY = Math.min(0, box.min.y);
    this.shadowPlane.position.y = floorY - r * 0.002;
    this.shadowPlane.scale.setScalar(Math.max(r * 0.5, 1));

    this.keyLight.position.set(
      this.modelCenter.x + r * 2.2,
      this.modelCenter.y + r * 3.5,
      this.modelCenter.z + r * 2.6
    );
    this.keyLight.target.position.copy(this.modelCenter);
    this.keyLight.target.updateMatrixWorld();

    const d = r * 2.2;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.camera.near = Math.max(r * 0.1, 0.01);
    this.keyLight.shadow.camera.far = Math.max(r * 12, 10);
    this.keyLight.shadow.camera.updateProjectionMatrix();

    this.rimLight.position.set(
      this.modelCenter.x - r * 2.8,
      this.modelCenter.y + r * 1.8,
      this.modelCenter.z - r * 2.2
    );

    this.boundsHelper.setFromObject(this.assetRoot);
    this.refreshHelpers();
  }

  refreshHelpers() {
    this._syncOverlayMatrices();
    if (this.boundsHelper) {
      this.boundsHelper.setFromObject(this.assetRoot);
    }
    if (this.selectedObject && this.selectedObject !== this.assetRoot) {
      this.selectionBox.setFromObject(this.selectedObject);
      this.selectionBox.visible =
        this.showSelectionOutline && !SURFACE_TOOLS.has(this.toolMode);
    } else {
      this.selectionBox.visible = false;
    }
  }

  selectObject(obj) {
    if (obj === this.assetRoot) obj = null;
    const changed = this.selectedObject !== obj;
    this.selectedObject = obj;

    if (changed) {
      this.selectedFaceMask = null;
      this.selectedFaceCount = 0;
      this.hideGapHighlightLines();
      if (obj?.isMesh) {
        this.ensureFaceMaskForMesh(obj);
      }
      this.updateRegionHighlight();
    }

    this._syncTransformAttachment();
    this.refreshHelpers();
    this.callbacks.onSelectionChanged?.(this.selectedObject);
  }

  _syncTransformAttachment() {
    const isGizmoMode =
      this.toolMode === 'translate' ||
      this.toolMode === 'rotate' ||
      this.toolMode === 'scale';

    if (
      isGizmoMode &&
      this.selectedObject &&
      this.selectedObject.parent &&
      this._isNodeEffectivelyVisible(this.selectedObject)
    ) {
      this.transformControls.setMode(this.toolMode);
      this.transformControls.attach(this.selectedObject);
    } else {
      this.transformControls.detach();
    }
  }

  setToolMode(mode) {
    if (mode === 'eyedropper' && this.toolMode !== 'eyedropper') {
      this.previousToolBeforeEyedropper = this.toolMode;
    }
    this.toolMode = mode;
    if (!SURFACE_TOOLS.has(mode)) {
      this.brushCursor.visible = false;
      this._clearLassoOverlay();
    }
    this.renderer.domElement.style.cursor =
      mode === 'lasso-select' || mode === 'eyedropper' || mode === 'wand-select'
        ? 'crosshair'
        : 'default';

    this._syncTransformAttachment();
    this.refreshHelpers();
    this.callbacks.onToolModeChanged?.(mode);
  }

  setTransformSpace(space) {
    this.transformSpace = space;
    this.transformControls.setSpace(space);
  }

  setSnapEnabled(enabled) {
    this.snapEnabled = enabled;
    if (enabled) {
      const step = Math.max(Number((this.modelRadius * 0.05).toPrecision(1)), 0.01);
      this.transformControls.setTranslationSnap(step);
      this.transformControls.setRotationSnap(THREE.MathUtils.degToRad(15));
      this.transformControls.setScaleSnap(0.1);
    } else {
      this.transformControls.setTranslationSnap(null);
      this.transformControls.setRotationSnap(null);
      this.transformControls.setScaleSnap(null);
    }
  }

  setSelectionOutlineVisible(visible) {
    this.showSelectionOutline = visible;
    this.refreshHelpers();
  }

  loadDemoAsset() {
    const group = new THREE.Group();
    group.name = 'Relic_Power_Core';

    const texCanvas = document.createElement('canvas');
    texCanvas.width = 256;
    texCanvas.height = 256;
    const ctx = texCanvas.getContext('2d');
    ctx.fillStyle = '#d8e1ee';
    ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = '#aebbd0';
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        if ((x + y) % 2 === 0) ctx.fillRect(x * 32, y * 32, 32, 32);
      }
    }
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 3;
    ctx.strokeRect(4, 4, 248, 248);

    const gridTex = new THREE.CanvasTexture(texCanvas);
    gridTex.name = 'panel_checker.png';
    gridTex.colorSpace = THREE.SRGBColorSpace;
    gridTex.wrapS = THREE.RepeatWrapping;
    gridTex.wrapT = THREE.RepeatWrapping;

    const ringGeo = new THREE.TorusKnotGeometry(0.58, 0.16, 160, 28);
    const ringMat = new THREE.MeshStandardMaterial({
      name: 'Titanium_Frame',
      color: 0x7aa8ff,
      map: gridTex,
      metalness: 0.82,
      roughness: 0.22,
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.name = 'Outer_Gyro_Frame';
    ringMesh.position.y = 1.05;
    group.add(ringMesh);

    // Give the demo core an intentional small open cap hole at the bottom so "Scan & Fill Gaps" can also be demoed!
    const coreGeo = new THREE.SphereGeometry(0.34, 32, 24, 0, Math.PI * 2, 0, Math.PI * 0.86);
    const coreMat = new THREE.MeshStandardMaterial({
      name: 'Plasma_Core',
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.55,
      metalness: 0.1,
      roughness: 0.25,
      side: THREE.DoubleSide,
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    coreMesh.name = 'Energy_Core';
    coreMesh.position.y = 1.05;
    group.add(coreMesh);

    const baseGeo = new THREE.CylinderGeometry(0.88, 1.0, 0.16, 48);
    const baseMat = new THREE.MeshStandardMaterial({
      name: 'Pedestal_Base',
      color: 0x2c3342,
      metalness: 0.45,
      roughness: 0.52,
    });
    const baseMesh = new THREE.Mesh(baseGeo, baseMat);
    baseMesh.name = 'Pedestal_Base';
    baseMesh.position.y = 0.08;
    group.add(baseMesh);

    return this.setModel(group, [], null, false);
  }

  createPrimitive(kind = 'box') {
    const scale = Math.max(this.modelRadius * 0.45, 0.25);
    let geo;
    let name;
    switch (kind) {
      case 'sphere':
        geo = new THREE.SphereGeometry(scale * 0.6, 36, 24);
        name = 'Sphere';
        break;
      case 'cylinder':
        geo = new THREE.CylinderGeometry(scale * 0.5, scale * 0.5, scale, 36);
        name = 'Cylinder';
        break;
      case 'plane':
        geo = new THREE.PlaneGeometry(scale * 2, scale * 2);
        name = 'Plane';
        break;
      default:
        geo = new THREE.BoxGeometry(scale, scale, scale, 4, 4, 4);
        name = 'Cube';
        break;
    }

    const mat = new THREE.MeshStandardMaterial({
      name: `${name}_Material`,
      color: 0xd8dee9,
      metalness: 0.15,
      roughness: 0.45,
      side: kind === 'plane' ? THREE.DoubleSide : THREE.FrontSide,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (kind === 'plane') {
      mesh.rotation.x = -Math.PI / 2;
    } else {
      mesh.position.y = scale * 0.5;
    }
    return mesh;
  }

  async exportAsset(options = {}) {
    const wasWireframe = this.wireframe;
    if (wasWireframe) {
      this._applyWireframeToSubtree(this.assetRoot, false);
    }

    try {
      this.assetRoot.updateMatrixWorld(true);
      return await exportAssetToGLTF(this.assetRoot, this.animations, options);
    } finally {
      if (wasWireframe) {
        this._applyWireframeToSubtree(this.assetRoot, true);
      }
    }
  }

  playAnimation(index) {
    if (!this.mixer || !this.animations[index]) return;
    if (this.activeAction) this.activeAction.stop();
    this.activeAction = this.mixer.clipAction(this.animations[index]);
    this.activeAction.reset().play();
    this.isPlaying = true;
  }

  setAnimationPlaying(playing) {
    this.isPlaying = playing;
  }

  setAnimationSpeed(speed) {
    this.animSpeed = speed;
  }

  _applyWireframeToSubtree(root, enabled) {
    root.traverse((child) => {
      if (child.isMesh && child.material) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach((m) => {
          if (m && 'wireframe' in m) m.wireframe = enabled;
        });
      }
    });
  }

  setWireframe(enabled) {
    this.wireframe = enabled;
    this._applyWireframeToSubtree(this.assetRoot, enabled);
  }

  setGridVisible(visible) {
    this.gridHelper.visible = visible;
    this.shadowPlane.visible = visible;
  }

  setAxesVisible(visible) {
    this.axesHelper.visible = visible;
  }

  setBoundingBoxVisible(visible) {
    this.boundsHelper.visible = visible;
    if (visible) this.boundsHelper.setFromObject(this.assetRoot);
  }

  setAutoRotate(enabled) {
    this.controls.autoRotate = enabled;
    this.controls.autoRotateSpeed = 2.0;
  }

  setBackdrop(presetKey) {
    this.backdropKey = presetKey;
    const preset = BACKDROP_PRESETS[presetKey] || BACKDROP_PRESETS.studio;
    this.scene.background = new THREE.Color(preset.bg);

    const visible = this.gridHelper.visible;
    const prevScale = this.gridHelper.scale.clone();
    this.scene.remove(this.gridHelper);
    this.gridHelper.geometry.dispose();
    this.gridHelper.material.dispose();

    this.gridHelper = new THREE.GridHelper(12, 24, preset.gridCenter, preset.gridLines);
    this.gridHelper.scale.copy(prevScale);
    this.gridHelper.visible = visible;
    this.scene.add(this.gridHelper);
  }

  setExposure(value) {
    this.renderer.toneMappingExposure = value;
  }

  setEnvironmentIntensity(value) {
    this.scene.environmentIntensity = value;
  }

  setKeyLightIntensity(value) {
    this.keyLight.intensity = value;
  }

  focusSelectedOrScene() {
    if (this.selectedObject && this.selectedObject !== this.assetRoot) {
      const box = new THREE.Box3().setFromObject(this.selectedObject);
      if (!box.isEmpty()) {
        const sphere = new THREE.Sphere();
        box.getBoundingSphere(sphere);
        this._frameSphere(sphere.center, Math.max(sphere.radius, 0.05), 'iso');
        return;
      }
    }
    this._adaptSceneToBounds();
    this.setCameraPreset('iso');
  }

  setCameraPreset(preset) {
    this._adaptSceneToBounds();
    this._frameSphere(this.modelCenter, this.modelRadius, preset);
  }

  _frameSphere(center, radius, preset = 'iso') {
    const fovRad = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = (radius / Math.sin(fovRad / 2)) * 1.25;

    const dirs = {
      front: new THREE.Vector3(0, 0.15, 1),
      back: new THREE.Vector3(0, 0.15, -1),
      left: new THREE.Vector3(-1, 0.15, 0),
      right: new THREE.Vector3(1, 0.15, 0),
      top: new THREE.Vector3(0, 1, 0.01),
      iso: new THREE.Vector3(0.85, 0.58, 0.95),
    };

    const dir = (dirs[preset] || dirs.iso).clone().normalize();
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.camera.near = Math.max(dist / 1000, 0.001);
    this.camera.far = Math.max(dist * 150, 500);
    this.camera.updateProjectionMatrix();

    this.controls.minDistance = Math.max(radius * 0.02, 0.005);
    this.controls.maxDistance = Math.max(dist * 30, 100);
    this.controls.target.copy(center);
    this.controls.update();
  }

  takeScreenshot(filename = 'asset-screenshot.png') {
    const outlineWas = this.selectionBox.visible;
    const helperWas = this.transformControls.getHelper().visible;
    const regWas = this.regionOverlayMesh.visible;
    const gapWas = this.gapLinesHelper.visible;
    const curWas = this.brushCursor.visible;

    this.selectionBox.visible = false;
    this.transformControls.getHelper().visible = false;
    this.regionOverlayMesh.visible = false;
    this.gapLinesHelper.visible = false;
    this.brushCursor.visible = false;

    this.renderer.render(this.scene, this.camera);
    const dataUrl = this.renderer.domElement.toDataURL('image/png');

    this.selectionBox.visible = outlineWas;
    this.transformControls.getHelper().visible = helperWas;
    this.regionOverlayMesh.visible = regWas;
    this.gapLinesHelper.visible = gapWas;
    this.brushCursor.visible = curWas;

    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    a.click();
  }

  dispose() {
    cancelAnimationFrame(this._rafId);
    window.removeEventListener('resize', this._onResize);
    this.clearScene();
    this.regionOverlayGeo.dispose();
    this.regionOverlayMat.dispose();
    this.gapLinesGeo.dispose();
    this.gapLinesMat.dispose();
    this.brushCursor.geometry.dispose();
    this.brushCursor.material.dispose();
    this.transformControls.dispose();
    this.controls.dispose();
    this.envRenderTarget.dispose();
    this.renderer.dispose();
  }
}

const _tmpCursorTarget = new THREE.Vector3();
const _tmpScaleVec = new THREE.Vector3();
