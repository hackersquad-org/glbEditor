import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getMeshBVH, invalidateMeshBVH } from './spatialIndex.js';

const topologyCache = new WeakMap();

export function invalidateMeshTopology(geometry) {
  topologyCache.delete(geometry);
  invalidateMeshBVH(geometry);
}

/**
 * Snapshot a BufferGeometry's index and all BufferAttributes into compact cloned TypedArrays
 * for instant Undo / Redo restoration.
 */
export function snapshotGeometry(geometry) {
  const attrs = {};
  for (const [name, attr] of Object.entries(geometry.attributes)) {
    attrs[name] = new THREE.BufferAttribute(
      attr.array.slice(),
      attr.itemSize,
      attr.normalized
    );
  }
  const index = geometry.index
    ? new THREE.BufferAttribute(
        geometry.index.array.slice(),
        1,
        geometry.index.normalized
      )
    : null;
  const groups = geometry.groups.map((g) => ({ ...g }));
  return { attrs, index, groups };
}

export function restoreGeometrySnapshot(geometry, snap) {
  for (const key of Object.keys(geometry.attributes)) {
    if (!(key in snap.attrs)) {
      geometry.deleteAttribute(key);
    }
  }
  for (const [name, attr] of Object.entries(snap.attrs)) {
    geometry.setAttribute(
      name,
      new THREE.BufferAttribute(attr.array.slice(), attr.itemSize, attr.normalized)
    );
  }
  if (snap.index) {
    geometry.setIndex(new THREE.BufferAttribute(snap.index.array.slice(), 1));
  } else {
    geometry.setIndex(null);
  }
  geometry.clearGroups();
  for (const g of snap.groups) {
    geometry.addGroup(g.start, g.count, g.materialIndex);
  }
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  invalidateMeshTopology(geometry);
}

/**
 * Build a zero-object-allocation TypedArray topology cache for a BufferGeometry:
 * - Position-welded canonical vertex equivalence (so UV seams don't tear during smoothing or fake open holes)
 * - CSR vertex-to-vertex adjacency over canonical vertices
 * - Half-edge twin lookup (`twinHalfEdge` & `triNeighbors`)
 * - Boundary canonical vertex flag (`isBoundaryCanon`)
 */
export function getMeshTopology(geometry) {
  let topo = topologyCache.get(geometry);
  if (topo) return topo;

  const pos = geometry.getAttribute('position');
  const vertCount = pos.count;
  const idxAttr = geometry.index;
  const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(vertCount / 3);
  const idxArr = idxAttr ? idxAttr.array : null;

  geometry.computeBoundingBox();
  const bb = geometry.boundingBox;
  const maxExt = Math.max(
    bb.max.x - bb.min.x,
    bb.max.y - bb.min.y,
    bb.max.z - bb.min.z,
    1e-6
  );
  const invCell = 1 / (maxExt * 1e-5);
  const minX = bb.min.x;
  const minY = bb.min.y;
  const minZ = bb.min.z;

  // 1. Spatial position weld -> canonOfVert[v], canonRepVert[c]
  const vHashSize = nextPow2(Math.max(64, vertCount));
  const vHashMask = vHashSize - 1;
  const vHead = new Int32Array(vHashSize).fill(-1);
  const vNext = new Int32Array(vertCount).fill(-1);
  const qxArr = new Int32Array(vertCount);
  const qyArr = new Int32Array(vertCount);
  const qzArr = new Int32Array(vertCount);

  const canonOfVert = new Uint32Array(vertCount);
  const canonRepTemp = new Uint32Array(vertCount);
  let canonCount = 0;

  for (let v = 0; v < vertCount; v++) {
    const qx = Math.round((pos.getX(v) - minX) * invCell);
    const qy = Math.round((pos.getY(v) - minY) * invCell);
    const qz = Math.round((pos.getZ(v) - minZ) * invCell);
    qxArr[v] = qx;
    qyArr[v] = qy;
    qzArr[v] = qz;

    const h = ((qx * 73856093) ^ (qy * 19349663) ^ (qz * 83492791)) & vHashMask;
    let cur = vHead[h];
    let foundCanon = -1;
    while (cur !== -1) {
      if (qxArr[cur] === qx && qyArr[cur] === qy && qzArr[cur] === qz) {
        foundCanon = canonOfVert[cur];
        break;
      }
      cur = vNext[cur];
    }

    if (foundCanon !== -1) {
      canonOfVert[v] = foundCanon;
    } else {
      const cid = canonCount++;
      canonOfVert[v] = cid;
      canonRepTemp[cid] = v;
      vNext[v] = vHead[h];
      vHead[h] = v;
    }
  }

  const canonRepVert = canonRepTemp.slice(0, canonCount);

  // CSR mapping from canonId -> all raw vertex indices sharing that 3D position
  const canonVertCounts = new Uint32Array(canonCount);
  for (let v = 0; v < vertCount; v++) canonVertCounts[canonOfVert[v]]++;
  const canonVertOffsets = new Uint32Array(canonCount + 1);
  for (let c = 0; c < canonCount; c++) {
    canonVertOffsets[c + 1] = canonVertOffsets[c] + canonVertCounts[c];
  }
  const canonVertList = new Uint32Array(vertCount);
  const fillCursor = canonVertOffsets.slice(0, canonCount);
  for (let v = 0; v < vertCount; v++) {
    const c = canonOfVert[v];
    canonVertList[fillCursor[c]++] = v;
  }

  // 2. Undirected Half-Edge Hash Table over canonical vertex pairs {min(ca,cb), max(ca,cb)}
  // Matching undirected edges ensures adjacent triangles are connected and internal edges are never
  // misclassified as "open gaps" even on AI-generated meshes with inconsistent face winding!
  const heCount = triCount * 3;
  const heFromCanon = new Uint32Array(heCount);
  const heToCanon = new Uint32Array(heCount);
  const heFromVert = new Uint32Array(heCount);
  const heToVert = new Uint32Array(heCount);

  const eHashSize = nextPow2(Math.max(64, heCount));
  const eHashMask = eHashSize - 1;
  const eHead = new Int32Array(eHashSize).fill(-1);
  const eNext = new Int32Array(heCount).fill(-1);

  const twinHalfEdge = new Int32Array(heCount).fill(-1);
  const triNeighbors = new Int32Array(heCount).fill(-1);

  for (let t = 0; t < triCount; t++) {
    const v0 = idxArr ? idxArr[t * 3] : t * 3;
    const v1 = idxArr ? idxArr[t * 3 + 1] : t * 3 + 1;
    const v2 = idxArr ? idxArr[t * 3 + 2] : t * 3 + 2;
    const c0 = canonOfVert[v0];
    const c1 = canonOfVert[v1];
    const c2 = canonOfVert[v2];

    const base = t * 3;
    heFromVert[base] = v0; heToVert[base] = v1;
    heFromVert[base + 1] = v1; heToVert[base + 1] = v2;
    heFromVert[base + 2] = v2; heToVert[base + 2] = v0;

    heFromCanon[base] = c0; heToCanon[base] = c1;
    heFromCanon[base + 1] = c1; heToCanon[base + 1] = c2;
    heFromCanon[base + 2] = c2; heToCanon[base + 2] = c0;

    for (let k = 0; k < 3; k++) {
      const he = base + k;
      const ca = heFromCanon[he];
      const cb = heToCanon[he];
      if (ca === cb) continue;

      const u = ca < cb ? ca : cb;
      const vMax = ca < cb ? cb : ca;
      const eh = ((Math.imul(u, 1664525) + Math.imul(vMax, 1013904223)) | 0) & eHashMask;

      // Check if an unpaired half-edge on {u, vMax} already exists in this bucket
      let cand = eHead[eh];
      let matched = -1;
      while (cand !== -1) {
        const cca = heFromCanon[cand];
        const ccb = heToCanon[cand];
        const cu = cca < ccb ? cca : ccb;
        const cv = cca < ccb ? ccb : cca;
        if (cu === u && cv === vMax) {
          if (twinHalfEdge[cand] === -1) {
            matched = cand;
            break;
          } else {
            // Non-manifold 3rd+ triangle sharing same edge: mark paired to first so it's not a boundary gap
            matched = -2;
            twinHalfEdge[he] = cand;
            triNeighbors[he] = Math.floor(cand / 3);
            break;
          }
        }
        cand = eNext[cand];
      }

      if (matched >= 0) {
        twinHalfEdge[he] = matched;
        twinHalfEdge[matched] = he;
        triNeighbors[he] = Math.floor(matched / 3);
        triNeighbors[matched] = t;
      } else if (matched === -1) {
        eNext[he] = eHead[eh];
        eHead[eh] = he;
      }
    }
  }

  const isBoundaryCanon = new Uint8Array(canonCount);
  let boundaryEdgeCount = 0;
  for (let he = 0; he < heCount; he++) {
    if (twinHalfEdge[he] === -1 && heFromCanon[he] !== heToCanon[he]) {
      isBoundaryCanon[heFromCanon[he]] = 1;
      isBoundaryCanon[heToCanon[he]] = 1;
      boundaryEdgeCount++;
    }
  }

  // 3. CSR Canonical Vertex 1-Ring Adjacency (for fast smoothing & brush relaxation)
  const adjDeg = new Uint32Array(canonCount);
  for (let he = 0; he < heCount; he++) {
    const ca = heFromCanon[he];
    const cb = heToCanon[he];
    if (ca === cb) continue;
    adjDeg[ca]++;
    if (twinHalfEdge[he] === -1) {
      // Boundary edge has no opposite half-edge, so also count reverse direction
      adjDeg[cb]++;
    }
  }

  const adjOffsets = new Uint32Array(canonCount + 1);
  for (let c = 0; c < canonCount; c++) {
    adjOffsets[c + 1] = adjOffsets[c] + adjDeg[c];
  }
  const adjNeighbors = new Uint32Array(adjOffsets[canonCount]);
  const adjCursor = adjOffsets.slice(0, canonCount);

  for (let he = 0; he < heCount; he++) {
    const ca = heFromCanon[he];
    const cb = heToCanon[he];
    if (ca === cb) continue;
    adjNeighbors[adjCursor[ca]++] = cb;
    if (twinHalfEdge[he] === -1) {
      adjNeighbors[adjCursor[cb]++] = ca;
    }
  }

  topo = {
    vertCount,
    triCount,
    canonCount,
    canonOfVert,
    canonRepVert,
    canonVertOffsets,
    canonVertList,
    heFromCanon,
    heToCanon,
    heFromVert,
    heToVert,
    twinHalfEdge,
    triNeighbors,
    isBoundaryCanon,
    boundaryEdgeCount,
    adjOffsets,
    adjNeighbors,
  };

  topologyCache.set(geometry, topo);
  return topo;
}

function nextPow2(n) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * Recompute smooth welded vertex normals across UV seams (unless flat shading is desired).
 */
export function recomputeWeldedNormals(geometry) {
  geometry.computeVertexNormals();
  const norm = geometry.getAttribute('normal');
  if (!norm) return;

  const topo = getMeshTopology(geometry);
  const { canonCount, canonVertOffsets, canonVertList } = topo;

  for (let c = 0; c < canonCount; c++) {
    const start = canonVertOffsets[c];
    const end = canonVertOffsets[c + 1];
    if (end - start <= 1) continue;

    let nx = 0, ny = 0, nz = 0;
    for (let i = start; i < end; i++) {
      const v = canonVertList[i];
      nx += norm.getX(v);
      ny += norm.getY(v);
      nz += norm.getZ(v);
    }
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-8) {
      nx /= len; ny /= len; nz /= len;
      for (let i = start; i < end; i++) {
        norm.setXYZ(canonVertList[i], nx, ny, nz);
      }
    }
  }
  norm.needsUpdate = true;
}

/**
 * Smooth mesh (whole mesh or strictly within selectedFacesMask) using Taubin volume-preserving
 * or Laplacian smoothing without tearing UV/normal seams.
 */
export function smoothMeshGeometry(geometry, options = {}) {
  const {
    iterations = 5,
    strength = 0.5,
    volumePreserving = true,
    preserveBorders = true,
    selectedFacesMask = null,
    onlySelectedRegion = false,
  } = options;

  const pos = geometry.getAttribute('position');
  if (!pos || iterations <= 0) return;

  const topo = getMeshTopology(geometry);
  const {
    triCount,
    canonCount,
    canonOfVert,
    canonRepVert,
    canonVertOffsets,
    canonVertList,
    isBoundaryCanon,
    adjOffsets,
    adjNeighbors,
  } = topo;

  // Build movable mask per canonical vertex
  const movable = new Uint8Array(canonCount).fill(1);
  if (preserveBorders) {
    for (let c = 0; c < canonCount; c++) {
      if (isBoundaryCanon[c]) movable[c] = 0;
    }
  }

  if (onlySelectedRegion && selectedFacesMask) {
    movable.fill(0);
    const unselectedTouch = new Uint8Array(canonCount);
    const idxArr = geometry.index ? geometry.index.array : null;

    for (let t = 0; t < triCount; t++) {
      const c0 = canonOfVert[idxArr ? idxArr[t * 3] : t * 3];
      const c1 = canonOfVert[idxArr ? idxArr[t * 3 + 1] : t * 3 + 1];
      const c2 = canonOfVert[idxArr ? idxArr[t * 3 + 2] : t * 3 + 2];
      if (selectedFacesMask[t]) {
        movable[c0] = 1;
        movable[c1] = 1;
        movable[c2] = 1;
      } else {
        unselectedTouch[c0] = 1;
        unselectedTouch[c1] = 1;
        unselectedTouch[c2] = 1;
      }
    }
    // Pin the exact seam between selected & unselected triangles so the transition stays smooth & watertight
    for (let c = 0; c < canonCount; c++) {
      if (unselectedTouch[c] || (preserveBorders && isBoundaryCanon[c])) {
        movable[c] = 0;
      }
    }
  }

  const cx = new Float32Array(canonCount);
  const cy = new Float32Array(canonCount);
  const cz = new Float32Array(canonCount);
  const nx = new Float32Array(canonCount);
  const ny = new Float32Array(canonCount);
  const nz = new Float32Array(canonCount);

  for (let c = 0; c < canonCount; c++) {
    const rep = canonRepVert[c];
    cx[c] = pos.getX(rep);
    cy[c] = pos.getY(rep);
    cz[c] = pos.getZ(rep);
  }

  const relaxStep = (factor) => {
    for (let c = 0; c < canonCount; c++) {
      if (!movable[c]) {
        nx[c] = cx[c]; ny[c] = cy[c]; nz[c] = cz[c];
        continue;
      }
      const start = adjOffsets[c];
      const end = adjOffsets[c + 1];
      const deg = end - start;
      if (deg === 0) {
        nx[c] = cx[c]; ny[c] = cy[c]; nz[c] = cz[c];
        continue;
      }
      let sx = 0, sy = 0, sz = 0;
      for (let i = start; i < end; i++) {
        const nb = adjNeighbors[i];
        sx += cx[nb];
        sy += cy[nb];
        sz += cz[nb];
      }
      const inv = 1 / deg;
      nx[c] = cx[c] + factor * (sx * inv - cx[c]);
      ny[c] = cy[c] + factor * (sy * inv - cy[c]);
      nz[c] = cz[c] + factor * (sz * inv - cz[c]);
    }
    cx.set(nx);
    cy.set(ny);
    cz.set(nz);
  };

  const lambda = Math.min(0.85, Math.max(0.05, strength));
  const mu = -Math.min(0.9, lambda * 1.05);

  for (let iter = 0; iter < iterations; iter++) {
    relaxStep(lambda);
    if (volumePreserving) {
      relaxStep(mu);
    }
  }

  // Write smoothed positions back to all split vertices sharing each canonical vertex
  for (let c = 0; c < canonCount; c++) {
    const px = cx[c], py = cy[c], pz = cz[c];
    const start = canonVertOffsets[c];
    const end = canonVertOffsets[c + 1];
    for (let i = start; i < end; i++) {
      pos.setXYZ(canonVertList[i], px, py, pz);
    }
  }

  pos.needsUpdate = true;
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  recomputeWeldedNormals(geometry);
  invalidateMeshBVH(geometry);
}

/**
 * Interactive local 3D Smooth Brush step around a local-space hit point.
 */
const _scratchTris = [];
export function smoothBrushDab(geometry, localCenter, localRadius, strength = 0.45, preserveBorders = true) {
  const pos = geometry.getAttribute('position');
  if (!pos) return false;

  const bvh = getMeshBVH(geometry);
  const topo = getMeshTopology(geometry);
  const hitTris = bvh.queryTrianglesInSphere(
    localCenter.x,
    localCenter.y,
    localCenter.z,
    localRadius,
    _scratchTris
  );
  if (hitTris.length === 0) return false;

  const {
    canonOfVert,
    canonRepVert,
    canonVertOffsets,
    canonVertList,
    isBoundaryCanon,
    adjOffsets,
    adjNeighbors,
  } = topo;

  const idxArr = geometry.index ? geometry.index.array : null;
  const touchedCanons = new Set();
  const rSq = localRadius * localRadius;

  for (let i = 0; i < hitTris.length; i++) {
    const t = hitTris[i];
    for (let k = 0; k < 3; k++) {
      const v = idxArr ? idxArr[t * 3 + k] : t * 3 + k;
      touchedCanons.add(canonOfVert[v]);
    }
  }

  const updates = [];
  for (const c of touchedCanons) {
    if (preserveBorders && isBoundaryCanon[c]) continue;
    const rep = canonRepVert[c];
    const px = pos.getX(rep);
    const py = pos.getY(rep);
    const pz = pos.getZ(rep);

    const dx = px - localCenter.x;
    const dy = py - localCenter.y;
    const dz = pz - localCenter.z;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq >= rSq) continue;

    const start = adjOffsets[c];
    const end = adjOffsets[c + 1];
    const deg = end - start;
    if (deg === 0) continue;

    let sx = 0, sy = 0, sz = 0;
    for (let j = start; j < end; j++) {
      const nbRep = canonRepVert[adjNeighbors[j]];
      sx += pos.getX(nbRep);
      sy += pos.getY(nbRep);
      sz += pos.getZ(nbRep);
    }

    const falloff = 1 - dSq / rSq;
    const w = falloff * falloff * Math.min(0.85, strength);
    const inv = 1 / deg;
    updates.push(
      c,
      px + w * (sx * inv - px),
      py + w * (sy * inv - py),
      pz + w * (sz * inv - pz)
    );
  }

  if (updates.length === 0) return false;

  for (let i = 0; i < updates.length; i += 4) {
    const c = updates[i];
    const ux = updates[i + 1];
    const uy = updates[i + 2];
    const uz = updates[i + 3];
    const start = canonVertOffsets[c];
    const end = canonVertOffsets[c + 1];
    for (let j = start; j < end; j++) {
      pos.setXYZ(canonVertList[j], ux, uy, uz);
    }
  }

  pos.needsUpdate = true;
  bvh.refit();
  return true;
}

/**
 * Scan for all open boundary loops (gaps / holes) in the mesh.
 * Returns { loops: Array<Uint32Array of vertex indices>, edgeSegments: Float32Array, boundaryEdgeCount }.
 */
export function scanOpenGaps(geometry) {
  const pos = geometry.getAttribute('position');
  if (!pos) return { loops: [], edgeSegments: new Float32Array(0), boundaryEdgeCount: 0 };

  const topo = getMeshTopology(geometry);
  const {
    canonCount,
    canonRepVert,
    heFromCanon,
    heToCanon,
    heFromVert,
    heToVert,
    twinHalfEdge,
  } = topo;

  const boundaryHEs = [];
  for (let he = 0; he < twinHalfEdge.length; he++) {
    if (twinHalfEdge[he] === -1 && heFromCanon[he] !== heToCanon[he]) {
      boundaryHEs.push(he);
    }
  }

  const edgeSegments = new Float32Array(boundaryHEs.length * 6);
  // Build undirected incidence per canonical vertex (2 slots per boundary edge: 2*i for va->vb, 2*i+1 for vb->va)
  // so hole loops chain cleanly even when adjacent triangles around a hole have mixed winding!
  const slotCount = boundaryHEs.length * 2;
  const incHead = new Int32Array(canonCount).fill(-1);
  const incNext = new Int32Array(slotCount).fill(-1);
  const used = new Uint8Array(boundaryHEs.length);

  for (let i = 0; i < boundaryHEs.length; i++) {
    const he = boundaryHEs[i];
    const va = heFromVert[he];
    const vb = heToVert[he];
    const i6 = i * 6;
    edgeSegments[i6] = pos.getX(va);
    edgeSegments[i6 + 1] = pos.getY(va);
    edgeSegments[i6 + 2] = pos.getZ(va);
    edgeSegments[i6 + 3] = pos.getX(vb);
    edgeSegments[i6 + 4] = pos.getY(vb);
    edgeSegments[i6 + 5] = pos.getZ(vb);

    const ca = heFromCanon[he];
    const cb = heToCanon[he];
    const s0 = i * 2;
    const s1 = i * 2 + 1;
    incNext[s0] = incHead[ca];
    incHead[ca] = s0;
    incNext[s1] = incHead[cb];
    incHead[cb] = s1;
  }

  const loops = [];
  for (let i = 0; i < boundaryHEs.length; i++) {
    if (used[i]) continue;

    const firstHe = boundaryHEs[i];
    const startCanon = heFromCanon[firstHe];
    const loopCanons = [];
    const loopVerts = [];
    const visitedInWalk = new Map();

    let curEdgeIdx = i;
    let curCanon = startCanon;

    while (curEdgeIdx !== -1 && !used[curEdgeIdx]) {
      used[curEdgeIdx] = 1;
      const he = boundaryHEs[curEdgeIdx];
      const ca = heFromCanon[he];
      const cb = heToCanon[he];
      const forward = curCanon === ca;
      const enterVert = forward ? heFromVert[he] : heToVert[he];
      const nextCanon = forward ? cb : ca;

      visitedInWalk.set(curCanon, loopCanons.length);
      loopCanons.push(curCanon);
      loopVerts.push(enterVert);

      if (nextCanon === startCanon && loopVerts.length >= 3) {
        loops.push(Uint32Array.from(loopVerts));
        break;
      }

      if (visitedInWalk.has(nextCanon)) {
        const subStart = visitedInWalk.get(nextCanon);
        if (loopVerts.length - subStart >= 3) {
          loops.push(Uint32Array.from(loopVerts.slice(subStart)));
        }
        break;
      }

      // Prefer forward-directed outgoing edge first, fall back to undirected boundary continuation
      let slot = incHead[nextCanon];
      let nextEdge = -1;
      while (slot !== -1) {
        const eIdx = slot >> 1;
        if (!used[eIdx]) {
          nextEdge = eIdx;
          if ((slot & 1) === 0) break; // exact directed match!
        }
        slot = incNext[slot];
      }
      curEdgeIdx = nextEdge;
      curCanon = nextCanon;
    }
  }

  // Sort loops smallest-to-largest
  loops.sort((a, b) => a.length - b.length);

  return {
    loops,
    edgeSegments,
    boundaryEdgeCount: boundaryHEs.length,
  };
}

/**
 * Fill open boundary holes/gaps using Newell-plane 2D Ear-Clipping + optional interior centroid
 * fairing & full vertex attribute interpolation (Position, Normal, Color, UV, custom attributes).
 */
export function fillMeshGaps(geometry, options = {}) {
  const { maxHoleEdges = 500, smoothCap = true } = options;

  const { loops } = scanOpenGaps(geometry);
  const eligible = loops.filter((l) => l.length >= 3 && l.length <= maxHoleEdges);
  if (eligible.length === 0) {
    return { filledHoles: 0, addedTriangles: 0 };
  }

  // Ensure indexed geometry before appending cap triangles
  if (!geometry.index) {
    const count = geometry.getAttribute('position').count;
    const seq = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
    for (let i = 0; i < count; i++) seq[i] = i;
    geometry.setIndex(new THREE.BufferAttribute(seq, 1));
  }

  const pos = geometry.getAttribute('position');
  const origVertCount = pos.count;

  // Collect extra interior centroid vertices (added when smoothCap && n >= 5 and centroid is valid)
  const extraVertAttrs = []; // each entry: { weights: Array<[vertIdx, weight]> , pos: [x,y,z] }
  const capTriIndices = [];
  let filledHoles = 0;

  for (const rawLoop of eligible) {
    // Reverse boundary walk so new cap triangles traverse (b -> a) opposite existing (a -> b)
    const n = rawLoop.length;
    const loop = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      loop[i] = rawLoop[n - 1 - i];
    }

    const pts3D = new Float64Array(n * 3);
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < n; i++) {
      const v = loop[i];
      const x = pos.getX(v), y = pos.getY(v), z = pos.getZ(v);
      pts3D[i * 3] = x;
      pts3D[i * 3 + 1] = y;
      pts3D[i * 3 + 2] = z;
      cx += x; cy += y; cz += z;
    }
    cx /= n; cy /= n; cz /= n;

    if (n === 3) {
      capTriIndices.push(loop[0], loop[1], loop[2]);
      filledHoles++;
      continue;
    }

    // Newell plane normal
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const xi = pts3D[i * 3], yi = pts3D[i * 3 + 1], zi = pts3D[i * 3 + 2];
      const xj = pts3D[j * 3], yj = pts3D[j * 3 + 1], zj = pts3D[j * 3 + 2];
      nx += (yi - yj) * (zi + zj);
      ny += (zi - zj) * (xi + xj);
      nz += (xi - xj) * (yi + yj);
    }
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-12) continue;
    nx /= nLen; ny /= nLen; nz /= nLen;

    // Orthonormal 2D basis (ux, uy, uz) x (vx, vy, vz)
    const nVec = new THREE.Vector3(nx, ny, nz);
    const ref = Math.abs(nx) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const uVec = new THREE.Vector3().crossVectors(ref, nVec).normalize();
    const vVec = new THREE.Vector3().crossVectors(nVec, uVec).normalize();

    const pts2D = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
      const dx = pts3D[i * 3] - cx;
      const dy = pts3D[i * 3 + 1] - cy;
      const dz = pts3D[i * 3 + 2] - cz;
      pts2D[i * 2] = dx * uVec.x + dy * uVec.y + dz * uVec.z;
      pts2D[i * 2 + 1] = dx * vVec.x + dy * vVec.y + dz * vVec.z;
    }

    const ears = earClip2D(pts2D, n);
    if (ears.length === 0) continue;

    if (smoothCap && n >= 6) {
      // Subdivide ear-clipped cap by inserting centroid of the hole + ring midpoints if large,
      // OR split internal cap triangles via harmonic fairing when centroid lies strictly inside 2D polygon!
      if (isPointInPolygon2D(0, 0, pts2D, n) && isStarVisibleFromOrigin2D(pts2D, n)) {
        // Star-convex hole: create a 2-ring smooth dome cap (inner half-ring + center vertex)
        const centerVertIdx = origVertCount + extraVertAttrs.length;
        const uniformWeight = 1 / n;
        const centerWeights = Array.from(loop, (vIdx) => [vIdx, uniformWeight]);
        extraVertAttrs.push({ weights: centerWeights, pos: [cx, cy, cz] });

        if (n >= 10) {
          const ringStartIdx = origVertCount + extraVertAttrs.length;
          for (let i = 0; i < n; i++) {
            const prevV = loop[(i - 1 + n) % n];
            const curV = loop[i];
            const nextV = loop[(i + 1) % n];
            const rx = 0.5 * cx + 0.5 * (0.25 * pos.getX(prevV) + 0.5 * pos.getX(curV) + 0.25 * pos.getX(nextV));
            const ry = 0.5 * cy + 0.5 * (0.25 * pos.getY(prevV) + 0.5 * pos.getY(curV) + 0.25 * pos.getY(nextV));
            const rz = 0.5 * cz + 0.5 * (0.25 * pos.getZ(prevV) + 0.5 * pos.getZ(curV) + 0.25 * pos.getZ(nextV));
            extraVertAttrs.push({
              weights: [
                [curV, 0.45],
                [prevV, 0.15],
                [nextV, 0.15],
                ...centerWeights.map(([cv, cw]) => [cv, cw * 0.25]),
              ],
              pos: [rx, ry, rz],
            });
          }
          for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            const b0 = loop[i];
            const b1 = loop[j];
            const r0 = ringStartIdx + i;
            const r1 = ringStartIdx + j;
            capTriIndices.push(b0, b1, r1);
            capTriIndices.push(b0, r1, r0);
            capTriIndices.push(r0, r1, centerVertIdx);
          }
          filledHoles++;
          continue;
        } else {
          for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            capTriIndices.push(loop[i], loop[j], centerVertIdx);
          }
          filledHoles++;
          continue;
        }
      }
    }

    // General concave/arbitrary hole: use exact 2D ear-clipping triangles
    for (let t = 0; t < ears.length; t += 3) {
      capTriIndices.push(loop[ears[t]], loop[ears[t + 1]], loop[ears[t + 2]]);
    }
    filledHoles++;
  }

  if (capTriIndices.length === 0) {
    return { filledHoles: 0, addedTriangles: 0 };
  }

  const newTotalVerts = origVertCount + extraVertAttrs.length;

  // Expand all existing BufferAttributes on geometry and interpolate values for new interior cap vertices
  if (extraVertAttrs.length > 0) {
    for (const [attrName, attr] of Object.entries(geometry.attributes)) {
      const ArrCtor = attr.array.constructor;
      const itemSize = attr.itemSize;
      const nextArr = new ArrCtor(newTotalVerts * itemSize);
      nextArr.set(attr.array);
      const nextAttr = new THREE.BufferAttribute(nextArr, itemSize, attr.normalized);

      if (attrName === 'position') {
        for (let k = 0; k < extraVertAttrs.length; k++) {
          const [px, py, pz] = extraVertAttrs[k].pos;
          nextAttr.setXYZ(origVertCount + k, px, py, pz);
        }
      } else {
        // Weighted average of boundary vertex attributes (works for color, uv, normal, _METALLIC_ROUGHNESS, etc.)
        const accum = new Float64Array(itemSize);
        for (let k = 0; k < extraVertAttrs.length; k++) {
          accum.fill(0);
          for (const [srcVert, w] of extraVertAttrs[k].weights) {
            if (itemSize >= 1) accum[0] += attr.getX(srcVert) * w;
            if (itemSize >= 2) accum[1] += attr.getY(srcVert) * w;
            if (itemSize >= 3) accum[2] += attr.getZ(srcVert) * w;
            if (itemSize >= 4) accum[3] += attr.getW(srcVert) * w;
          }
          const dst = origVertCount + k;
          if (itemSize === 1) nextAttr.setX(dst, accum[0]);
          else if (itemSize === 2) nextAttr.setXY(dst, accum[0], accum[1]);
          else if (itemSize === 3) nextAttr.setXYZ(dst, accum[0], accum[1], accum[2]);
          else if (itemSize >= 4) nextAttr.setXYZW(dst, accum[0], accum[1], accum[2], accum[3]);
        }
      }

      geometry.setAttribute(attrName, nextAttr);
    }
  }

  // Append new cap indices
  const oldIdx = geometry.index.array;
  const totalIndices = oldIdx.length + capTriIndices.length;
  const IdxCtor = newTotalVerts > 65535 ? Uint32Array : Uint16Array;
  const nextIdx = new IdxCtor(totalIndices);
  nextIdx.set(oldIdx);
  for (let i = 0; i < capTriIndices.length; i++) {
    nextIdx[oldIdx.length + i] = capTriIndices[i];
  }
  geometry.setIndex(new THREE.BufferAttribute(nextIdx, 1));

  // If geometry uses material groups, extend the last group to include the filled cap
  if (geometry.groups.length > 0) {
    const last = geometry.groups[geometry.groups.length - 1];
    last.count += capTriIndices.length;
  }

  invalidateMeshTopology(geometry);

  // Fair newly added interior cap vertices if any
  if (smoothCap && extraVertAttrs.length > 0) {
    const updatedPos = geometry.getAttribute('position');
    const topo = getMeshTopology(geometry);
    for (let iter = 0; iter < 6; iter++) {
      for (let v = origVertCount; v < newTotalVerts; v++) {
        const c = topo.canonOfVert[v];
        const s = topo.adjOffsets[c];
        const e = topo.adjOffsets[c + 1];
        const deg = e - s;
        if (deg === 0) continue;
        let sx = 0, sy = 0, sz = 0;
        for (let j = s; j < e; j++) {
          const rep = topo.canonRepVert[topo.adjNeighbors[j]];
          sx += updatedPos.getX(rep);
          sy += updatedPos.getY(rep);
          sz += updatedPos.getZ(rep);
        }
        updatedPos.setXYZ(v, sx / deg, sy / deg, sz / deg);
      }
    }
    updatedPos.needsUpdate = true;
    invalidateMeshBVH(geometry);
  }

  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  recomputeWeldedNormals(geometry);

  return {
    filledHoles,
    addedTriangles: Math.floor(capTriIndices.length / 3),
  };
}

function earClip2D(pts2D, n) {
  const V = new Int32Array(n);
  // Ensure CCW 2D polygon orientation for ear test
  let signedArea = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    signedArea += pts2D[i * 2] * pts2D[j * 2 + 1] - pts2D[j * 2] * pts2D[i * 2 + 1];
  }
  const flip = signedArea < 0;
  for (let i = 0; i < n; i++) {
    V[i] = flip ? n - 1 - i : i;
  }

  const outTris = [];
  let nv = n;
  let guard = 4 * nv;
  let v = nv - 1;

  const isEar = (u, w, t, count) => {
    const ax = pts2D[V[u] * 2], ay = pts2D[V[u] * 2 + 1];
    const bx = pts2D[V[w] * 2], by = pts2D[V[w] * 2 + 1];
    const cx = pts2D[V[t] * 2], cy = pts2D[V[t] * 2 + 1];

    const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (cross <= 1e-11) return false;

    for (let p = 0; p < count; p++) {
      if (p === u || p === w || p === t) continue;
      const px = pts2D[V[p] * 2], py = pts2D[V[p] * 2 + 1];
      const c1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
      const c2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
      const c3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
      if (c1 >= -1e-11 && c2 >= -1e-11 && c3 >= -1e-11) return false;
    }
    return true;
  };

  while (nv > 2) {
    if (guard-- <= 0) {
      // Fallback fan for degenerate/self-overlapping noisy hole loop
      for (let i = 1; i < nv - 1; i++) {
        if (flip) outTris.push(V[0], V[i + 1], V[i]);
        else outTris.push(V[0], V[i], V[i + 1]);
      }
      break;
    }

    let u = v;
    if (nv <= u) u = 0;
    v = u + 1;
    if (nv <= v) v = 0;
    let w = v + 1;
    if (nv <= w) w = 0;

    if (isEar(u, v, w, nv)) {
      if (flip) outTris.push(V[u], V[w], V[v]);
      else outTris.push(V[u], V[v], V[w]);

      for (let s = v; s < nv - 1; s++) V[s] = V[s + 1];
      nv--;
      guard = 2 * nv;
    }
  }

  return outTris;
}

function isPointInPolygon2D(px, py, pts2D, n) {
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts2D[i * 2], yi = pts2D[i * 2 + 1];
    const xj = pts2D[j * 2], yj = pts2D[j * 2 + 1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function isStarVisibleFromOrigin2D(pts2D, n) {
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const cross = pts2D[i * 2] * pts2D[j * 2 + 1] - pts2D[j * 2] * pts2D[i * 2 + 1];
    if (Math.abs(cross) < 1e-10) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

/**
 * Weld close/duplicate vertices within tolerance to seal hairline seam cracks.
 */
export function weldCloseVertices(geometry, tolerance = 1e-4) {
  const beforeVerts = geometry.getAttribute('position')?.count || 0;
  // Temporarily clear morphAttributes if empty so mergeVertices succeeds cleanly
  const welded = mergeVertices(geometry, tolerance);
  restoreGeometrySnapshot(geometry, snapshotGeometry(welded));
  recomputeWeldedNormals(geometry);
  const afterVerts = geometry.getAttribute('position')?.count || 0;
  return { beforeVerts, afterVerts, mergedCount: Math.max(0, beforeVerts - afterVerts) };
}

/**
 * Remove tiny disconnected floating fragments/crumbs while keeping main connected component(s).
 */
export function removeFloatingIslands(geometry, minRatioOfLargest = 0.02) {
  const topo = getMeshTopology(geometry);
  const { triCount, triNeighbors } = topo;
  if (triCount === 0) return { removedFaces: 0, removedIslands: 0 };

  const compOfTri = new Int32Array(triCount).fill(-1);
  const compSizes = [];
  const queue = new Uint32Array(triCount);
  let largestSize = 0;

  for (let t = 0; t < triCount; t++) {
    if (compOfTri[t] !== -1) continue;
    const compId = compSizes.length;
    let head = 0, tail = 0;
    queue[tail++] = t;
    compOfTri[t] = compId;
    let size = 0;

    while (head < tail) {
      const cur = queue[head++];
      size++;
      const base = cur * 3;
      for (let k = 0; k < 3; k++) {
        const nb = triNeighbors[base + k];
        if (nb !== -1 && compOfTri[nb] === -1) {
          compOfTri[nb] = compId;
          queue[tail++] = nb;
        }
      }
    }
    compSizes.push(size);
    if (size > largestSize) largestSize = size;
  }

  if (compSizes.length <= 1) return { removedFaces: 0, removedIslands: 0 };

  const minFaces = Math.max(2, Math.floor(largestSize * minRatioOfLargest));
  const keepMask = new Uint8Array(triCount);
  let removedFaces = 0;
  const removedComps = new Set();

  for (let t = 0; t < triCount; t++) {
    const cid = compOfTri[t];
    if (compSizes[cid] >= minFaces) {
      keepMask[t] = 1;
    } else {
      removedFaces++;
      removedComps.add(cid);
    }
  }

  if (removedFaces === 0) return { removedFaces: 0, removedIslands: 0 };

  filterGeometryTriangles(geometry, keepMask);
  return { removedFaces, removedIslands: removedComps.size };
}

/**
 * Keep only triangles where keepMask[t] === 1 (used for Delete Selected Region & Clean Islands).
 */
export function filterGeometryTriangles(geometry, keepMask) {
  const pos = geometry.getAttribute('position');
  const idxAttr = geometry.index;
  const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(pos.count / 3);
  const idxArr = idxAttr ? idxAttr.array : null;

  let keptTris = 0;
  for (let t = 0; t < triCount; t++) {
    if (keepMask[t]) keptTris++;
  }

  const Ctor = pos.count > 65535 ? Uint32Array : Uint16Array;
  const nextIdx = new Ctor(keptTris * 3);
  let w = 0;
  for (let t = 0; t < triCount; t++) {
    if (!keepMask[t]) continue;
    nextIdx[w++] = idxArr ? idxArr[t * 3] : t * 3;
    nextIdx[w++] = idxArr ? idxArr[t * 3 + 1] : t * 3 + 1;
    nextIdx[w++] = idxArr ? idxArr[t * 3 + 2] : t * 3 + 2;
  }

  geometry.setIndex(new THREE.BufferAttribute(nextIdx, 1));
  geometry.clearGroups();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  invalidateMeshTopology(geometry);
}

/**
 * Build a compact new BufferGeometry containing ONLY the triangles where mask[t] === 1
 * (used when splitting a selected region out into its own independent Mesh & Material).
 */
export function extractSubGeometryByFaceMask(geometry, faceMask) {
  const pos = geometry.getAttribute('position');
  const idxAttr = geometry.index;
  const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(pos.count / 3);
  const idxArr = idxAttr ? idxAttr.array : null;

  const vertRemap = new Int32Array(pos.count).fill(-1);
  const usedVerts = [];
  let subTriCount = 0;

  for (let t = 0; t < triCount; t++) {
    if (!faceMask[t]) continue;
    subTriCount++;
    for (let k = 0; k < 3; k++) {
      const v = idxArr ? idxArr[t * 3 + k] : t * 3 + k;
      if (vertRemap[v] === -1) {
        vertRemap[v] = usedVerts.length;
        usedVerts.push(v);
      }
    }
  }

  if (subTriCount === 0) return null;

  const subGeo = new THREE.BufferGeometry();
  const newVertCount = usedVerts.length;

  for (const [name, attr] of Object.entries(geometry.attributes)) {
    const ArrCtor = attr.array.constructor;
    const itemSize = attr.itemSize;
    const arr = new ArrCtor(newVertCount * itemSize);
    const dstAttr = new THREE.BufferAttribute(arr, itemSize, attr.normalized);

    for (let nv = 0; nv < newVertCount; nv++) {
      const sv = usedVerts[nv];
      if (itemSize === 1) dstAttr.setX(nv, attr.getX(sv));
      else if (itemSize === 2) dstAttr.setXY(nv, attr.getX(sv), attr.getY(sv));
      else if (itemSize === 3) dstAttr.setXYZ(nv, attr.getX(sv), attr.getY(sv), attr.getZ(sv));
      else if (itemSize >= 4) dstAttr.setXYZW(nv, attr.getX(sv), attr.getY(sv), attr.getZ(sv), attr.getW(sv));
    }
    subGeo.setAttribute(name, dstAttr);
  }

  const IdxCtor = newVertCount > 65535 ? Uint32Array : Uint16Array;
  const subIdx = new IdxCtor(subTriCount * 3);
  let w = 0;
  for (let t = 0; t < triCount; t++) {
    if (!faceMask[t]) continue;
    subIdx[w++] = vertRemap[idxArr ? idxArr[t * 3] : t * 3];
    subIdx[w++] = vertRemap[idxArr ? idxArr[t * 3 + 1] : t * 3 + 1];
    subIdx[w++] = vertRemap[idxArr ? idxArr[t * 3 + 2] : t * 3 + 2];
  }
  subGeo.setIndex(new THREE.BufferAttribute(subIdx, 1));
  subGeo.computeBoundingBox();
  subGeo.computeBoundingSphere();
  return subGeo;
}

// ==========================================
// REGION SELECTION & VERTEX COLOR PAINTING
// ==========================================

/**
 * Flood-fill region selection starting from `seedFace`:
 * - mode: 'smart' (color tolerance + crease angle), 'color' (color tolerance), 'angle' (crease angle), 'island' (entire connected piece)
 */
export function floodSelectRegion(geometry, seedFace, outMask, options = {}) {
  const {
    mode = 'smart', // 'smart' | 'color' | 'angle' | 'island'
    colorTolerance = 0.22,
    maxAngleDeg = 42,
    additive = true,
  } = options;

  const topo = getMeshTopology(geometry);
  const { triCount, triNeighbors } = topo;
  if (seedFace < 0 || seedFace >= triCount) return 0;

  if (!additive) outMask.fill(0);

  const pos = geometry.getAttribute('position');
  const colorAttr = geometry.getAttribute('color');
  const idxArr = geometry.index ? geometry.index.array : null;

  const useAngle = mode === 'smart' || mode === 'angle';
  const useColor = (mode === 'smart' || mode === 'color') && Boolean(colorAttr);
  const minDot = Math.cos(THREE.MathUtils.degToRad(maxAngleDeg));
  const tolSq = colorTolerance * colorTolerance * 3;

  const getFaceNormal = (t, out) => {
    const i0 = idxArr ? idxArr[t * 3] : t * 3;
    const i1 = idxArr ? idxArr[t * 3 + 1] : t * 3 + 1;
    const i2 = idxArr ? idxArr[t * 3 + 2] : t * 3 + 2;
    const ax = pos.getX(i0), ay = pos.getY(i0), az = pos.getZ(i0);
    const ux = pos.getX(i1) - ax, uy = pos.getY(i1) - ay, uz = pos.getZ(i1) - az;
    const vx = pos.getX(i2) - ax, vy = pos.getY(i2) - ay, vz = pos.getZ(i2) - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    out[0] = nx / l; out[1] = ny / l; out[2] = nz / l;
  };

  const linToSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
  const getFaceSrgb = (t, out) => {
    const i0 = idxArr ? idxArr[t * 3] : t * 3;
    const i1 = idxArr ? idxArr[t * 3 + 1] : t * 3 + 1;
    const i2 = idxArr ? idxArr[t * 3 + 2] : t * 3 + 2;
    const r = (colorAttr.getX(i0) + colorAttr.getX(i1) + colorAttr.getX(i2)) / 3;
    const g = (colorAttr.getY(i0) + colorAttr.getY(i1) + colorAttr.getY(i2)) / 3;
    const b = (colorAttr.getZ(i0) + colorAttr.getZ(i1) + colorAttr.getZ(i2)) / 3;
    out[0] = linToSrgb(Math.max(0, r));
    out[1] = linToSrgb(Math.max(0, g));
    out[2] = linToSrgb(Math.max(0, b));
  };

  const seedCol = [0, 0, 0];
  const candCol = [0, 0, 0];
  if (useColor) getFaceSrgb(seedFace, seedCol);

  const curNorm = [0, 0, 0];
  const nbNorm = [0, 0, 0];

  const visited = new Uint8Array(triCount);
  const queue = new Uint32Array(triCount);
  let head = 0, tail = 0;

  visited[seedFace] = 1;
  outMask[seedFace] = 1;
  queue[tail++] = seedFace;
  let added = 1;

  while (head < tail) {
    const cur = queue[head++];
    if (useAngle) getFaceNormal(cur, curNorm);

    const base = cur * 3;
    for (let k = 0; k < 3; k++) {
      const nb = triNeighbors[base + k];
      if (nb === -1 || visited[nb]) continue;

      if (useAngle) {
        getFaceNormal(nb, nbNorm);
        const dot = Math.abs(
          curNorm[0] * nbNorm[0] + curNorm[1] * nbNorm[1] + curNorm[2] * nbNorm[2]
        );
        if (dot < minDot) continue;
      }

      if (useColor) {
        getFaceSrgb(nb, candCol);
        const dr = candCol[0] - seedCol[0];
        const dg = candCol[1] - seedCol[1];
        const db = candCol[2] - seedCol[2];
        if (dr * dr + dg * dg + db * db > tolSq) continue;
      }

      visited[nb] = 1;
      outMask[nb] = 1;
      queue[tail++] = nb;
      added++;
    }
  }

  return added;
}

/**
 * Grow or shrink `faceMask` by 1 topological vertex ring.
 */
export function expandOrShrinkRegion(geometry, faceMask, grow = true) {
  const topo = getMeshTopology(geometry);
  const { triCount, canonCount, canonOfVert } = topo;
  const idxArr = geometry.index ? geometry.index.array : null;

  const canonTag = new Uint8Array(canonCount);
  const targetState = grow ? 1 : 0;
  const triggerState = grow ? 1 : 0;

  for (let t = 0; t < triCount; t++) {
    if (faceMask[t] === triggerState) {
      canonTag[canonOfVert[idxArr ? idxArr[t * 3] : t * 3]] = 1;
      canonTag[canonOfVert[idxArr ? idxArr[t * 3 + 1] : t * 3 + 1]] = 1;
      canonTag[canonOfVert[idxArr ? idxArr[t * 3 + 2] : t * 3 + 2]] = 1;
    }
  }

  for (let t = 0; t < triCount; t++) {
    const c0 = canonOfVert[idxArr ? idxArr[t * 3] : t * 3];
    const c1 = canonOfVert[idxArr ? idxArr[t * 3 + 1] : t * 3 + 1];
    const c2 = canonOfVert[idxArr ? idxArr[t * 3 + 2] : t * 3 + 2];
    if (canonTag[c0] || canonTag[c1] || canonTag[c2]) {
      faceMask[t] = targetState;
    }
  }
}

/**
 * Select faces whose centroids fall inside a 2D screen-space lasso polygon (in NDC [-1, 1]).
 */
export function selectFacesByScreenLasso(mesh, camera, lassoNdcPoints, faceMask, options = {}) {
  const { throughMesh = true, subtract = false } = options;
  if (!lassoNdcPoints || lassoNdcPoints.length < 3) return;

  const geometry = mesh.geometry;
  const pos = geometry.getAttribute('position');
  if (!pos) return;

  const idxAttr = geometry.index;
  const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(pos.count / 3);
  const idxArr = idxAttr ? idxAttr.array : null;

  const nPoly = lassoNdcPoints.length;
  const polyFlat = new Float64Array(nPoly * 2);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < nPoly; i++) {
    const px = lassoNdcPoints[i].x;
    const py = lassoNdcPoints[i].y;
    polyFlat[i * 2] = px;
    polyFlat[i * 2 + 1] = py;
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }

  mesh.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  const mvp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
  const e = mvp.elements;

  // Camera position in mesh local space for front-facing check when throughMesh === false
  const localCam = new THREE.Vector3().copy(camera.position);
  const invWorld = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
  localCam.applyMatrix4(invWorld);

  const val = subtract ? 0 : 1;

  for (let t = 0; t < triCount; t++) {
    const i0 = idxArr ? idxArr[t * 3] : t * 3;
    const i1 = idxArr ? idxArr[t * 3 + 1] : t * 3 + 1;
    const i2 = idxArr ? idxArr[t * 3 + 2] : t * 3 + 2;

    const ax = pos.getX(i0), ay = pos.getY(i0), az = pos.getZ(i0);
    const bx = pos.getX(i1), by = pos.getY(i1), bz = pos.getZ(i1);
    const cx = pos.getX(i2), cy = pos.getY(i2), cz = pos.getZ(i2);

    const mx = (ax + bx + cx) * 0.33333334;
    const my = (ay + by + cy) * 0.33333334;
    const mz = (az + bz + cz) * 0.33333334;

    const w = e[3] * mx + e[7] * my + e[11] * mz + e[15];
    if (w <= 0.0001) continue;
    const invW = 1 / w;
    const ndcX = (e[0] * mx + e[4] * my + e[8] * mz + e[12]) * invW;
    const ndcY = (e[1] * mx + e[5] * my + e[9] * mz + e[13]) * invW;

    if (ndcX < minX || ndcX > maxX || ndcY < minY || ndcY > maxY) continue;

    if (!throughMesh) {
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const toCamX = localCam.x - mx;
      const toCamY = localCam.y - my;
      const toCamZ = localCam.z - mz;
      if (nx * toCamX + ny * toCamY + nz * toCamZ < 0) continue;
    }

    if (isPointInPolygon2D(ndcX, ndcY, polyFlat, nPoly)) {
      faceMask[t] = val;
    }
  }
}

/**
 * Sample the sRGB hex color at a given triangle on a mesh (reads vertex colors + material tint).
 */
export function sampleMeshColorHex(mesh, faceIndex) {
  const geo = mesh.geometry;
  const colAttr = geo.getAttribute('color');
  const idxArr = geo.index ? geo.index.array : null;
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;

  const sampled = new THREE.Color(1, 1, 1);
  if (colAttr && faceIndex >= 0) {
    const i0 = idxArr ? idxArr[faceIndex * 3] : faceIndex * 3;
    const i1 = idxArr ? idxArr[faceIndex * 3 + 1] : faceIndex * 3 + 1;
    const i2 = idxArr ? idxArr[faceIndex * 3 + 2] : faceIndex * 3 + 2;
    sampled.setRGB(
      (colAttr.getX(i0) + colAttr.getX(i1) + colAttr.getX(i2)) / 3,
      (colAttr.getY(i0) + colAttr.getY(i1) + colAttr.getY(i2)) / 3,
      (colAttr.getZ(i0) + colAttr.getZ(i1) + colAttr.getZ(i2)) / 3
    );
  }
  if (mat?.color && (!colAttr || mat.vertexColors)) {
    sampled.multiply(mat.color);
  }
  return `#${sampled.getHexString()}`;
}

/**
 * Ensure a mesh's geometry has a `color` BufferAttribute and its material has `vertexColors = true`.
 * If creating `color` for the first time on a mesh whose material has a non-white tint,
 * bakes the existing material tint into the initial vertex colors (cloning shared material if needed)
 * so unselected regions look identical while newly colored regions show true target colors!
 */
export function ensureMeshVertexColors(mesh, sceneRoot = null) {
  const geo = mesh.geometry;
  let colAttr = geo.getAttribute('color');

  // If mesh shares its material with other meshes in the scene, clone material first so enabling
  // vertexColors or normalizing baseColorFactor to white doesn't alter sibling meshes.
  if (sceneRoot && mesh.material && !Array.isArray(mesh.material)) {
    let uses = 0;
    sceneRoot.traverse((n) => {
      if (n.isMesh && n.material === mesh.material) uses++;
    });
    if (uses > 1) {
      const cloned = mesh.material.clone();
      cloned.name = `${mesh.material.name || 'Material'} (Painted)`;
      mesh.material = cloned;
    }
  }

  const primaryMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;

  if (!colAttr) {
    const count = geo.getAttribute('position').count;
    const arr = new Float32Array(count * 3);
    const initR = primaryMat?.color ? primaryMat.color.r : 1.0;
    const initG = primaryMat?.color ? primaryMat.color.g : 1.0;
    const initB = primaryMat?.color ? primaryMat.color.b : 1.0;
    for (let i = 0; i < count; i++) {
      arr[i * 3] = initR;
      arr[i * 3 + 1] = initG;
      arr[i * 3 + 2] = initB;
    }
    colAttr = new THREE.BufferAttribute(arr, 3);
    geo.setAttribute('color', colAttr);

    if (primaryMat?.color && !Array.isArray(mesh.material)) {
      primaryMat.color.setRGB(1, 1, 1);
    }
  }

  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const m of mats) {
    if (m && !m.vertexColors) {
      m.vertexColors = true;
      m.needsUpdate = true;
    }
  }
  return colAttr;
}

/**
 * Split vertices along the seam between selected & unselected faces so region coloring has
 * razor-sharp edges without bleeding across shared boundary vertices.
 */
export function splitSelectionBorderVertices(geometry, faceMask) {
  const pos = geometry.getAttribute('position');
  if (!pos) return false;

  if (!geometry.index) {
    // Non-indexed geometry already has unshared per-triangle vertices!
    return false;
  }

  const idxArr = geometry.index.array;
  const vertCount = pos.count;
  const triCount = Math.floor(idxArr.length / 3);

  const usedInSel = new Uint8Array(vertCount);
  const usedInUnsel = new Uint8Array(vertCount);

  for (let t = 0; t < triCount; t++) {
    const flag = faceMask[t] ? usedInSel : usedInUnsel;
    flag[idxArr[t * 3]] = 1;
    flag[idxArr[t * 3 + 1]] = 1;
    flag[idxArr[t * 3 + 2]] = 1;
  }

  const dupOfVert = new Int32Array(vertCount).fill(-1);
  const srcOfExtra = [];
  for (let v = 0; v < vertCount; v++) {
    if (usedInSel[v] && usedInUnsel[v]) {
      dupOfVert[v] = vertCount + srcOfExtra.length;
      srcOfExtra.push(v);
    }
  }

  if (srcOfExtra.length === 0) return false;

  const newTotalVerts = vertCount + srcOfExtra.length;
  for (const [name, attr] of Object.entries(geometry.attributes)) {
    const ArrCtor = attr.array.constructor;
    const itemSize = attr.itemSize;
    const nextArr = new ArrCtor(newTotalVerts * itemSize);
    nextArr.set(attr.array);
    const nextAttr = new THREE.BufferAttribute(nextArr, itemSize, attr.normalized);

    for (let k = 0; k < srcOfExtra.length; k++) {
      const sv = srcOfExtra[k];
      const dv = vertCount + k;
      if (itemSize === 1) nextAttr.setX(dv, attr.getX(sv));
      else if (itemSize === 2) nextAttr.setXY(dv, attr.getX(sv), attr.getY(sv));
      else if (itemSize === 3) nextAttr.setXYZ(dv, attr.getX(sv), attr.getY(sv), attr.getZ(sv));
      else if (itemSize >= 4) nextAttr.setXYZW(dv, attr.getX(sv), attr.getY(sv), attr.getZ(sv), attr.getW(sv));
    }
    geometry.setAttribute(name, nextAttr);
  }

  const IdxCtor = newTotalVerts > 65535 ? Uint32Array : idxArr.constructor;
  const nextIdx = new IdxCtor(idxArr.length);
  nextIdx.set(idxArr);

  for (let t = 0; t < triCount; t++) {
    if (!faceMask[t]) continue;
    for (let k = 0; k < 3; k++) {
      const v = nextIdx[t * 3 + k];
      if (dupOfVert[v] !== -1) {
        nextIdx[t * 3 + k] = dupOfVert[v];
      }
    }
  }

  geometry.setIndex(new THREE.BufferAttribute(nextIdx, 1));
  invalidateMeshTopology(geometry);
  return true;
}

/**
 * Apply a color to all faces where `faceMask[t] === 1`.
 * Supports blendMode: 'tint' (preserves surface shading/AO detail!), 'replace' (flat solid), 'multiply'.
 */
export function applyColorToFaceRegion(mesh, faceMask, options = {}) {
  const {
    hexColor = '#ff6b6b',
    blendMode = 'tint', // 'tint' | 'replace' | 'multiply'
    strength = 1.0,
    sharpBorder = true,
    sceneRoot = null,
  } = options;

  const geometry = mesh.geometry;
  let splitOccurred = false;
  if (sharpBorder) {
    splitOccurred = splitSelectionBorderVertices(geometry, faceMask);
  }

  const colAttr = ensureMeshVertexColors(mesh, sceneRoot);
  const pos = geometry.getAttribute('position');
  const idxArr = geometry.index ? geometry.index.array : null;
  const triCount = idxArr ? Math.floor(idxArr.length / 3) : Math.floor(pos.count / 3);

  const vertMask = new Uint8Array(pos.count);
  let vertSelectedCount = 0;
  let lumSum = 0;

  for (let t = 0; t < triCount; t++) {
    if (!faceMask[t]) continue;
    for (let k = 0; k < 3; k++) {
      const v = idxArr ? idxArr[t * 3 + k] : t * 3 + k;
      if (!vertMask[v]) {
        vertMask[v] = 1;
        vertSelectedCount++;
        const r = colAttr.getX(v);
        const g = colAttr.getY(v);
        const b = colAttr.getZ(v);
        lumSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
    }
  }

  if (vertSelectedCount === 0) return { paintedVertices: 0, splitOccurred };

  const avgLum = Math.max(lumSum / vertSelectedCount, 0.04);
  const target = new THREE.Color(hexColor);
  const alpha = Math.min(1, Math.max(0, strength));

  for (let v = 0; v < pos.count; v++) {
    if (!vertMask[v]) continue;
    const or = colAttr.getX(v);
    const og = colAttr.getY(v);
    const ob = colAttr.getZ(v);

    let nr, ng, nb;
    if (blendMode === 'tint') {
      // Preserve local shading/AO variations around region mean luminance
      const lum = 0.2126 * or + 0.7152 * og + 0.0722 * ob;
      const shadeFactor = Math.min(1.65, Math.max(0.2, lum / avgLum));
      nr = Math.min(1, target.r * shadeFactor);
      ng = Math.min(1, target.g * shadeFactor);
      nb = Math.min(1, target.b * shadeFactor);
    } else if (blendMode === 'multiply') {
      nr = or * target.r;
      ng = og * target.g;
      nb = ob * target.b;
    } else {
      nr = target.r;
      ng = target.g;
      nb = target.b;
    }

    colAttr.setXYZ(
      v,
      or + (nr - or) * alpha,
      og + (ng - og) * alpha,
      ob + (nb - ob) * alpha
    );
  }

  colAttr.needsUpdate = true;
  return { paintedVertices: vertSelectedCount, splitOccurred };
}

/**
 * Interactive 3D Vertex Paint Brush dab with smooth radial falloff.
 */
export function paintColorBrushDab(
  mesh,
  localCenter,
  localRadius,
  hexColor,
  strength = 0.75,
  blendMode = 'tint',
  sceneRoot = null
) {
  const geometry = mesh.geometry;
  const pos = geometry.getAttribute('position');
  if (!pos) return false;

  const bvh = getMeshBVH(geometry);
  const hitTris = bvh.queryTrianglesInSphere(
    localCenter.x,
    localCenter.y,
    localCenter.z,
    localRadius,
    _scratchTris
  );
  if (hitTris.length === 0) return false;

  const colAttr = ensureMeshVertexColors(mesh, sceneRoot);
  const idxArr = geometry.index ? geometry.index.array : null;
  const target = new THREE.Color(hexColor);
  const rSq = localRadius * localRadius;
  const visitedVerts = new Set();

  for (let i = 0; i < hitTris.length; i++) {
    const t = hitTris[i];
    for (let k = 0; k < 3; k++) {
      const v = idxArr ? idxArr[t * 3 + k] : t * 3 + k;
      if (visitedVerts.has(v)) continue;
      visitedVerts.add(v);

      const dx = pos.getX(v) - localCenter.x;
      const dy = pos.getY(v) - localCenter.y;
      const dz = pos.getZ(v) - localCenter.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq >= rSq) continue;

      const falloff = 1 - dSq / rSq;
      const w = falloff * falloff * strength;

      const or = colAttr.getX(v);
      const og = colAttr.getY(v);
      const ob = colAttr.getZ(v);

      let nr = target.r, ng = target.g, nb = target.b;
      if (blendMode === 'tint') {
        const lum = Math.min(1.4, Math.max(0.28, 0.2126 * or + 0.7152 * og + 0.0722 * ob));
        // Blend subtle shading detail so painted strokes still retain form cues
        const factor = 0.45 + 0.55 * lum;
        nr = Math.min(1, target.r * factor);
        ng = Math.min(1, target.g * factor);
        nb = Math.min(1, target.b * factor);
      } else if (blendMode === 'multiply') {
        nr = or * target.r;
        ng = og * target.g;
        nb = ob * target.b;
      }

      colAttr.setXYZ(v, or + (nr - or) * w, og + (ng - og) * w, ob + (nb - ob) * w);
    }
  }

  colAttr.needsUpdate = true;
  return visitedVerts.size > 0;
}
