import * as THREE from 'three';
import { AssetEditor } from './editor.js';
import { HistoryManager } from './history.js';
import {
  extractFilesFromDataTransfer,
  loadAssetFromFiles,
  loadAssetFromUrl,
  saveBlobWithDialog,
} from './loaders.js';
import {
  TEXTURE_SLOTS,
  PBR_PRESETS,
  collectSceneMaterials,
  makeMeshMaterialUnique,
  loadTextureForSlot,
  textureToDataUrl,
} from './materials.js';
import {
  snapshotGeometry,
  restoreGeometrySnapshot,
  smoothMeshGeometry,
  recomputeWeldedNormals,
  scanOpenGaps,
  fillMeshGaps,
  weldCloseVertices,
  removeFloatingIslands,
  filterGeometryTriangles,
  extractSubGeometryByFaceMask,
  expandOrShrinkRegion,
  applyColorToFaceRegion,
} from './meshOps.js';

// Core Viewport & Shell Elements
const viewportEl = document.getElementById('viewport');
const lassoCanvas = document.getElementById('lasso-canvas');
const emptyStateEl = document.getElementById('empty-state');
const dropOverlayEl = document.getElementById('drop-overlay');
const loadingOverlayEl = document.getElementById('loading-overlay');
const loadingTextEl = document.getElementById('loading-text');
const toastEl = document.getElementById('toast');
const fileBadgeEl = document.getElementById('file-badge');

const outlinerEl = document.getElementById('outliner');
const inspectorEl = document.getElementById('inspector');
const hierarchyTreeEl = document.getElementById('hierarchy-tree');
const materialPaletteEl = document.getElementById('material-palette');
const matCountPill = document.getElementById('mat-count-pill');

const fileInput = document.getElementById('file-input');
const mergeInput = document.getElementById('merge-input');
const textureFileInput = document.getElementById('texture-file-input');

const btnUndo = document.getElementById('btn-undo');
const btnRedo = document.getElementById('btn-redo');
const btnSpace = document.getElementById('btn-space');
const btnSnap = document.getElementById('btn-snap');

const btnOpen = document.getElementById('btn-open');
const btnEmptyOpen = document.getElementById('btn-empty-open');
const btnMerge = document.getElementById('btn-merge');
const btnDemo = document.getElementById('btn-demo');
const btnEmptyDemo = document.getElementById('btn-empty-demo');
const btnSaveGlb = document.getElementById('btn-save-glb');
const btnExportOptions = document.getElementById('btn-export-options');
const exportPopover = document.getElementById('export-popover');
const exportFilenameInput = document.getElementById('export-filename');
const exportFormatSelect = document.getElementById('export-format');
const exportTexSizeSelect = document.getElementById('export-tex-size');
const exportOnlyVisibleChk = document.getElementById('export-only-visible');
const btnExportDownload = document.getElementById('btn-export-download');
const btnExportSaveAs = document.getElementById('btn-export-save-as');

const btnScreenshot = document.getElementById('btn-screenshot');
const btnTogglePanels = document.getElementById('btn-toggle-panels');

// Outliner actions
const addPrimitiveSelect = document.getElementById('add-primitive-select');
const btnFocusNode = document.getElementById('btn-focus-node');
const btnDupNode = document.getElementById('btn-dup-node');
const btnDelNode = document.getElementById('btn-del-node');

// TAB 1: Mesh & Region Elements
const noMeshOpsState = document.getElementById('no-mesh-ops-state');
const meshOpsForm = document.getElementById('mesh-ops-form');
const regionCountBadge = document.getElementById('region-count-badge');

const sliderBrushSize = document.getElementById('slider-brush-size');
const valBrushSize = document.getElementById('val-brush-size');
const chkBrushSubtract = document.getElementById('chk-brush-subtract');
const chkLassoThrough = document.getElementById('chk-lasso-through');

const wandModeSelect = document.getElementById('wand-mode-select');
const sliderWandTol = document.getElementById('slider-wand-tol');
const valWandTol = document.getElementById('val-wand-tol');
const sliderWandAngle = document.getElementById('slider-wand-angle');
const valWandAngle = document.getElementById('val-wand-angle');

const btnSelGrow = document.getElementById('btn-sel-grow');
const btnSelShrink = document.getElementById('btn-sel-shrink');
const btnSelInvert = document.getElementById('btn-sel-invert');
const btnSelAll = document.getElementById('btn-sel-all');
const btnSelClear = document.getElementById('btn-sel-clear');
const chkShowRegOverlay = document.getElementById('chk-show-reg-overlay');

const btnEyedropper = document.getElementById('btn-eyedropper');
const regionColorInput = document.getElementById('region-color-input');
const regionColorHex = document.getElementById('region-color-hex');
const regionBlendMode = document.getElementById('region-blend-mode');
const sliderRegionStrength = document.getElementById('slider-region-strength');
const valRegionStrength = document.getElementById('val-region-strength');
const chkSharpBorder = document.getElementById('chk-sharp-border');
const btnApplyRegionColor = document.getElementById('btn-apply-region-color');

const btnSplitRegion = document.getElementById('btn-split-region');
const btnSmoothRegion = document.getElementById('btn-smooth-region');
const btnDeleteRegion = document.getElementById('btn-delete-region');

// Smooth Object Elements
const smoothMethodSelect = document.getElementById('smooth-method');
const sliderSmoothIter = document.getElementById('slider-smooth-iter');
const valSmoothIter = document.getElementById('val-smooth-iter');
const sliderSmoothStr = document.getElementById('slider-smooth-str');
const valSmoothStr = document.getElementById('val-smooth-str');
const chkSmoothBorders = document.getElementById('chk-smooth-borders');
const btnSmoothObject = document.getElementById('btn-smooth-object');
const btnRecomputeNormals = document.getElementById('btn-recompute-normals');

// Fill Gaps & Repair Elements
const gapStatusPill = document.getElementById('gap-status-pill');
const sliderMaxHole = document.getElementById('slider-max-hole');
const valMaxHole = document.getElementById('val-max-hole');
const chkSmoothCap = document.getElementById('chk-smooth-cap');
const btnScanGaps = document.getElementById('btn-scan-gaps');
const btnFillGaps = document.getElementById('btn-fill-gaps');
const btnWeldVerts = document.getElementById('btn-weld-verts');
const btnCleanIslands = document.getElementById('btn-clean-islands');

// TAB 2: PBR Material Inspector Elements
const noMaterialState = document.getElementById('no-material-state');
const materialEditorForm = document.getElementById('material-editor-form');
const matSharedBadge = document.getElementById('mat-shared-badge');
const meshSlotRow = document.getElementById('mesh-slot-row');
const meshMatSlotSelect = document.getElementById('mesh-mat-slot');
const matNameInput = document.getElementById('mat-name-input');
const btnMakeUnique = document.getElementById('btn-make-unique');
const matPresetSelect = document.getElementById('mat-preset-select');

const matColorInput = document.getElementById('mat-color');
const matColorHex = document.getElementById('mat-color-hex');
const matMetalness = document.getElementById('mat-metalness');
const valMetalness = document.getElementById('val-metalness');
const matRoughness = document.getElementById('mat-roughness');
const valRoughness = document.getElementById('val-roughness');
const matEmissiveInput = document.getElementById('mat-emissive');
const matEmissiveHex = document.getElementById('mat-emissive-hex');
const matEmissiveInt = document.getElementById('mat-emissive-int');
const valEmissiveInt = document.getElementById('val-emissive-int');

const matOpacity = document.getElementById('mat-opacity');
const valOpacity = document.getElementById('val-opacity');
const matAlphaTest = document.getElementById('mat-alphatest');
const valAlphaTest = document.getElementById('val-alphatest');
const matTransparent = document.getElementById('mat-transparent');
const matDoubleSided = document.getElementById('mat-doublesided');
const matFlatShading = document.getElementById('mat-flatshading');
const matVertexColors = document.getElementById('mat-vertexcolors');

const matUvRx = document.getElementById('mat-uv-rx');
const matUvRy = document.getElementById('mat-uv-ry');
const textureSlotsContainer = document.getElementById('texture-slots-container');

// TAB 3: Transform & Stats Elements
const noNodeState = document.getElementById('no-node-state');
const nodeTransformForm = document.getElementById('node-transform-form');
const nodeNameInput = document.getElementById('node-name-input');
const posX = document.getElementById('pos-x');
const posY = document.getElementById('pos-y');
const posZ = document.getElementById('pos-z');
const rotX = document.getElementById('rot-x');
const rotY = document.getElementById('rot-y');
const rotZ = document.getElementById('rot-z');
const sclX = document.getElementById('scl-x');
const sclY = document.getElementById('scl-y');
const sclZ = document.getElementById('scl-z');
const chkUniformScale = document.getElementById('chk-uniform-scale');

const btnDropFloor = document.getElementById('btn-drop-floor');
const btnCenterXZ = document.getElementById('btn-center-xz');
const btnNormalizeSize = document.getElementById('btn-normalize-size');
const btnResetTransform = document.getElementById('btn-reset-transform');

const statMeshes = document.getElementById('stat-meshes');
const statVertices = document.getElementById('stat-vertices');
const statTriangles = document.getElementById('stat-triangles');
const statMaterials = document.getElementById('stat-materials');
const statDims = document.getElementById('stat-dims');

// TAB 4: Scene & View Elements
const sectionAnimations = document.getElementById('section-animations');
const animSelect = document.getElementById('anim-select');
const btnAnimPlay = document.getElementById('btn-anim-play');
const animSpeed = document.getElementById('anim-speed');
const animSpeedVal = document.getElementById('anim-speed-val');

const chkWireframe = document.getElementById('chk-wireframe');
const chkOutline = document.getElementById('chk-outline');
const chkGrid = document.getElementById('chk-grid');
const chkAxes = document.getElementById('chk-axes');
const chkBbox = document.getElementById('chk-bbox');
const chkAutorotate = document.getElementById('chk-autorotate');

const bgPreset = document.getElementById('bg-preset');
const sliderExposure = document.getElementById('slider-exposure');
const valExposure = document.getElementById('val-exposure');
const sliderEnv = document.getElementById('slider-env');
const valEnv = document.getElementById('val-env');
const sliderLight = document.getElementById('slider-light');
const valLight = document.getElementById('val-light');
const btnResetCam = document.getElementById('btn-reset-cam');

// State
let currentAssetName = 'untitled';
let currentFormat = 'GLB';
let activeMaterial = null;
let activeMatSlotIndex = 0;
let pendingTextureSlotDef = null;
let toastTimer = null;

// History Manager
const history = new HistoryManager(({ canUndo, canRedo, dirty, undoLabel, redoLabel }) => {
  btnUndo.disabled = !canUndo;
  btnRedo.disabled = !canRedo;
  btnUndo.title = undoLabel ? `Undo ${undoLabel} (Ctrl+Z)` : 'Undo (Ctrl+Z)';
  btnRedo.title = redoLabel ? `Redo ${redoLabel} (Ctrl+Y)` : 'Redo (Ctrl+Y)';
  refreshFileBadge(dirty);
});

function captureMeshMatState(mesh) {
  if (!mesh || !mesh.material || Array.isArray(mesh.material)) return null;
  return {
    materialRef: mesh.material,
    colorHex: mesh.material.color ? mesh.material.color.getHex() : 0xffffff,
    vertexColors: Boolean(mesh.material.vertexColors),
  };
}

function applyMeshMatState(mesh, state) {
  if (!mesh || !state) return;
  mesh.material = state.materialRef;
  if (mesh.material.color) mesh.material.color.setHex(state.colorHex);
  mesh.material.vertexColors = state.vertexColors;
  mesh.material.needsUpdate = true;
}

// Initialize Three.js AssetEditor
const editor = new AssetEditor(viewportEl, lassoCanvas, {
  onSelectionChanged: (selectedObj) => {
    resetGapStatusPill();
    syncSelectionUI(selectedObj);
  },
  onRegionSelectionChanged: (selCount, totalTris) => {
    updateRegionSelectionBadge(selCount, totalTris);
  },
  onColorSampled: (hex) => {
    setRegionColorUI(hex);
    showToast(`Sampled color ${hex} from surface`);
  },
  onMeshStrokeCommitted: ({ mesh, label, beforeGeoSnap, afterGeoSnap, beforeMatClone, afterMatClone }) => {
    if (mesh.material && !Array.isArray(mesh.material)) {
      activeMaterial = mesh.material;
    }
    renderMaterialPalette();
    populateMaterialEditor();
    refreshSceneStatsOnly();

    history.push(
      {
        label,
        apply: () => {
          restoreGeometrySnapshot(mesh.geometry, afterGeoSnap);
          applyMeshMatState(mesh, afterMatClone);
          if (editor.selectedObject === mesh) {
            editor.ensureFaceMaskForMesh(mesh);
            editor.updateRegionHighlight();
          }
          editor.refreshHelpers();
          refreshAllPanels();
        },
        undo: () => {
          restoreGeometrySnapshot(mesh.geometry, beforeGeoSnap);
          applyMeshMatState(mesh, beforeMatClone);
          if (editor.selectedObject === mesh) {
            editor.ensureFaceMaskForMesh(mesh);
            editor.updateRegionHighlight();
          }
          editor.refreshHelpers();
          refreshAllPanels();
        },
      },
      true
    );
  },
  onObjectTransformLive: (obj) => {
    populateTransformInputs(obj);
    refreshSceneStatsOnly();
  },
  onTransformCommitted: (obj, before, after) => {
    history.push(
      {
        label: `Transform ${obj.name || 'Node'}`,
        apply: () => {
          editor.applyTransformSnapshot(obj, after);
          populateTransformInputs(obj);
          refreshSceneStatsOnly();
        },
        undo: () => {
          editor.applyTransformSnapshot(obj, before);
          populateTransformInputs(obj);
          refreshSceneStatsOnly();
        },
      },
      true
    );
  },
  onToolModeChanged: (mode) => {
    document.querySelectorAll('[data-tool]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === mode);
    });
    btnEyedropper.classList.toggle('active', mode === 'eyedropper');
  },
});

// UI Helpers
function showLoading(message = 'Working...') {
  loadingTextEl.textContent = message;
  loadingOverlayEl.classList.remove('hidden');
}

function hideLoading() {
  loadingOverlayEl.classList.add('hidden');
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 16)));
}

function showToast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.classList.toggle('error', isError);
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 4200);
}

function refreshFileBadge(dirty = history.dirty) {
  if (!editor.assetRoot.children.length) {
    fileBadgeEl.classList.add('hidden');
    return;
  }
  const suffix = dirty ? ' • Modified' : '';
  fileBadgeEl.textContent = `${currentAssetName} (${currentFormat})${suffix}`;
  fileBadgeEl.classList.toggle('dirty', dirty);
  fileBadgeEl.classList.remove('hidden');
}

function suggestExportFilename(ext = 'glb') {
  const base = currentAssetName.replace(/\.[^.]+$/, '') || 'edited_asset';
  const cleanBase = base.endsWith('_edited') ? base : `${base}_edited`;
  return `${cleanBase}.${ext}`;
}

function resetGapStatusPill() {
  gapStatusPill.textContent = 'Not scanned';
  gapStatusPill.className = 'pill';
}

function updateRegionSelectionBadge(selCount, totalTris) {
  if (selCount > 0) {
    const pct = totalTris > 0 ? Math.round((selCount / totalTris) * 100) : 0;
    regionCountBadge.textContent = `${selCount.toLocaleString()} faces (${pct}%)`;
  } else {
    regionCountBadge.textContent = '0 faces';
  }

  const hasSel = selCount > 0;
  btnApplyRegionColor.disabled = !hasSel;
  btnSplitRegion.disabled = !hasSel || selCount === totalTris;
  btnSmoothRegion.disabled = !hasSel;
  btnDeleteRegion.disabled = !hasSel;
}

function refreshAllPanels() {
  const summary = editor.getSceneSummary();
  updateStatsAndAnimationsUI(summary);
  renderHierarchyTree();
  renderMaterialPalette();
  syncSelectionUI(editor.selectedObject);
  refreshFileBadge();
}

function refreshSceneStatsOnly() {
  const { stats } = editor.getSceneSummary();
  statMeshes.textContent = stats.meshes.toLocaleString();
  statVertices.textContent = stats.vertices.toLocaleString();
  statTriangles.textContent = stats.triangles.toLocaleString();
  statMaterials.textContent = stats.materials.toLocaleString();
  const { x, y, z } = stats.size;
  statDims.textContent = `${x.toFixed(2)} × ${y.toFixed(2)} × ${z.toFixed(2)}`;
}

function updateStatsAndAnimationsUI({ animations }) {
  emptyStateEl.classList.toggle('hidden', editor.assetRoot.children.length > 0);
  refreshSceneStatsOnly();

  if (animations && animations.length > 0) {
    sectionAnimations.classList.remove('hidden');
    animSelect.innerHTML = '';
    animations.forEach((clipName, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = clipName;
      animSelect.appendChild(opt);
    });
    btnAnimPlay.textContent = editor.isPlaying ? 'Pause' : 'Play';
  } else {
    sectionAnimations.classList.add('hidden');
  }
}

/**
 * Helper to execute an undoable geometry modification on a target mesh, showing a spinner on large meshes.
 */
async function runUndoableGeometryOp(mesh, label, workFn) {
  if (!mesh?.isMesh) {
    showToast('Select a 3D mesh first.', true);
    return;
  }

  const posCount = mesh.geometry.getAttribute('position')?.count || 0;
  if (posCount > 80000) {
    showLoading(`${label}...`);
    await nextFrame();
  }

  try {
    const beforeGeo = snapshotGeometry(mesh.geometry);
    const beforeMat = captureMeshMatState(mesh);
    const beforeMask = editor.selectedFaceMask ? editor.selectedFaceMask.slice() : null;

    const result = workFn(mesh);
    if (result === false) return;

    const afterGeo = snapshotGeometry(mesh.geometry);
    const afterMat = captureMeshMatState(mesh);
    const afterMask = editor.selectedFaceMask ? editor.selectedFaceMask.slice() : null;

    if (mesh.material && !Array.isArray(mesh.material)) {
      activeMaterial = mesh.material;
    }

    editor.refreshHelpers();
    refreshAllPanels();

    history.push(
      {
        label,
        apply: () => {
          restoreGeometrySnapshot(mesh.geometry, afterGeo);
          applyMeshMatState(mesh, afterMat);
          if (editor.selectedObject === mesh) {
            if (afterMask && afterMask.length === (mesh.geometry.index ? mesh.geometry.index.count / 3 : mesh.geometry.getAttribute('position').count / 3)) {
              editor.selectedFaceMask = afterMask.slice();
            } else {
              editor.selectedFaceMask = null;
              editor.ensureFaceMaskForMesh(mesh);
            }
            editor.updateRegionHighlight();
          }
          editor.hideGapHighlightLines();
          editor.refreshHelpers();
          refreshAllPanels();
        },
        undo: () => {
          restoreGeometrySnapshot(mesh.geometry, beforeGeo);
          applyMeshMatState(mesh, beforeMat);
          if (editor.selectedObject === mesh) {
            if (beforeMask) {
              editor.selectedFaceMask = beforeMask.slice();
            } else {
              editor.selectedFaceMask = null;
              editor.ensureFaceMaskForMesh(mesh);
            }
            editor.updateRegionHighlight();
          }
          editor.hideGapHighlightLines();
          editor.refreshHelpers();
          refreshAllPanels();
        },
      },
      true
    );

    return result;
  } catch (err) {
    console.error(err);
    showToast(`${label} failed: ${err?.message || 'Error'}`, true);
  } finally {
    hideLoading();
  }
}

// =======================================
// TAB 1: MESH SMOOTH, GAP FILL & REGIONS
// =======================================
function setRegionColorUI(hex) {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return;
  regionColorInput.value = hex;
  regionColorHex.value = hex;
  editor.paintColorHex = hex;
  if (editor.toolMode === 'paint-brush') {
    editor.brushCursor.material.color.set(hex);
  }
}

function setBrushSizeRatio(ratio) {
  const clamped = Math.min(0.35, Math.max(0.005, ratio));
  editor.brushRadiusRatio = clamped;
  sliderBrushSize.value = clamped;
  valBrushSize.textContent = `${Math.round(clamped * 100)}%`;
}

sliderBrushSize.addEventListener('input', (e) => {
  setBrushSizeRatio(parseFloat(e.target.value));
});

chkBrushSubtract.addEventListener('change', (e) => {
  editor.brushSubtract = e.target.checked;
});

chkLassoThrough.addEventListener('change', (e) => {
  editor.lassoThroughMesh = e.target.checked;
});

wandModeSelect.addEventListener('change', (e) => {
  editor.wandMode = e.target.value;
});

sliderWandTol.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  editor.wandColorTolerance = v;
  valWandTol.textContent = v.toFixed(2);
});

sliderWandAngle.addEventListener('input', (e) => {
  const v = parseInt(e.target.value, 10);
  editor.wandMaxAngle = v;
  valWandAngle.textContent = `${v}°`;
});

// Selection Modifiers
btnSelGrow.addEventListener('click', () => {
  const mesh = editor.selectedObject;
  if (!mesh?.isMesh || !editor.selectedFaceMask) return;
  expandOrShrinkRegion(mesh.geometry, editor.selectedFaceMask, true);
  editor.updateRegionHighlight();
});

btnSelShrink.addEventListener('click', () => {
  const mesh = editor.selectedObject;
  if (!mesh?.isMesh || !editor.selectedFaceMask) return;
  expandOrShrinkRegion(mesh.geometry, editor.selectedFaceMask, false);
  editor.updateRegionHighlight();
});

btnSelInvert.addEventListener('click', () => editor.invertFaceSelection());
btnSelAll.addEventListener('click', () => editor.selectAllFaces());
btnSelClear.addEventListener('click', () => editor.clearRegionSelection());

chkShowRegOverlay.addEventListener('change', (e) => {
  editor.setRegionHighlightVisible(e.target.checked);
});

// Region Color & Paint Brush Controls
btnEyedropper.addEventListener('click', () => {
  if (editor.toolMode === 'eyedropper') {
    editor.setToolMode(editor.previousToolBeforeEyedropper || 'select');
  } else {
    editor.setToolMode('eyedropper');
    showToast('Click any spot on the 3D model to sample its color');
  }
});

regionColorInput.addEventListener('input', (e) => setRegionColorUI(e.target.value));
regionColorHex.addEventListener('change', (e) => {
  const v = e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`;
  if (/^#[0-9a-fA-F]{6}$/.test(v)) setRegionColorUI(v);
  else regionColorHex.value = editor.paintColorHex;
});

document.querySelectorAll('.swatch-btn').forEach((sw) => {
  sw.addEventListener('click', () => setRegionColorUI(sw.dataset.hex));
});

regionBlendMode.addEventListener('change', (e) => {
  editor.paintBlendMode = e.target.value;
});

sliderRegionStrength.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  editor.paintStrength = v;
  valRegionStrength.textContent = `${Math.round(v * 100)}%`;
});

btnApplyRegionColor.addEventListener('click', async () => {
  const mesh = editor.selectedObject;
  if (!mesh?.isMesh || !editor.selectedFaceMask || editor.selectedFaceCount === 0) return;

  const maskCopy = editor.selectedFaceMask.slice();
  const hexColor = editor.paintColorHex;
  const blendMode = regionBlendMode.value;
  const strength = parseFloat(sliderRegionStrength.value);
  const sharpBorder = chkSharpBorder.checked;

  const res = await runUndoableGeometryOp(mesh, 'Color Selected Region', (targetMesh) => {
    const out = applyColorToFaceRegion(targetMesh, maskCopy, {
      hexColor,
      blendMode,
      strength,
      sharpBorder,
      sceneRoot: editor.assetRoot,
    });
    editor.selectedFaceMask = maskCopy;
    editor.updateRegionHighlight();
    return out;
  });

  if (res) {
    showToast(`Applied ${hexColor} to ${editor.selectedFaceCount.toLocaleString()} selected faces`);
  }
});

// Split Selected Region to New Independent Mesh & Material
btnSplitRegion.addEventListener('click', async () => {
  const mesh = editor.selectedObject;
  if (!mesh?.isMesh || !editor.selectedFaceMask || editor.selectedFaceCount === 0) return;

  const parent = mesh.parent || editor.assetRoot;
  const selMask = editor.selectedFaceMask.slice();
  const invMask = new Uint8Array(selMask.length);
  let remaining = 0;
  for (let i = 0; i < selMask.length; i++) {
    invMask[i] = selMask[i] ? 0 : 1;
    if (invMask[i]) remaining++;
  }

  if (remaining === 0) {
    showToast('All faces are selected — select a sub-region to split.', true);
    return;
  }

  showLoading('Splitting selected region into new mesh...');
  await nextFrame();

  try {
    const beforeSrcGeo = snapshotGeometry(mesh.geometry);
    const subGeo = extractSubGeometryByFaceMask(mesh.geometry, selMask);
    if (!subGeo) return;

    const baseMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const newMat = baseMat ? baseMat.clone() : new THREE.MeshStandardMaterial();
    newMat.name = `${baseMat?.name || 'Part'}_Region`;

    const newMesh = new THREE.Mesh(subGeo, newMat);
    newMesh.name = `${mesh.name || 'Mesh'}_Region`;
    newMesh.position.copy(mesh.position);
    newMesh.quaternion.copy(mesh.quaternion);
    newMesh.scale.copy(mesh.scale);
    newMesh.castShadow = true;
    newMesh.receiveShadow = true;

    filterGeometryTriangles(mesh.geometry, invMask);
    const afterSrcGeo = snapshotGeometry(mesh.geometry);

    parent.add(newMesh);
    editor.clearRegionSelection();
    editor.selectObject(newMesh);
    refreshAllPanels();

    history.push(
      {
        label: 'Split Region to Mesh',
        apply: () => {
          restoreGeometrySnapshot(mesh.geometry, afterSrcGeo);
          if (!newMesh.parent) parent.add(newMesh);
          editor.selectObject(newMesh);
          refreshAllPanels();
        },
        undo: () => {
          parent.remove(newMesh);
          restoreGeometrySnapshot(mesh.geometry, beforeSrcGeo);
          editor.selectObject(mesh);
          editor.selectedFaceMask = selMask.slice();
          editor.updateRegionHighlight();
          refreshAllPanels();
        },
      },
      true
    );

    showToast(`Split region into new mesh "${newMesh.name}"`);
  } catch (err) {
    console.error(err);
    showToast(`Split failed: ${err?.message || 'Error'}`, true);
  } finally {
    hideLoading();
  }
});

// Smooth Only Selected Region
btnSmoothRegion.addEventListener('click', async () => {
  const mesh = editor.selectedObject;
  if (!mesh?.isMesh || !editor.selectedFaceMask || editor.selectedFaceCount === 0) return;

  const maskCopy = editor.selectedFaceMask.slice();
  const iterations = parseInt(sliderSmoothIter.value, 10);
  const strength = parseFloat(sliderSmoothStr.value);
  const volumePreserving = smoothMethodSelect.value === 'taubin';
  const preserveBorders = chkSmoothBorders.checked;

  await runUndoableGeometryOp(mesh, 'Smooth Selected Region', (targetMesh) => {
    smoothMeshGeometry(targetMesh.geometry, {
      iterations,
      strength,
      volumePreserving,
      preserveBorders,
      selectedFacesMask: maskCopy,
      onlySelectedRegion: true,
    });
    editor.updateRegionHighlight();
  });
  showToast(`Smoothed selected region (${iterations} passes)`);
});

// Delete Selected Region Faces
btnDeleteRegion.addEventListener('click', async () => {
  const mesh = editor.selectedObject;
  if (!mesh?.isMesh || !editor.selectedFaceMask || editor.selectedFaceCount === 0) return;

  const removedCount = editor.selectedFaceCount;
  const keepMask = new Uint8Array(editor.selectedFaceMask.length);
  let kept = 0;
  for (let i = 0; i < keepMask.length; i++) {
    keepMask[i] = editor.selectedFaceMask[i] ? 0 : 1;
    if (keepMask[i]) kept++;
  }

  if (kept === 0) {
    deleteSelectedNode();
    return;
  }

  await runUndoableGeometryOp(mesh, 'Delete Selected Faces', (targetMesh) => {
    filterGeometryTriangles(targetMesh.geometry, keepMask);
    editor.selectedFaceMask = null;
    editor.ensureFaceMaskForMesh(targetMesh);
    editor.updateRegionHighlight();
  });
  showToast(`Deleted ${removedCount.toLocaleString()} faces (use Fill Gaps to cap if needed)`);
});

// Smooth Whole Object Controls
sliderSmoothIter.addEventListener('input', (e) => {
  valSmoothIter.textContent = e.target.value;
});

sliderSmoothStr.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  valSmoothStr.textContent = v.toFixed(2);
  editor.smoothBrushStrength = v;
});

chkSmoothBorders.addEventListener('change', (e) => {
  editor.preserveBordersOnSmooth = e.target.checked;
});

btnSmoothObject.addEventListener('click', async () => {
  const mesh = editor.selectedObject;
  if (!mesh?.isMesh) return;

  const iterations = parseInt(sliderSmoothIter.value, 10);
  const strength = parseFloat(sliderSmoothStr.value);
  const volumePreserving = smoothMethodSelect.value === 'taubin';
  const preserveBorders = chkSmoothBorders.checked;

  await runUndoableGeometryOp(mesh, 'Smooth Mesh', (targetMesh) => {
    smoothMeshGeometry(targetMesh.geometry, {
      iterations,
      strength,
      volumePreserving,
      preserveBorders,
      onlySelectedRegion: false,
    });
    editor.updateRegionHighlight();
  });
  showToast(
    `Smoothed "${mesh.name || 'Mesh'}" (${iterations} ${volumePreserving ? 'Taubin' : 'Laplacian'} passes)`
  );
});

btnRecomputeNormals.addEventListener('click', async () => {
  const mesh = editor.selectedObject;
  if (!mesh?.isMesh) return;
  await runUndoableGeometryOp(mesh, 'Smooth Normals', (targetMesh) => {
    recomputeWeldedNormals(targetMesh.geometry);
  });
  showToast('Recomputed smooth welded normals');
});

// Scan & Fill Open Gaps / Mesh Repair
sliderMaxHole.addEventListener('input', (e) => {
  valMaxHole.textContent = e.target.value;
});

btnScanGaps.addEventListener('click', async () => {
  const mesh = editor.selectedObject;
  if (!mesh?.isMesh) return;

  const posCount = mesh.geometry.getAttribute('position')?.count || 0;
  if (posCount > 100000) {
    showLoading('Scanning mesh topology for open gaps...');
    await nextFrame();
  }

  try {
    const { loops, edgeSegments, boundaryEdgeCount } = scanOpenGaps(mesh.geometry);
    if (boundaryEdgeCount === 0) {
      gapStatusPill.textContent = 'Watertight (0 gaps)';
      gapStatusPill.className = 'pill pill-ok';
      editor.hideGapHighlightLines();
      showToast('Mesh is watertight — 0 open boundary gaps found!');
    } else {
      gapStatusPill.textContent = `${loops.length} gaps (${boundaryEdgeCount}e)`;
      gapStatusPill.className = 'pill pill-warn';
      editor.showGapHighlightLines(mesh, edgeSegments);
      showToast(
        `Found ${loops.length} open gap(s) (${boundaryEdgeCount} boundary edges) — highlighted in orange`
      );
    }
  } finally {
    hideLoading();
  }
});

btnFillGaps.addEventListener('click', async () => {
  const mesh = editor.selectedObject;
  if (!mesh?.isMesh) return;

  const maxHoleEdges = parseInt(sliderMaxHole.value, 10);
  const smoothCap = chkSmoothCap.checked;

  const res = await runUndoableGeometryOp(mesh, 'Fill Open Gaps', (targetMesh) => {
    const out = fillMeshGaps(targetMesh.geometry, { maxHoleEdges, smoothCap });
    if (out.filledHoles === 0) {
      return out;
    }
    editor.selectedFaceMask = null;
    editor.ensureFaceMaskForMesh(targetMesh);
    editor.updateRegionHighlight();
    return out;
  });

  if (!res) return;

  const postScan = scanOpenGaps(mesh.geometry);
  if (postScan.boundaryEdgeCount === 0) {
    gapStatusPill.textContent = 'Watertight (0 gaps)';
    gapStatusPill.className = 'pill pill-ok';
    editor.hideGapHighlightLines();
  } else {
    gapStatusPill.textContent = `${postScan.loops.length} left (${postScan.boundaryEdgeCount}e)`;
    gapStatusPill.className = 'pill pill-warn';
    editor.showGapHighlightLines(mesh, postScan.edgeSegments);
  }

  if (res.filledHoles > 0) {
    showToast(`Filled ${res.filledHoles} gap(s) (+${res.addedTriangles.toLocaleString()} triangles)`);
  } else {
    showToast(
      postScan.boundaryEdgeCount === 0
        ? 'No open gaps to fill — mesh is already watertight!'
        : `No gaps <= ${maxHoleEdges} edges found (increase Max Hole Size slider if needed).`
    );
  }
});

btnWeldVerts.addEventListener('click', async () => {
  const mesh = editor.selectedObject;
  if (!mesh?.isMesh) return;

  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox;
  const ext = Math.max(
    bb.max.x - bb.min.x,
    bb.max.y - bb.min.y,
    bb.max.z - bb.min.z,
    1e-4
  );
  const tol = ext * 1e-4;

  const res = await runUndoableGeometryOp(mesh, 'Weld Seam Vertices', (targetMesh) => {
    const out = weldCloseVertices(targetMesh.geometry, tol);
    editor.selectedFaceMask = null;
    editor.ensureFaceMaskForMesh(targetMesh);
    editor.updateRegionHighlight();
    return out;
  });

  if (res) {
    resetGapStatusPill();
    editor.hideGapHighlightLines();
    showToast(`Welded ${res.mergedCount.toLocaleString()} duplicate/seam vertices`);
  }
});

btnCleanIslands.addEventListener('click', async () => {
  const mesh = editor.selectedObject;
  if (!mesh?.isMesh) return;

  const res = await runUndoableGeometryOp(mesh, 'Remove Floating Debris', (targetMesh) => {
    const out = removeFloatingIslands(targetMesh.geometry, 0.02);
    if (out.removedFaces === 0) return out;
    editor.selectedFaceMask = null;
    editor.ensureFaceMaskForMesh(targetMesh);
    editor.updateRegionHighlight();
    return out;
  });

  if (res) {
    if (res.removedFaces > 0) {
      showToast(
        `Removed ${res.removedIslands} floating debris island(s) (${res.removedFaces.toLocaleString()} faces)`
      );
    } else {
      showToast('No disconnected floating debris found.');
    }
  }
});

// ========================
// SCENE HIERARCHY & NODES
// ========================
function renderHierarchyTree() {
  hierarchyTreeEl.innerHTML = '';
  if (editor.assetRoot.children.length === 0) {
    hierarchyTreeEl.innerHTML = '<div class="empty-hint">No model loaded</div>';
    return;
  }

  const buildRows = (node, depth = 0) => {
    if (node.userData?.isEditorHelper) return;

    const row = document.createElement('div');
    row.className = 'tree-item';
    if (node === editor.selectedObject) row.classList.add('selected');
    if (!node.visible) row.classList.add('hidden-node');
    row.style.paddingLeft = `${6 + depth * 12}px`;

    const left = document.createElement('div');
    left.className = 'tree-label-wrap';

    const tag = document.createElement('span');
    const isMesh = Boolean(node.isMesh || node.isPoints);
    tag.className = `node-tag ${isMesh ? 'mesh' : ''}`;
    tag.textContent = node.isMesh ? 'MESH' : node.isPoints ? 'PTS' : 'GRP';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'tree-name';
    nameSpan.textContent = node.name || (isMesh ? 'Unnamed Mesh' : 'Group');

    left.append(tag, nameSpan);

    const eyeBtn = document.createElement('button');
    eyeBtn.className = 'eye-btn';
    eyeBtn.title = node.visible ? 'Hide node' : 'Show node';
    eyeBtn.textContent = node.visible ? '👁' : '—';
    eyeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextVis = !node.visible;
      history.push({
        label: `${nextVis ? 'Show' : 'Hide'} ${node.name || 'Node'}`,
        apply: () => {
          node.visible = nextVis;
          editor.refreshHelpers();
          renderHierarchyTree();
        },
        undo: () => {
          node.visible = !nextVis;
          editor.refreshHelpers();
          renderHierarchyTree();
        },
      });
    });

    row.append(left, eyeBtn);
    row.addEventListener('click', () => {
      editor.selectObject(node);
    });

    hierarchyTreeEl.appendChild(row);
    for (const child of node.children) {
      buildRows(child, depth + 1);
    }
  };

  for (const rootChild of editor.assetRoot.children) {
    buildRows(rootChild, 0);
  }
}

// ========================
// SCENE MATERIALS PALETTE
// ========================
function renderMaterialPalette() {
  const entries = collectSceneMaterials(editor.assetRoot);
  matCountPill.textContent = String(entries.length);
  materialPaletteEl.innerHTML = '';

  if (entries.length === 0) {
    materialPaletteEl.innerHTML = '<div class="empty-hint">No materials</div>';
    return;
  }

  for (const { material, usageCount, meshes } of entries) {
    const chip = document.createElement('div');
    chip.className = 'mat-chip';
    if (material === activeMaterial) chip.classList.add('active');

    const swatch = document.createElement('span');
    swatch.className = 'mat-swatch';
    const hex = material.color ? `#${material.color.getHexString()}` : '#cccccc';
    swatch.style.backgroundColor = hex;
    if (material.map) {
      const preview = textureToDataUrl(material.map, 48);
      if (preview) swatch.style.backgroundImage = `url(${preview.dataUrl})`;
    }

    const nameEl = document.createElement('span');
    nameEl.className = 'mat-chip-name';
    nameEl.textContent = material.name || 'Material';

    const metaEl = document.createElement('span');
    metaEl.className = 'mat-chip-meta';
    metaEl.textContent = `${usageCount}m`;

    chip.append(swatch, nameEl, metaEl);
    chip.addEventListener('click', () => {
      activeMaterial = material;
      activeMatSlotIndex = 0;
      if (meshes.length > 0 && (!editor.selectedObject || !meshes.includes(editor.selectedObject))) {
        editor.selectObject(meshes[0]);
      } else {
        renderMaterialPalette();
        populateMaterialEditor();
      }
      activateTab('material');
    });

    materialPaletteEl.appendChild(chip);
  }
}

// ========================
// SELECTION & TRANSFORM UI
// ========================
function syncSelectionUI(selectedObj) {
  const hasNode = Boolean(selectedObj && selectedObj !== editor.assetRoot);
  const isMesh = Boolean(selectedObj?.isMesh);

  btnFocusNode.disabled = !hasNode;
  btnDupNode.disabled = !hasNode;
  btnDelNode.disabled = !hasNode;

  noMeshOpsState.classList.toggle('hidden', isMesh);
  meshOpsForm.classList.toggle('hidden', !isMesh);

  noNodeState.classList.toggle('hidden', hasNode);
  nodeTransformForm.classList.toggle('hidden', !hasNode);

  if (isMesh) {
    const totalTris = editor.selectedFaceMask ? editor.selectedFaceMask.length : 0;
    updateRegionSelectionBadge(editor.selectedFaceCount, totalTris);
  } else {
    updateRegionSelectionBadge(0, 0);
  }

  if (hasNode) {
    nodeNameInput.value = selectedObj.name || '';
    populateTransformInputs(selectedObj);

    const matBearer = selectedObj.material
      ? selectedObj
      : editor.findFirstMesh(selectedObj);

    if (matBearer && matBearer.material) {
      if (Array.isArray(matBearer.material)) {
        activeMatSlotIndex = Math.min(activeMatSlotIndex, matBearer.material.length - 1);
        activeMaterial = matBearer.material[activeMatSlotIndex];
        meshSlotRow.classList.remove('hidden');
        meshMatSlotSelect.innerHTML = '';
        matBearer.material.forEach((m, idx) => {
          const opt = document.createElement('option');
          opt.value = String(idx);
          opt.textContent = `${idx}: ${m?.name || 'Material'}`;
          opt.selected = idx === activeMatSlotIndex;
          meshMatSlotSelect.appendChild(opt);
        });
      } else {
        activeMatSlotIndex = 0;
        activeMaterial = matBearer.material;
        meshSlotRow.classList.add('hidden');
      }
    }
  } else {
    meshSlotRow.classList.add('hidden');
    const allMats = collectSceneMaterials(editor.assetRoot).map((e) => e.material);
    if (!allMats.includes(activeMaterial)) {
      activeMaterial = allMats[0] || null;
    }
  }

  renderHierarchyTree();
  renderMaterialPalette();
  populateMaterialEditor();
}

function populateTransformInputs(obj) {
  if (!obj) return;
  const r2d = THREE.MathUtils.radToDeg;
  posX.value = Number(obj.position.x.toFixed(4));
  posY.value = Number(obj.position.y.toFixed(4));
  posZ.value = Number(obj.position.z.toFixed(4));

  rotX.value = Number(r2d(obj.rotation.x).toFixed(2));
  rotY.value = Number(r2d(obj.rotation.y).toFixed(2));
  rotZ.value = Number(r2d(obj.rotation.z).toFixed(2));

  sclX.value = Number(obj.scale.x.toFixed(4));
  sclY.value = Number(obj.scale.y.toFixed(4));
  sclZ.value = Number(obj.scale.z.toFixed(4));
}

function commitNumericTransform(mutator, label = 'Edit Transform') {
  const obj = editor.selectedObject;
  if (!obj) return;
  const before = editor.snapshotTransform(obj);
  mutator(obj);
  obj.updateMatrixWorld(true);
  const after = editor.snapshotTransform(obj);

  editor.refreshHelpers();
  populateTransformInputs(obj);
  refreshSceneStatsOnly();

  history.push(
    {
      label,
      coalesceKey: `trs-${obj.uuid}-${label}`,
      apply: () => {
        editor.applyTransformSnapshot(obj, after);
        populateTransformInputs(obj);
        refreshSceneStatsOnly();
      },
      undo: () => {
        editor.applyTransformSnapshot(obj, before);
        populateTransformInputs(obj);
        refreshSceneStatsOnly();
      },
    },
    true
  );
}

// ========================
// PBR MATERIAL & TEXTURES
// ========================
function populateMaterialEditor() {
  const mat = activeMaterial;
  if (!mat) {
    noMaterialState.classList.remove('hidden');
    materialEditorForm.classList.add('hidden');
    return;
  }

  noMaterialState.classList.add('hidden');
  materialEditorForm.classList.remove('hidden');

  const entries = collectSceneMaterials(editor.assetRoot);
  const entry = entries.find((e) => e.material === mat);
  const count = entry ? entry.usageCount : 1;
  matSharedBadge.textContent = count === 1 ? '1 mesh' : `Shared (${count})`;
  btnMakeUnique.disabled = !(editor.selectedObject?.isMesh && count > 1);

  matNameInput.value = mat.name || '';
  matPresetSelect.value = '';

  const baseHex = mat.color ? `#${mat.color.getHexString()}` : '#ffffff';
  matColorInput.value = baseHex;
  matColorHex.value = baseHex;

  const metal = mat.metalness ?? 0;
  matMetalness.value = metal;
  valMetalness.textContent = metal.toFixed(2);
  matMetalness.disabled = !('metalness' in mat);

  const rough = mat.roughness ?? 0.5;
  matRoughness.value = rough;
  valRoughness.textContent = rough.toFixed(2);
  matRoughness.disabled = !('roughness' in mat);

  const emHex = mat.emissive ? `#${mat.emissive.getHexString()}` : '#000000';
  matEmissiveInput.value = emHex;
  matEmissiveHex.value = emHex;
  matEmissiveInput.disabled = !('emissive' in mat);
  matEmissiveHex.disabled = !('emissive' in mat);

  const emInt = mat.emissiveIntensity ?? 1;
  matEmissiveInt.value = emInt;
  valEmissiveInt.textContent = emInt.toFixed(2);
  matEmissiveInt.disabled = !('emissiveIntensity' in mat);

  const op = mat.opacity ?? 1;
  matOpacity.value = op;
  valOpacity.textContent = op.toFixed(2);

  const at = mat.alphaTest ?? 0;
  matAlphaTest.value = at;
  valAlphaTest.textContent = at.toFixed(2);

  matTransparent.checked = Boolean(mat.transparent);
  matDoubleSided.checked = mat.side === THREE.DoubleSide;
  matFlatShading.checked = Boolean(mat.flatShading);
  matVertexColors.checked = Boolean(mat.vertexColors);

  const firstTex = TEXTURE_SLOTS.map((s) => mat[s.key]).find(Boolean);
  matUvRx.value = firstTex ? Number(firstTex.repeat.x.toFixed(2)) : 1;
  matUvRy.value = firstTex ? Number(firstTex.repeat.y.toFixed(2)) : 1;

  renderTextureSlots(mat);
}

function renderTextureSlots(mat) {
  textureSlotsContainer.innerHTML = '';

  const packedMR =
    mat.roughnessMap && mat.metalnessMap && mat.roughnessMap === mat.metalnessMap;

  for (const slot of TEXTURE_SLOTS) {
    if (!(slot.key in mat)) continue;
    const tex = mat[slot.key];

    const card = document.createElement('div');
    card.className = 'tex-card';

    const mainRow = document.createElement('div');
    mainRow.className = 'tex-card-main';

    const thumb = document.createElement('div');
    thumb.className = 'tex-thumb';
    thumb.title = `Click or drop image to set ${slot.label}`;

    let previewInfo = null;
    if (tex) {
      previewInfo = textureToDataUrl(tex, 96);
      if (previewInfo) {
        const img = document.createElement('img');
        img.src = previewInfo.dataUrl;
        img.alt = slot.label;
        thumb.appendChild(img);
      } else {
        thumb.innerHTML = '<span class="tex-thumb-empty">TEX</span>';
      }
    } else {
      thumb.innerHTML = '<span class="tex-thumb-empty">+</span>';
    }

    thumb.addEventListener('click', () => triggerTextureSlotPicker(slot));

    const info = document.createElement('div');
    info.className = 'tex-info';

    const titleEl = document.createElement('div');
    titleEl.className = 'tex-slot-title';
    titleEl.textContent = slot.label;

    const metaEl = document.createElement('div');
    metaEl.className = 'tex-meta';
    if (tex) {
      const dims = previewInfo ? `${previewInfo.width}×${previewInfo.height}` : 'Loaded';
      const packedNote =
        packedMR && (slot.key === 'roughnessMap' || slot.key === 'metalnessMap')
          ? ' · Packed MR'
          : '';
      metaEl.textContent = `${dims}${tex.name ? ` · ${tex.name}` : ''}${packedNote}`;
    } else {
      metaEl.textContent = slot.hint;
    }

    info.append(titleEl, metaEl);

    const actions = document.createElement('div');
    actions.className = 'tex-actions';

    const replaceBtn = document.createElement('button');
    replaceBtn.className = 'btn btn-secondary btn-xs';
    replaceBtn.textContent = tex ? 'Swap' : 'Load';
    replaceBtn.title = `Choose image for ${slot.label}`;
    replaceBtn.addEventListener('click', () => triggerTextureSlotPicker(slot));
    actions.appendChild(replaceBtn);

    if (tex) {
      const flipBtn = document.createElement('button');
      flipBtn.className = 'btn btn-secondary btn-xs';
      flipBtn.textContent = tex.flipY ? 'FlipY:On' : 'FlipY:Off';
      flipBtn.title = 'Toggle vertical UV orientation (glTF uses FlipY:Off)';
      flipBtn.addEventListener('click', () => {
        const prev = tex.flipY;
        history.push({
          label: `FlipY ${slot.label}`,
          apply: () => {
            tex.flipY = !prev;
            tex.needsUpdate = true;
            populateMaterialEditor();
          },
          undo: () => {
            tex.flipY = prev;
            tex.needsUpdate = true;
            populateMaterialEditor();
          },
        });
      });

      const dlBtn = document.createElement('button');
      dlBtn.className = 'btn btn-secondary btn-xs';
      dlBtn.textContent = '↓';
      dlBtn.title = 'Extract & download full-resolution PNG texture';
      dlBtn.addEventListener('click', () => {
        const full = textureToDataUrl(tex, 8192);
        if (!full) {
          showToast('Cannot extract compressed GPU texture directly.', true);
          return;
        }
        const a = document.createElement('a');
        a.href = full.dataUrl;
        a.download = `${(mat.name || 'material').replace(/\s+/g, '_')}_${slot.short.toLowerCase()}.png`;
        a.click();
      });

      const clearBtn = document.createElement('button');
      clearBtn.className = 'btn btn-danger-outline btn-xs';
      clearBtn.textContent = '✕';
      clearBtn.title = `Clear ${slot.label}`;
      clearBtn.addEventListener('click', () => {
        const oldTex = mat[slot.key];
        history.push({
          label: `Clear ${slot.label}`,
          apply: () => {
            mat[slot.key] = null;
            mat.needsUpdate = true;
            populateMaterialEditor();
            renderMaterialPalette();
          },
          undo: () => {
            mat[slot.key] = oldTex;
            mat.needsUpdate = true;
            populateMaterialEditor();
            renderMaterialPalette();
          },
        });
      });

      actions.append(flipBtn, dlBtn, clearBtn);
    }

    mainRow.append(thumb, info, actions);
    card.appendChild(mainRow);

    if (tex && slot.hasScale && mat.normalScale) {
      const wrap = document.createElement('div');
      wrap.className = 'slider-row tex-extra-slider';
      const curScale = mat.normalScale.x;
      wrap.innerHTML = `
        <label>Normal Strength <span>${curScale.toFixed(2)}</span></label>
        <input type="range" min="0" max="3" step="0.05" value="${curScale}" />
      `;
      const rng = wrap.querySelector('input');
      const valSpan = wrap.querySelector('span');
      rng.addEventListener('input', (e) => {
        const nextVal = parseFloat(e.target.value);
        const beforeVal = mat.normalScale.x;
        valSpan.textContent = nextVal.toFixed(2);
        mat.normalScale.set(nextVal, nextVal);
        history.push(
          {
            label: 'Normal Strength',
            coalesceKey: `${mat.uuid}-normalScale`,
            apply: () => {
              mat.normalScale.set(nextVal, nextVal);
              populateMaterialEditor();
            },
            undo: () => {
              mat.normalScale.set(beforeVal, beforeVal);
              populateMaterialEditor();
            },
          },
          true
        );
      });
      card.appendChild(wrap);
    }

    if (tex && slot.hasIntensity) {
      const wrap = document.createElement('div');
      wrap.className = 'slider-row tex-extra-slider';
      const curInt = mat.aoMapIntensity ?? 1;
      wrap.innerHTML = `
        <label>AO Strength <span>${curInt.toFixed(2)}</span></label>
        <input type="range" min="0" max="2" step="0.05" value="${curInt}" />
      `;
      const rng = wrap.querySelector('input');
      const valSpan = wrap.querySelector('span');
      rng.addEventListener('input', (e) => {
        const nextVal = parseFloat(e.target.value);
        const beforeVal = mat.aoMapIntensity ?? 1;
        valSpan.textContent = nextVal.toFixed(2);
        mat.aoMapIntensity = nextVal;
        history.push(
          {
            label: 'AO Strength',
            coalesceKey: `${mat.uuid}-aoInt`,
            apply: () => {
              mat.aoMapIntensity = nextVal;
              populateMaterialEditor();
            },
            undo: () => {
              mat.aoMapIntensity = beforeVal;
              populateMaterialEditor();
            },
          },
          true
        );
      });
      card.appendChild(wrap);
    }

    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      card.classList.add('drag-hover');
    });
    card.addEventListener('dragleave', (e) => {
      e.stopPropagation();
      card.classList.remove('drag-hover');
    });
    card.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      card.classList.remove('drag-hover');
      dropOverlayEl.classList.add('hidden');
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        await assignTextureFileToSlot(mat, slot, file);
      }
    });

    textureSlotsContainer.appendChild(card);
  }
}

function triggerTextureSlotPicker(slot) {
  pendingTextureSlotDef = slot;
  textureFileInput.value = '';
  textureFileInput.click();
}

async function assignTextureFileToSlot(mat, slot, file) {
  if (!mat || !file) return;
  try {
    const existingTex = TEXTURE_SLOTS.map((s) => mat[s.key]).find(Boolean);
    const defaultFlipY = existingTex ? existingTex.flipY : !editor.isGltfOrigin;

    const newTex = await loadTextureForSlot(file, slot, defaultFlipY);
    if (existingTex) {
      newTex.repeat.copy(existingTex.repeat);
      newTex.offset.copy(existingTex.offset);
    }

    const oldTex = mat[slot.key];
    history.push({
      label: `Set ${slot.label}`,
      apply: () => {
        mat[slot.key] = newTex;
        mat.needsUpdate = true;
        populateMaterialEditor();
        renderMaterialPalette();
      },
      undo: () => {
        mat[slot.key] = oldTex;
        mat.needsUpdate = true;
        populateMaterialEditor();
        renderMaterialPalette();
      },
    });
    showToast(`Updated ${slot.label} (${file.name})`);
  } catch (err) {
    console.error(err);
    showToast(`Failed to load texture: ${err?.message || 'Invalid image'}`, true);
  }
}

textureFileInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (file && activeMaterial && pendingTextureSlotDef) {
    await assignTextureFileToSlot(activeMaterial, pendingTextureSlotDef, file);
  }
  pendingTextureSlotDef = null;
});

function setMatPropUndoable(prop, newValue, label, needsShaderUpdate = false) {
  const mat = activeMaterial;
  if (!mat) return;
  const oldValue = mat[prop];
  if (oldValue === newValue) return;

  mat[prop] = newValue;
  if (needsShaderUpdate) mat.needsUpdate = true;

  history.push(
    {
      label,
      coalesceKey: `${mat.uuid}-${prop}`,
      apply: () => {
        mat[prop] = newValue;
        if (needsShaderUpdate) mat.needsUpdate = true;
        populateMaterialEditor();
        renderMaterialPalette();
      },
      undo: () => {
        mat[prop] = oldValue;
        if (needsShaderUpdate) mat.needsUpdate = true;
        populateMaterialEditor();
        renderMaterialPalette();
      },
    },
    true
  );
}

function setMatColorUndoable(prop, hexStr, label) {
  const mat = activeMaterial;
  if (!mat || !mat[prop]) return;
  if (!/^#[0-9a-fA-F]{6}$/.test(hexStr)) return;

  const oldHex = `#${mat[prop].getHexString()}`;
  if (oldHex.toLowerCase() === hexStr.toLowerCase()) return;

  mat[prop].set(hexStr);
  renderMaterialPalette();

  history.push(
    {
      label,
      coalesceKey: `${mat.uuid}-${prop}`,
      apply: () => {
        mat[prop].set(hexStr);
        populateMaterialEditor();
        renderMaterialPalette();
      },
      undo: () => {
        mat[prop].set(oldHex);
        populateMaterialEditor();
        renderMaterialPalette();
      },
    },
    true
  );
}

meshMatSlotSelect.addEventListener('change', (e) => {
  activeMatSlotIndex = Number(e.target.value);
  if (editor.selectedObject && Array.isArray(editor.selectedObject.material)) {
    activeMaterial = editor.selectedObject.material[activeMatSlotIndex];
    renderMaterialPalette();
    populateMaterialEditor();
  }
});

matNameInput.addEventListener('change', (e) => {
  const next = e.target.value.trim() || 'Material';
  setMatPropUndoable('name', next, 'Rename Material');
  renderMaterialPalette();
});

btnMakeUnique.addEventListener('click', () => {
  const mesh = editor.selectedObject;
  if (!mesh?.isMesh) return;
  const op = makeMeshMaterialUnique(mesh, activeMatSlotIndex);
  if (!op) return;

  history.push({
    label: `Clone Material on ${mesh.name || 'Mesh'}`,
    apply: () => {
      op.apply();
      activeMaterial = op.newMaterial;
      renderMaterialPalette();
      populateMaterialEditor();
      refreshSceneStatsOnly();
    },
    undo: () => {
      op.undo();
      activeMaterial = op.oldMaterial;
      renderMaterialPalette();
      populateMaterialEditor();
      refreshSceneStatsOnly();
    },
  });
  showToast(`Created unique material "${op.newMaterial.name}"`);
});

matPresetSelect.addEventListener('change', (e) => {
  const preset = PBR_PRESETS[e.target.value];
  const mat = activeMaterial;
  if (!preset || !mat) return;

  const prev = {
    color: mat.color ? mat.color.getHex() : 0xffffff,
    metalness: mat.metalness ?? 0,
    roughness: mat.roughness ?? 0.5,
    emissive: mat.emissive ? mat.emissive.getHex() : 0x000000,
    emissiveIntensity: mat.emissiveIntensity ?? 1,
  };

  history.push({
    label: `Apply ${preset.label} Preset`,
    apply: () => {
      if (mat.color) mat.color.setHex(preset.color);
      if ('metalness' in mat) mat.metalness = preset.metalness;
      if ('roughness' in mat) mat.roughness = preset.roughness;
      if (mat.emissive) mat.emissive.setHex(preset.emissive);
      if ('emissiveIntensity' in mat) mat.emissiveIntensity = preset.emissiveIntensity;
      populateMaterialEditor();
      renderMaterialPalette();
    },
    undo: () => {
      if (mat.color) mat.color.setHex(prev.color);
      if ('metalness' in mat) mat.metalness = prev.metalness;
      if ('roughness' in mat) mat.roughness = prev.roughness;
      if (mat.emissive) mat.emissive.setHex(prev.emissive);
      if ('emissiveIntensity' in mat) mat.emissiveIntensity = prev.emissiveIntensity;
      populateMaterialEditor();
      renderMaterialPalette();
    },
  });
});

matColorInput.addEventListener('input', (e) => {
  matColorHex.value = e.target.value;
  setMatColorUndoable('color', e.target.value, 'Base Color');
});
matColorHex.addEventListener('change', (e) => {
  const v = e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`;
  if (/^#[0-9a-fA-F]{6}$/.test(v)) {
    matColorInput.value = v;
    setMatColorUndoable('color', v, 'Base Color');
  } else {
    populateMaterialEditor();
  }
});

matMetalness.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  valMetalness.textContent = v.toFixed(2);
  setMatPropUndoable('metalness', v, 'Metalness');
});

matRoughness.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  valRoughness.textContent = v.toFixed(2);
  setMatPropUndoable('roughness', v, 'Roughness');
});

matEmissiveInput.addEventListener('input', (e) => {
  matEmissiveHex.value = e.target.value;
  setMatColorUndoable('emissive', e.target.value, 'Emissive Color');
});
matEmissiveHex.addEventListener('change', (e) => {
  const v = e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`;
  if (/^#[0-9a-fA-F]{6}$/.test(v)) {
    matEmissiveInput.value = v;
    setMatColorUndoable('emissive', v, 'Emissive Color');
  } else {
    populateMaterialEditor();
  }
});

matEmissiveInt.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  valEmissiveInt.textContent = v.toFixed(2);
  setMatPropUndoable('emissiveIntensity', v, 'Emissive Strength');
});

matOpacity.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  valOpacity.textContent = v.toFixed(2);
  if (activeMaterial && v < 1 && !activeMaterial.transparent) {
    activeMaterial.transparent = true;
    matTransparent.checked = true;
    activeMaterial.needsUpdate = true;
  }
  setMatPropUndoable('opacity', v, 'Opacity');
});

matAlphaTest.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  valAlphaTest.textContent = v.toFixed(2);
  setMatPropUndoable('alphaTest', v, 'Alpha Cutout', true);
});

matTransparent.addEventListener('change', (e) => {
  setMatPropUndoable('transparent', e.target.checked, 'Transparency', true);
});

matDoubleSided.addEventListener('change', (e) => {
  const nextSide = e.target.checked ? THREE.DoubleSide : THREE.FrontSide;
  setMatPropUndoable('side', nextSide, 'Double-Sided', true);
});

matFlatShading.addEventListener('change', (e) => {
  setMatPropUndoable('flatShading', e.target.checked, 'Flat Shading', true);
});

matVertexColors.addEventListener('change', (e) => {
  setMatPropUndoable('vertexColors', e.target.checked, 'Vertex Colors', true);
});

function updateMaterialUVRepeat() {
  const mat = activeMaterial;
  if (!mat) return;
  const rx = Math.max(0.01, parseFloat(matUvRx.value) || 1);
  const ry = Math.max(0.01, parseFloat(matUvRy.value) || 1);

  const textures = TEXTURE_SLOTS.map((s) => mat[s.key]).filter(Boolean);
  if (textures.length === 0) return;

  const prevRepeats = new Map(textures.map((t) => [t, t.repeat.clone()]));
  history.push({
    label: 'UV Repeat',
    coalesceKey: `${mat.uuid}-uv-repeat`,
    apply: () => {
      textures.forEach((t) => {
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = THREE.RepeatWrapping;
        t.repeat.set(rx, ry);
        t.needsUpdate = true;
      });
    },
    undo: () => {
      prevRepeats.forEach((rep, t) => {
        t.repeat.copy(rep);
        t.needsUpdate = true;
      });
      populateMaterialEditor();
    },
  });
}

matUvRx.addEventListener('change', updateMaterialUVRepeat);
matUvRy.addEventListener('change', updateMaterialUVRepeat);

// ========================
// TRANSFORM INPUT EVENTS
// ========================
nodeNameInput.addEventListener('change', (e) => {
  const obj = editor.selectedObject;
  if (!obj) return;
  const oldName = obj.name;
  const newName = e.target.value.trim() || 'Node';
  if (oldName === newName) return;

  history.push({
    label: 'Rename Node',
    apply: () => {
      obj.name = newName;
      nodeNameInput.value = newName;
      renderHierarchyTree();
    },
    undo: () => {
      obj.name = oldName;
      nodeNameInput.value = oldName;
      renderHierarchyTree();
    },
  });
});

[posX, posY, posZ].forEach((inp) => {
  inp.addEventListener('change', () => {
    commitNumericTransform((obj) => {
      obj.position.set(
        parseFloat(posX.value) || 0,
        parseFloat(posY.value) || 0,
        parseFloat(posZ.value) || 0
      );
    }, 'Position');
  });
});

[rotX, rotY, rotZ].forEach((inp) => {
  inp.addEventListener('change', () => {
    const d2r = THREE.MathUtils.degToRad;
    commitNumericTransform((obj) => {
      obj.rotation.set(
        d2r(parseFloat(rotX.value) || 0),
        d2r(parseFloat(rotY.value) || 0),
        d2r(parseFloat(rotZ.value) || 0)
      );
    }, 'Rotation');
  });
});

[sclX, sclY, sclZ].forEach((inp, axisIdx) => {
  inp.addEventListener('change', () => {
    commitNumericTransform((obj) => {
      const nextVal = Math.max(0.0001, parseFloat(inp.value) || 1);
      if (chkUniformScale.checked) {
        const prevAxis = axisIdx === 0 ? obj.scale.x : axisIdx === 1 ? obj.scale.y : obj.scale.z;
        const ratio = prevAxis > 0 ? nextVal / prevAxis : 1;
        obj.scale.multiplyScalar(ratio);
      } else {
        obj.scale.set(
          Math.max(0.0001, parseFloat(sclX.value) || 1),
          Math.max(0.0001, parseFloat(sclY.value) || 1),
          Math.max(0.0001, parseFloat(sclZ.value) || 1)
        );
      }
    }, 'Scale');
  });
});

btnDropFloor.addEventListener('click', () => {
  const obj = editor.selectedObject;
  if (!obj) return;
  commitNumericTransform((target) => {
    target.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(target);
    if (!box.isEmpty()) {
      const worldDelta = new THREE.Vector3(0, -box.min.y, 0);
      if (target.parent) {
        const parentQuatInv = new THREE.Quaternion();
        const parentScale = new THREE.Vector3();
        target.parent.getWorldQuaternion(parentQuatInv).invert();
        target.parent.getWorldScale(parentScale);
        worldDelta.applyQuaternion(parentQuatInv).divide(parentScale);
      }
      target.position.add(worldDelta);
    }
  }, 'Drop to Floor');
});

btnCenterXZ.addEventListener('click', () => {
  const obj = editor.selectedObject;
  if (!obj) return;
  commitNumericTransform((target) => {
    target.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(target);
    if (!box.isEmpty()) {
      const center = new THREE.Vector3();
      box.getCenter(center);
      const worldDelta = new THREE.Vector3(-center.x, 0, -center.z);
      if (target.parent) {
        const parentQuatInv = new THREE.Quaternion();
        const parentScale = new THREE.Vector3();
        target.parent.getWorldQuaternion(parentQuatInv).invert();
        target.parent.getWorldScale(parentScale);
        worldDelta.applyQuaternion(parentQuatInv).divide(parentScale);
      }
      target.position.add(worldDelta);
    }
  }, 'Center X/Z');
});

btnNormalizeSize.addEventListener('click', () => {
  const obj = editor.selectedObject;
  if (!obj) return;
  commitNumericTransform((target) => {
    target.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(target);
    const size = new THREE.Vector3();
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z);
    if (maxDim > 0) {
      target.scale.multiplyScalar(1.0 / maxDim);
    }
  }, 'Normalize 1m');
  editor.focusSelectedOrScene();
});

btnResetTransform.addEventListener('click', () => {
  commitNumericTransform((target) => {
    target.position.set(0, 0, 0);
    target.rotation.set(0, 0, 0);
    target.scale.set(1, 1, 1);
  }, 'Reset Transform');
});

// ========================
// NODE ADD / DUP / DELETE
// ========================
addPrimitiveSelect.addEventListener('change', (e) => {
  const kind = e.target.value;
  if (!kind) return;
  addPrimitiveSelect.value = '';

  const mesh = editor.createPrimitive(kind);
  history.push({
    label: `Add ${mesh.name}`,
    apply: () => {
      editor.assetRoot.add(mesh);
      editor.selectObject(mesh);
      refreshAllPanels();
    },
    undo: () => {
      editor.assetRoot.remove(mesh);
      if (editor.selectedObject === mesh) editor.selectObject(null);
      refreshAllPanels();
    },
  });
});

function duplicateSelectedNode() {
  const obj = editor.selectedObject;
  if (!obj || !obj.parent) return;
  const parent = obj.parent;
  const clone = obj.clone(true);
  if (clone.isMesh && obj.geometry) {
    clone.geometry = obj.geometry.clone();
  }
  clone.name = `${obj.name || 'Node'}_Copy`;
  clone.position.x += Math.max(editor.modelRadius * 0.15, 0.1);

  history.push({
    label: `Duplicate ${obj.name || 'Node'}`,
    apply: () => {
      parent.add(clone);
      editor.selectObject(clone);
      refreshAllPanels();
    },
    undo: () => {
      parent.remove(clone);
      if (editor.selectedObject === clone) editor.selectObject(obj);
      refreshAllPanels();
    },
  });
}

function deleteSelectedNode() {
  const obj = editor.selectedObject;
  if (!obj || !obj.parent) return;
  const parent = obj.parent;
  const index = parent.children.indexOf(obj);

  history.push({
    label: `Delete ${obj.name || 'Node'}`,
    apply: () => {
      parent.remove(obj);
      editor.selectObject(null);
      refreshAllPanels();
    },
    undo: () => {
      parent.children.splice(index, 0, obj);
      obj.parent = parent;
      editor.selectObject(obj);
      refreshAllPanels();
    },
  });
}

btnFocusNode.addEventListener('click', () => editor.focusSelectedOrScene());
btnDupNode.addEventListener('click', duplicateSelectedNode);
btnDelNode.addEventListener('click', deleteSelectedNode);

// ========================
// FILE OPEN / MERGE / SAVE
// ========================
async function openFiles(files, merge = false) {
  if (!files || files.length === 0) return;
  showLoading(
    `${merge ? 'Importing' : 'Opening'} ${files.length === 1 ? files[0].name : `${files.length} files`}...`
  );
  try {
    const asset = await loadAssetFromFiles(files);
    if (merge && editor.assetRoot.children.length > 0) {
      const parent = editor.assetRoot;
      const importedObj = asset.object;
      editor.mergeModel(importedObj, asset.animations, asset.cleanup);
      history.push(
        {
          label: `Import ${asset.name}`,
          apply: () => {
            if (!importedObj.parent) parent.add(importedObj);
            editor.selectObject(importedObj);
            refreshAllPanels();
          },
          undo: () => {
            parent.remove(importedObj);
            if (editor.selectedObject === importedObj) editor.selectObject(null);
            refreshAllPanels();
          },
        },
        true
      );
      refreshAllPanels();
      showToast(`Merged ${asset.name} into scene`);
    } else {
      currentAssetName = asset.name;
      currentFormat = asset.format;
      history.clear();
      editor.setModel(asset.object, asset.animations, asset.cleanup, asset.isGltfOrigin);
      exportFilenameInput.value = suggestExportFilename(exportFormatSelect.value);
      refreshAllPanels();
      showToast(`Opened ${asset.name}`);
    }
  } catch (err) {
    console.error(err);
    showToast(err?.message || 'Failed to load 3D asset.', true);
  } finally {
    hideLoading();
  }
}

async function openUrl(url) {
  showLoading(`Loading ${url}...`);
  try {
    const asset = await loadAssetFromUrl(url);
    currentAssetName = asset.name;
    currentFormat = asset.format;
    history.clear();
    editor.setModel(asset.object, asset.animations, asset.cleanup, asset.isGltfOrigin);
    exportFilenameInput.value = suggestExportFilename(exportFormatSelect.value);
    refreshAllPanels();
  } catch (err) {
    console.error(err);
    showToast(err?.message || `Failed to load ${url}`, true);
  } finally {
    hideLoading();
  }
}

function loadDemo() {
  currentAssetName = 'relic_power_core.glb';
  currentFormat = 'DEMO';
  history.clear();
  editor.loadDemoAsset();
  exportFilenameInput.value = suggestExportFilename(exportFormatSelect.value);
  refreshAllPanels();
  showToast('Loaded editable demo (tip: select Energy_Core and try Scan & Fill Gaps!)');
}

async function performExport({ useSaveAsPicker = false, quickGlb = false } = {}) {
  if (editor.assetRoot.children.length === 0) {
    showToast('Nothing to export — open or add a 3D model first.', true);
    return;
  }

  const format = quickGlb ? 'glb' : exportFormatSelect.value;
  const binary = format === 'glb';
  let filename = quickGlb
    ? suggestExportFilename('glb')
    : exportFilenameInput.value.trim() || suggestExportFilename(format);

  if (!filename.toLowerCase().endsWith(`.${format}`)) {
    filename = `${filename.replace(/\.[^.]+$/, '')}.${format}`;
  }

  const maxTexVal = quickGlb ? Infinity : Number(exportTexSizeSelect.value);
  const onlyVisible = quickGlb ? true : exportOnlyVisibleChk.checked;

  exportPopover.classList.add('hidden');
  showLoading(`Exporting ${filename}...`);
  await nextFrame();

  try {
    const blob = await editor.exportAsset({
      binary,
      onlyVisible,
      maxTextureSize: Number.isFinite(maxTexVal) ? maxTexVal : Infinity,
    });

    const savedName = await saveBlobWithDialog(blob, filename, useSaveAsPicker);
    if (savedName) {
      history.markSaved();
      const sizeMB = (blob.size / (1024 * 1024)).toFixed(2);
      showToast(`Saved ${savedName} (${sizeMB} MB)`);
    }
  } catch (err) {
    console.error(err);
    showToast(`Export failed: ${err?.message || 'Unknown error'}`, true);
  } finally {
    hideLoading();
  }
}

// Toolbar & Export Popover Bindings
btnUndo.addEventListener('click', () => history.undo());
btnRedo.addEventListener('click', () => history.redo());

document.querySelectorAll('[data-tool]').forEach((btn) => {
  btn.addEventListener('click', () => {
    editor.setToolMode(btn.dataset.tool);
    if (
      btn.dataset.tool === 'brush-select' ||
      btn.dataset.tool === 'lasso-select' ||
      btn.dataset.tool === 'wand-select' ||
      btn.dataset.tool === 'paint-brush' ||
      btn.dataset.tool === 'smooth-brush'
    ) {
      activateTab('mesh');
    }
  });
});

btnSpace.addEventListener('click', () => {
  const next = editor.transformSpace === 'world' ? 'local' : 'world';
  editor.setTransformSpace(next);
  btnSpace.textContent = next === 'world' ? 'World' : 'Local';
});

btnSnap.addEventListener('click', () => {
  const next = !editor.snapEnabled;
  editor.setSnapEnabled(next);
  btnSnap.textContent = next ? 'Snap: On' : 'Snap: Off';
});

btnOpen.addEventListener('click', () => fileInput.click());
btnEmptyOpen.addEventListener('click', () => fileInput.click());
btnMerge.addEventListener('click', () => mergeInput.click());
btnDemo.addEventListener('click', loadDemo);
btnEmptyDemo.addEventListener('click', loadDemo);

fileInput.addEventListener('change', (e) => {
  if (e.target.files?.length) {
    openFiles(e.target.files, false);
    fileInput.value = '';
  }
});

mergeInput.addEventListener('change', (e) => {
  if (e.target.files?.length) {
    openFiles(e.target.files, true);
    mergeInput.value = '';
  }
});

btnSaveGlb.addEventListener('click', () => performExport({ useSaveAsPicker: true, quickGlb: true }));

btnExportOptions.addEventListener('click', (e) => {
  e.stopPropagation();
  exportFilenameInput.value = suggestExportFilename(exportFormatSelect.value);
  exportPopover.classList.toggle('hidden');
});

exportFormatSelect.addEventListener('change', () => {
  const ext = exportFormatSelect.value;
  exportFilenameInput.value = exportFilenameInput.value.replace(/\.[^.]+$/, '') + `.${ext}`;
});

btnExportDownload.addEventListener('click', () => performExport({ useSaveAsPicker: false }));
btnExportSaveAs.addEventListener('click', () => performExport({ useSaveAsPicker: true }));

window.addEventListener('pointerdown', (e) => {
  if (!exportPopover.classList.contains('hidden') && !e.target.closest('.export-dropdown-wrap')) {
    exportPopover.classList.add('hidden');
  }
});

btnScreenshot.addEventListener('click', () => {
  const base = currentAssetName.replace(/\.[^.]+$/, '') || 'screenshot';
  editor.takeScreenshot(`${base}.png`);
});

btnTogglePanels.addEventListener('click', () => {
  const shouldCollapse = !inspectorEl.classList.contains('collapsed');
  inspectorEl.classList.toggle('collapsed', shouldCollapse);
  outlinerEl.classList.toggle('collapsed', shouldCollapse);
});

// Inspector Tabs
function activateTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-pane').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
}

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => activateTab(btn.dataset.tab));
});

// Scene & View Controls
chkWireframe.addEventListener('change', (e) => editor.setWireframe(e.target.checked));
chkOutline.addEventListener('change', (e) => editor.setSelectionOutlineVisible(e.target.checked));
chkGrid.addEventListener('change', (e) => editor.setGridVisible(e.target.checked));
chkAxes.addEventListener('change', (e) => editor.setAxesVisible(e.target.checked));
chkBbox.addEventListener('change', (e) => editor.setBoundingBoxVisible(e.target.checked));
chkAutorotate.addEventListener('change', (e) => editor.setAutoRotate(e.target.checked));

bgPreset.addEventListener('change', (e) => editor.setBackdrop(e.target.value));

sliderExposure.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  valExposure.textContent = v.toFixed(2);
  editor.setExposure(v);
});

sliderEnv.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  valEnv.textContent = v.toFixed(2);
  editor.setEnvironmentIntensity(v);
});

sliderLight.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  valLight.textContent = v.toFixed(2);
  editor.setKeyLightIntensity(v);
});

animSelect.addEventListener('change', (e) => {
  editor.playAnimation(Number(e.target.value));
  btnAnimPlay.textContent = 'Pause';
});

btnAnimPlay.addEventListener('click', () => {
  const next = !editor.isPlaying;
  editor.setAnimationPlaying(next);
  btnAnimPlay.textContent = next ? 'Pause' : 'Play';
});

animSpeed.addEventListener('input', (e) => {
  const v = parseFloat(e.target.value);
  animSpeedVal.textContent = `${v.toFixed(1)}x`;
  editor.setAnimationSpeed(v);
});

document.querySelectorAll('[data-cam]').forEach((btn) => {
  btn.addEventListener('click', () => editor.setCameraPreset(btn.dataset.cam));
});

btnResetCam.addEventListener('click', () => editor.setCameraPreset('iso'));

// Drag & Drop 3D Files / Folders on Window
let dragDepth = 0;

window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth += 1;
  if (!e.target?.closest?.('.tex-card')) {
    dropOverlayEl.classList.remove('hidden');
  }
});

window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});

window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropOverlayEl.classList.add('hidden');
});

window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlayEl.classList.add('hidden');

  if (e.dataTransfer) {
    const files = await extractFilesFromDataTransfer(e.dataTransfer);
    openFiles(files, false);
  }
});

// Keyboard Shortcuts
window.addEventListener('keydown', (e) => {
  const isInput =
    e.target.tagName === 'INPUT' ||
    e.target.tagName === 'SELECT' ||
    e.target.tagName === 'TEXTAREA';

  if (e.ctrlKey || e.metaKey) {
    const k = e.key.toLowerCase();
    if (k === 's') {
      e.preventDefault();
      performExport({ useSaveAsPicker: true, quickGlb: true });
      return;
    }
    if (!isInput && k === 'z') {
      e.preventDefault();
      if (e.shiftKey) history.redo();
      else history.undo();
      return;
    }
    if (!isInput && k === 'y') {
      e.preventDefault();
      history.redo();
      return;
    }
    if (!isInput && k === 'd') {
      e.preventDefault();
      duplicateSelectedNode();
      return;
    }
  }

  if (isInput) return;

  const key = e.key.toLowerCase();
  if (key === 'q') editor.setToolMode('select');
  else if (key === 'g') editor.setToolMode('translate');
  else if (key === 'e') editor.setToolMode('rotate');
  else if (key === 's') editor.setToolMode('scale');
  else if (key === 'b') {
    editor.setToolMode('brush-select');
    activateTab('mesh');
  } else if (key === 'l') {
    editor.setToolMode('lasso-select');
    activateTab('mesh');
  } else if (key === 'm') {
    editor.setToolMode('wand-select');
    activateTab('mesh');
  } else if (key === 'p') {
    editor.setToolMode('paint-brush');
    activateTab('mesh');
  } else if (key === 'v') {
    editor.setToolMode('smooth-brush');
    activateTab('mesh');
  } else if (e.key === '[') {
    setBrushSizeRatio(editor.brushRadiusRatio - 0.01);
  } else if (e.key === ']') {
    setBrushSizeRatio(editor.brushRadiusRatio + 0.01);
  } else if (key === 'f') editor.focusSelectedOrScene();
  else if (key === 'r') editor.setCameraPreset('iso');
  else if (key === 'w') {
    chkWireframe.checked = !chkWireframe.checked;
    editor.setWireframe(chkWireframe.checked);
  } else if (key === 'o') {
    fileInput.click();
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    if (editor.selectedFaceCount > 0) {
      btnDeleteRegion.click();
    } else {
      deleteSelectedNode();
    }
  } else if (e.key === 'Escape') {
    if (editor.selectedFaceCount > 0) {
      editor.clearRegionSelection();
    } else {
      editor.setToolMode('select');
      editor.selectObject(null);
    }
  }
});

// Optional URL query (?url=/path/to/model.glb)
const params = new URLSearchParams(window.location.search);
const initialUrl = params.get('url');
if (initialUrl) {
  openUrl(initialUrl);
}
