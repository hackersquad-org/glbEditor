import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import * as WebGLTextureUtils from 'three/examples/jsm/utils/WebGLTextureUtils.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';

export const SUPPORTED_MODEL_EXTENSIONS = [
  'glb',
  'gltf',
  'obj',
  'ply',
  'fbx',
  'stl',
  'dae',
  '3ds',
];

export function getExtension(filename) {
  const clean = filename.split('?')[0].split('#')[0];
  const dot = clean.lastIndexOf('.');
  return dot >= 0 ? clean.slice(dot + 1).toLowerCase() : '';
}

function normalizePath(p) {
  return decodeURIComponent(p)
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '')
    .toLowerCase();
}

function basename(p) {
  const norm = normalizePath(p);
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function createDefaultMaterial(hasVertexColors = false, name = 'Standard Material') {
  return new THREE.MeshStandardMaterial({
    name,
    color: hasVertexColors ? 0xffffff : 0xd0d7e2,
    roughness: 0.5,
    metalness: 0.1,
    vertexColors: hasVertexColors,
    side: THREE.DoubleSide,
  });
}

function buildMeshOrPointsFromGeometry(geometry, label = 'Mesh') {
  const hasColors = Boolean(geometry.getAttribute('color'));
  const hasFaces =
    (geometry.index && geometry.index.count > 0) ||
    (!geometry.index && geometry.getAttribute('position')?.count >= 3 && !geometry.userData?.isPointCloud);

  if (!geometry.index && !geometry.getAttribute('normal') && geometry.userData?.isPly) {
    const mat = new THREE.PointsMaterial({
      name: `${label} Points`,
      size: 0.015,
      sizeAttenuation: true,
      vertexColors: hasColors,
      color: hasColors ? 0xffffff : 0xd0d8e4,
    });
    const pts = new THREE.Points(geometry, mat);
    pts.name = label;
    return pts;
  }

  if (!hasFaces) {
    const mat = new THREE.PointsMaterial({
      name: `${label} Points`,
      size: 0.015,
      sizeAttenuation: true,
      vertexColors: hasColors,
      color: hasColors ? 0xffffff : 0xd0d8e4,
    });
    const pts = new THREE.Points(geometry, mat);
    pts.name = label;
    return pts;
  }

  if (!geometry.getAttribute('normal')) {
    geometry.computeVertexNormals();
  }

  const mesh = new THREE.Mesh(geometry, createDefaultMaterial(hasColors, `${label} Material`));
  mesh.name = label;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function createGLTFLoader(manager) {
  const loader = new GLTFLoader(manager);
  const dracoLoader = new DRACOLoader(manager);
  dracoLoader.setDecoderPath('/draco/');
  loader.setDRACOLoader(dracoLoader);
  loader.setMeshoptDecoder(MeshoptDecoder);
  return { loader, dracoLoader };
}

/**
 * Load a 3D asset from dropped or selected File objects.
 */
export async function loadAssetFromFiles(files) {
  const fileList = Array.from(files);
  if (fileList.length === 0) {
    throw new Error('No files provided.');
  }

  const primaryFile = fileList.find((f) =>
    SUPPORTED_MODEL_EXTENSIONS.includes(getExtension(f.name))
  );

  if (!primaryFile) {
    throw new Error(
      `Unsupported file format. Supported 3D formats: ${SUPPORTED_MODEL_EXTENSIONS.map((e) => '.' + e).join(', ')}`
    );
  }

  const ext = getExtension(primaryFile.name);
  const blobUrls = [];
  const pathToUrl = new Map();
  const baseToUrl = new Map();

  for (const file of fileList) {
    const url = URL.createObjectURL(file);
    blobUrls.push(url);

    const rel = file.webkitRelativePath || file.name;
    pathToUrl.set(normalizePath(rel), url);
    pathToUrl.set(normalizePath(file.name), url);
    baseToUrl.set(basename(rel), url);
  }

  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (url.startsWith('blob:') || url.startsWith('data:') || /^https?:\/\//i.test(url)) {
      return url;
    }
    const norm = normalizePath(url);
    if (pathToUrl.has(norm)) return pathToUrl.get(norm);

    const base = basename(url);
    if (baseToUrl.has(base)) return baseToUrl.get(base);

    return url;
  });

  const primaryUrl = pathToUrl.get(normalizePath(primaryFile.webkitRelativePath || primaryFile.name));
  const mtlFile =
    ext === 'obj' ? fileList.find((f) => getExtension(f.name) === 'mtl') : null;
  const mtlUrl = mtlFile
    ? pathToUrl.get(normalizePath(mtlFile.webkitRelativePath || mtlFile.name))
    : null;

  const baseLabel = primaryFile.name.replace(/\.[^.]+$/, '');

  try {
    const result = await loadByExtension({
      ext,
      url: primaryUrl,
      mtlUrl,
      manager,
      label: baseLabel,
    });

    return {
      ...result,
      name: primaryFile.name,
      format: ext.toUpperCase(),
      isGltfOrigin: ext === 'glb' || ext === 'gltf',
      cleanup: () => {
        blobUrls.forEach((u) => URL.revokeObjectURL(u));
      },
    };
  } catch (err) {
    blobUrls.forEach((u) => URL.revokeObjectURL(u));
    throw err;
  }
}

/**
 * Load a 3D asset directly from a URL (?url=/model.glb).
 */
export async function loadAssetFromUrl(url) {
  const ext = getExtension(url);
  if (!SUPPORTED_MODEL_EXTENSIONS.includes(ext)) {
    throw new Error(`Unsupported URL format ".${ext}".`);
  }

  const manager = new THREE.LoadingManager();
  const name = decodeURIComponent(url.split('/').pop().split('?')[0] || `model.${ext}`);
  const baseLabel = name.replace(/\.[^.]+$/, '');
  const result = await loadByExtension({ ext, url, mtlUrl: null, manager, label: baseLabel });

  return {
    ...result,
    name,
    format: ext.toUpperCase(),
    isGltfOrigin: ext === 'glb' || ext === 'gltf',
    cleanup: () => {},
  };
}

async function loadByExtension({ ext, url, mtlUrl, manager, label }) {
  switch (ext) {
    case 'glb':
    case 'gltf': {
      const { loader, dracoLoader } = createGLTFLoader(manager);
      try {
        const gltf = await loader.loadAsync(url);
        const root = gltf.scene || gltf.scenes[0];
        if (root && (!root.name || root.name === 'AuxScene' || root.name === 'Scene')) {
          root.name = label || 'Scene';
        }
        return {
          object: root,
          animations: gltf.animations || [],
        };
      } finally {
        dracoLoader.dispose();
      }
    }

    case 'obj': {
      const objLoader = new OBJLoader(manager);
      if (mtlUrl) {
        const mtlLoader = new MTLLoader(manager);
        const materials = await mtlLoader.loadAsync(mtlUrl);
        materials.preload();
        objLoader.setMaterials(materials);
      }
      const object = await objLoader.loadAsync(url);
      object.name = object.name || label;
      if (!mtlUrl) {
        let idx = 1;
        object.traverse((child) => {
          if (child.isMesh) {
            const hasColors = Boolean(child.geometry?.getAttribute('color'));
            child.material = createDefaultMaterial(hasColors, `OBJ Material ${idx++}`);
          }
        });
      }
      return { object, animations: [] };
    }

    case 'ply': {
      const loader = new PLYLoader(manager);
      const geometry = await loader.loadAsync(url);
      geometry.userData.isPly = true;
      const obj = buildMeshOrPointsFromGeometry(geometry, label);
      return { object: obj, animations: [] };
    }

    case 'fbx': {
      const loader = new FBXLoader(manager);
      const object = await loader.loadAsync(url);
      object.name = object.name || label;
      return { object, animations: object.animations || [] };
    }

    case 'stl': {
      const loader = new STLLoader(manager);
      const geometry = await loader.loadAsync(url);
      const obj = buildMeshOrPointsFromGeometry(geometry, label);
      return { object: obj, animations: [] };
    }

    case 'dae': {
      const loader = new ColladaLoader(manager);
      const collada = await loader.loadAsync(url);
      if (collada.scene) collada.scene.name = collada.scene.name || label;
      return {
        object: collada.scene,
        animations: collada.scene.animations || [],
      };
    }

    case '3ds': {
      const loader = new TDSLoader(manager);
      const object = await loader.loadAsync(url);
      object.name = object.name || label;
      return { object, animations: [] };
    }

    default:
      throw new Error(`No loader registered for ".${ext}".`);
  }
}

/**
 * Export an Object3D/Group hierarchy to binary .glb (ArrayBuffer) or JSON .gltf.
 */
export async function exportAssetToGLTF(exportRoot, animations = [], options = {}) {
  const {
    binary = true,
    onlyVisible = true,
    maxTextureSize = Infinity,
    includeCustomExtensions = true,
  } = options;

  const exporter = new GLTFExporter();
  exporter.setTextureUtils(WebGLTextureUtils);

  // If exportRoot has a single top-level Scene/Group with identity transform, export its children
  // cleanly via a temporary Scene so we don't nest an extra redundant wrapper node on round-trip.
  const exportScene = new THREE.Scene();
  exportScene.name = exportRoot.name || 'Scene';

  const sourceNodes =
    exportRoot.children.length === 1 &&
    !exportRoot.children[0].isMesh &&
    !exportRoot.children[0].isPoints &&
    exportRoot.children[0].position.lengthSq() === 0 &&
    exportRoot.children[0].rotation.x === 0 &&
    exportRoot.children[0].rotation.y === 0 &&
    exportRoot.children[0].rotation.z === 0 &&
    exportRoot.children[0].scale.x === 1 &&
    exportRoot.children[0].scale.y === 1 &&
    exportRoot.children[0].scale.z === 1
      ? [...exportRoot.children[0].children]
      : [...exportRoot.children];

  const originalParents = sourceNodes.map((node) => ({ node, parent: node.parent }));

  // Temporarily reparent to exportScene for exact glTF root node fidelity
  for (const { node } of originalParents) {
    exportScene.add(node);
  }

  try {
    const result = await exporter.parseAsync(exportScene, {
      binary,
      onlyVisible,
      maxTextureSize,
      includeCustomExtensions,
      animations: animations || [],
    });

    if (binary) {
      return new Blob([result], { type: 'model/gltf-binary' });
    }
    const jsonText = JSON.stringify(result, null, 2);
    return new Blob([jsonText], { type: 'model/gltf+json' });
  } finally {
    // Always restore original parent hierarchy in live editor scene
    for (const { node, parent } of originalParents) {
      if (parent) parent.add(node);
    }
  }
}

/**
 * Save a Blob using File System Access API ("Save As..." dialog) when supported
 * or fall back to browser download.
 */
export async function saveBlobWithDialog(blob, suggestedName, useSaveAsPicker = false) {
  const ext = getExtension(suggestedName) || 'glb';
  if (useSaveAsPicker && typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName,
        types: [
          ext === 'gltf'
            ? {
                description: 'glTF 2.0 JSON Asset (.gltf)',
                accept: { 'model/gltf+json': ['.gltf'] },
              }
            : {
                description: 'Binary glTF 2.0 Asset (.glb)',
                accept: { 'model/gltf-binary': ['.glb'] },
              },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return handle.name || suggestedName;
    } catch (err) {
      if (err?.name === 'AbortError') {
        return null; // User cancelled Save As dialog
      }
      // Fall through to standard download if blocked by browser context
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = suggestedName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return suggestedName;
}

/**
 * Recursively collect File objects from DataTransferItems (supports dropped folders).
 */
export async function extractFilesFromDataTransfer(dataTransfer) {
  const items = dataTransfer.items;
  if (!items || items.length === 0) {
    return Array.from(dataTransfer.files || []);
  }

  const files = [];

  async function readEntry(entry, pathPrefix = '') {
    if (entry.isFile) {
      await new Promise((resolve, reject) => {
        entry.file((file) => {
          if (pathPrefix && !file.webkitRelativePath) {
            Object.defineProperty(file, 'webkitRelativePath', {
              value: `${pathPrefix}${file.name}`,
              configurable: true,
            });
          }
          files.push(file);
          resolve();
        }, reject);
      });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const readBatch = () =>
        new Promise((resolve, reject) => {
          reader.readEntries(resolve, reject);
        });

      let entries = await readBatch();
      while (entries.length > 0) {
        for (const child of entries) {
          await readEntry(child, `${pathPrefix}${entry.name}/`);
        }
        entries = await readBatch();
      }
    }
  }

  const entries = [];
  for (const item of items) {
    if (item.kind === 'file') {
      const entry = item.webkitGetAsEntry?.();
      if (entry) {
        entries.push(entry);
      } else {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
  }

  for (const entry of entries) {
    await readEntry(entry);
  }

  return files;
}

/**
 * Compute mesh, vertex, triangle, material counts, and world bounding dimensions.
 */
export function computeAssetStats(root) {
  let meshes = 0;
  let vertices = 0;
  let triangles = 0;
  const materials = new Set();

  root.traverse((child) => {
    if ((child.isMesh || child.isPoints || child.isLine) && !child.userData?.isEditorHelper) {
      meshes += 1;
      const geo = child.geometry;
      if (geo) {
        const pos = geo.getAttribute('position');
        if (pos) vertices += pos.count;
        if (child.isMesh) {
          if (geo.index) {
            triangles += Math.floor(geo.index.count / 3);
          } else if (pos) {
            triangles += Math.floor(pos.count / 3);
          }
        }
      }
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      mats.forEach((m) => {
        if (m) materials.add(m);
      });
    }
  });

  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  if (!box.isEmpty()) {
    box.getSize(size);
  }

  return {
    meshes,
    vertices,
    triangles,
    materials: materials.size,
    size,
  };
}

/**
 * Dispose all geometries, materials, and textures under an Object3D.
 */
export function disposeObject(root) {
  if (!root) return;
  root.traverse((child) => {
    if (child.geometry) {
      child.geometry.dispose();
    }
    if (child.material) {
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const mat of mats) {
        if (!mat) continue;
        for (const value of Object.values(mat)) {
          if (value && typeof value === 'object' && value.isTexture) {
            value.dispose();
          }
        }
        mat.dispose();
      }
    }
  });
}
