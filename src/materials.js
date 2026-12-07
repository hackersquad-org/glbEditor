import * as THREE from 'three';

export const TEXTURE_SLOTS = [
  {
    key: 'map',
    label: 'Base Color',
    short: 'Color',
    colorSpace: THREE.SRGBColorSpace,
    hint: 'Albedo / Diffuse RGB(A)',
  },
  {
    key: 'normalMap',
    label: 'Normal Map',
    short: 'Normal',
    colorSpace: THREE.NoColorSpace,
    hasScale: 'normalScale',
    hint: 'Tangent-space XYZ normal',
  },
  {
    key: 'roughnessMap',
    label: 'Roughness Map',
    short: 'Roughness',
    colorSpace: THREE.NoColorSpace,
    hint: 'Green channel (glTF) / Grayscale',
  },
  {
    key: 'metalnessMap',
    label: 'Metalness Map',
    short: 'Metalness',
    colorSpace: THREE.NoColorSpace,
    hint: 'Blue channel (glTF) / Grayscale',
  },
  {
    key: 'aoMap',
    label: 'Occlusion (AO)',
    short: 'AO',
    colorSpace: THREE.NoColorSpace,
    hasIntensity: 'aoMapIntensity',
    hint: 'Red channel ambient occlusion',
  },
  {
    key: 'emissiveMap',
    label: 'Emissive Map',
    short: 'Emissive',
    colorSpace: THREE.SRGBColorSpace,
    hint: 'Self-illumination RGB',
  },
];

export const PBR_PRESETS = {
  matte: {
    label: 'Matte Plastic',
    color: 0xd8dee9,
    metalness: 0.0,
    roughness: 0.72,
    emissive: 0x000000,
    emissiveIntensity: 1.0,
  },
  ceramic: {
    label: 'Glossy Ceramic',
    color: 0xf4f6fa,
    metalness: 0.02,
    roughness: 0.12,
    emissive: 0x000000,
    emissiveIntensity: 1.0,
  },
  gold: {
    label: 'Polished Gold',
    color: 0xffc65c,
    metalness: 1.0,
    roughness: 0.18,
    emissive: 0x000000,
    emissiveIntensity: 1.0,
  },
  chrome: {
    label: 'Mirror Chrome',
    color: 0xeef3f8,
    metalness: 1.0,
    roughness: 0.06,
    emissive: 0x000000,
    emissiveIntensity: 1.0,
  },
  steel: {
    label: 'Brushed Steel',
    color: 0xb0b8c4,
    metalness: 0.92,
    roughness: 0.36,
    emissive: 0x000000,
    emissiveIntensity: 1.0,
  },
  copper: {
    label: 'Warm Copper',
    color: 0xe38c68,
    metalness: 0.96,
    roughness: 0.25,
    emissive: 0x000000,
    emissiveIntensity: 1.0,
  },
  rubber: {
    label: 'Dark Rubber',
    color: 0x262930,
    metalness: 0.0,
    roughness: 0.88,
    emissive: 0x000000,
    emissiveIntensity: 1.0,
  },
  neon: {
    label: 'Neon Glow',
    color: 0x38bdf8,
    metalness: 0.1,
    roughness: 0.3,
    emissive: 0x38bdf8,
    emissiveIntensity: 2.2,
  },
};

/**
 * Upgrade non-PBR materials (Phong, Lambert, Basic) on meshes so full glTF 2.0 PBR editing works seamlessly.
 */
export function normalizeSceneMaterialsToPBR(root) {
  const converted = new Map();
  let autoIndex = 1;

  root.traverse((node) => {
    if (!node.isMesh || !node.material) return;

    const upgradeOne = (mat) => {
      if (!mat) return mat;
      if (mat.isMeshStandardMaterial || mat.isMeshPhysicalMaterial) {
        if (!mat.name) mat.name = `Material ${autoIndex++}`;
        return mat;
      }
      if (converted.has(mat)) return converted.get(mat);

      const next = new THREE.MeshStandardMaterial({
        name: mat.name || `Material ${autoIndex++}`,
        color: mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
        map: mat.map || null,
        normalMap: mat.normalMap || null,
        aoMap: mat.aoMap || null,
        emissive: mat.emissive ? mat.emissive.clone() : new THREE.Color(0x000000),
        emissiveMap: mat.emissiveMap || null,
        alphaMap: mat.alphaMap || null,
        transparent: Boolean(mat.transparent),
        opacity: mat.opacity ?? 1,
        alphaTest: mat.alphaTest ?? 0,
        side: mat.side ?? THREE.FrontSide,
        flatShading: Boolean(mat.flatShading),
        vertexColors: Boolean(mat.vertexColors),
        roughness: 0.55,
        metalness: 0.08,
      });

      converted.set(mat, next);
      return next;
    };

    if (Array.isArray(node.material)) {
      node.material = node.material.map(upgradeOne);
    } else {
      node.material = upgradeOne(node.material);
    }
  });
}

/**
 * Collect all unique Materials in assetRoot along with usage counts and owning meshes.
 */
export function collectSceneMaterials(root) {
  const map = new Map(); // material -> { material, meshes: Set }
  if (!root) return [];

  root.traverse((node) => {
    if ((!node.isMesh && !node.isPoints) || !node.material) return;
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    mats.forEach((m) => {
      if (!m) return;
      if (!map.has(m)) {
        map.set(m, { material: m, meshes: new Set() });
      }
      map.get(m).meshes.add(node);
    });
  });

  return Array.from(map.values()).map((entry, idx) => {
    if (!entry.material.name) {
      entry.material.name = `Material ${idx + 1}`;
    }
    return {
      material: entry.material,
      usageCount: entry.meshes.size,
      meshes: Array.from(entry.meshes),
    };
  });
}

/**
 * Clone the material assigned to a mesh slot so edits only affect that mesh.
 */
export function makeMeshMaterialUnique(mesh, slotIndex = 0) {
  if (!mesh || !mesh.material) return null;
  if (Array.isArray(mesh.material)) {
    const oldMat = mesh.material[slotIndex];
    if (!oldMat) return null;
    const cloned = oldMat.clone();
    cloned.name = `${oldMat.name || 'Material'} (Copy)`;
    const nextArr = [...mesh.material];
    nextArr[slotIndex] = cloned;
    return {
      oldMaterial: oldMat,
      newMaterial: cloned,
      apply: () => {
        mesh.material = nextArr;
      },
      undo: () => {
        const revertArr = [...mesh.material];
        revertArr[slotIndex] = oldMat;
        mesh.material = revertArr;
      },
    };
  } else {
    const oldMat = mesh.material;
    const cloned = oldMat.clone();
    cloned.name = `${oldMat.name || 'Material'} (Copy)`;
    return {
      oldMaterial: oldMat,
      newMaterial: cloned,
      apply: () => {
        mesh.material = cloned;
      },
      undo: () => {
        mesh.material = oldMat;
      },
    };
  }
}

/**
 * Load an image File into a THREE.Texture configured for a specific PBR slot.
 */
export async function loadTextureForSlot(file, slotDef, flipY = false) {
  const objectUrl = URL.createObjectURL(file);
  const loader = new THREE.TextureLoader();

  try {
    const texture = await loader.loadAsync(objectUrl);
    texture.name = file.name;
    texture.colorSpace = slotDef.colorSpace;
    texture.flipY = flipY;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.needsUpdate = true;
    // Keep objectUrl reference so it can be revoked on disposal if desired
    texture.userData._blobUrl = objectUrl;
    return texture;
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

/**
 * Render a THREE.Texture's underlying image source to a data URL for UI thumbnail preview or PNG download.
 */
export function textureToDataUrl(texture, maxSize = 128) {
  if (!texture) return null;
  const img = texture.source?.data || texture.image;
  if (!img) return null;

  try {
    const srcW = img.videoWidth || img.naturalWidth || img.width || 64;
    const srcH = img.videoHeight || img.naturalHeight || img.height || 64;
    const scale = Math.min(1, maxSize / Math.max(srcW, srcH, 1));
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    if (img instanceof ImageData) {
      const tmp = document.createElement('canvas');
      tmp.width = img.width;
      tmp.height = img.height;
      tmp.getContext('2d').putImageData(img, 0, 0);
      ctx.drawImage(tmp, 0, 0, w, h);
    } else if (
      img instanceof HTMLImageElement ||
      img instanceof HTMLCanvasElement ||
      img instanceof ImageBitmap ||
      (typeof OffscreenCanvas !== 'undefined' && img instanceof OffscreenCanvas)
    ) {
      ctx.drawImage(img, 0, 0, w, h);
    } else if (img.data && img.width && img.height) {
      // DataTexture raw RGBA/RGB buffer
      const rgba = new Uint8ClampedArray(img.width * img.height * 4);
      const stride = img.data.length >= img.width * img.height * 4 ? 4 : 3;
      for (let i = 0, p = 0; i < img.width * img.height; i++, p += stride) {
        rgba[i * 4] = img.data[p];
        rgba[i * 4 + 1] = img.data[p + 1];
        rgba[i * 4 + 2] = img.data[p + 2];
        rgba[i * 4 + 3] = stride === 4 ? img.data[p + 3] : 255;
      }
      const imageData = new ImageData(rgba, img.width, img.height);
      const tmp = document.createElement('canvas');
      tmp.width = img.width;
      tmp.height = img.height;
      tmp.getContext('2d').putImageData(imageData, 0, 0);
      ctx.drawImage(tmp, 0, 0, w, h);
    } else {
      return null;
    }

    return {
      dataUrl: canvas.toDataURL('image/png'),
      width: srcW,
      height: srcH,
    };
  } catch {
    return null;
  }
}
