# GLB Studio Editor (`glbEditor`)

An interactive, offline-capable Three.js **3D & GLB Asset Editor** accelerated by a custom TypedArray BVH & half-edge topology engine so even 1M+ vertex / 2M+ triangle `.glb` assets edit smoothly at 60fps.

## Key Capabilities

### 1. Region Selection, Vertex Painting & Mesh Splitting
- **Multiple Region Selection Tools**:
  - **Brush Select (`B`)**: Paint-select faces directly on the 3D surface (`[ / ]` adjusts brush size, hold `Alt` or toggle `Erase Mode` to subtract).
  - **2D Freehand Lasso (`L`)**: Draw a screen-space lasso over any limb/part (`Lasso Through` selects backfaces too; hold `Shift` to add, `Alt` to subtract).
  - **Magic Wand Flood Select (`M`)**: Click any spot on the mesh to flood-select contiguous faces by **Color Similarity**, **Crease Angle**, **Smart Color + Angle**, or **Whole Connected Part**.
  - **Grow (`+`)**, **Shrink (`−`)**, **Invert**, **Select All**, and **Clear (`Esc`)** region modifiers.
- **Change Color for Selected Region & Direct Paint Brush (`P`)**:
  - **Tint (Keep Shading)** mode preserves subtle surface luminance/AO detail while shifting color; **Solid Flat Color** and **Multiply** modes also supported.
  - **Crisp Region Border** automatically splits shared seam vertices so region colors never bleed into adjacent faces.
  - **Eyedropper (`💧 Pick`)** samples existing surface colors directly from the 3D model, plus quick color swatches and a live 3D **Paint Brush (`P`)** with smooth radial falloff.
- **Region Geometry Operations**:
  - **Split to Mesh**: Extracts the selected region into its own independent `Mesh` and cloned PBR `Material`.
  - **Smooth Region**: Smooths only the selected region while locking surrounding geometry.
  - **Delete Faces**: Deletes selected faces cleanly.

### 2. Smooth the Object
- **Taubin Volume-Preserving Smooth** (relaxes noisy/bumpy surfaces without shrinking thin features) and **Laplacian Smooth**, with welded UV/normal seam preservation so seams never tear.
- **Interactive 3D Smooth Brush (`V`)**: Drag directly over rough spots on the mesh to smooth locally in real time.
- **Smooth Normals**: Recomputes smooth welded vertex normals across seams.

### 3. Fill Out the Gap & Mesh Repair
- **Scan Gaps**: Detects open boundary half-edge loops and highlights all open holes/cracks in glowing orange lines in the 3D viewport.
- **Fill Gaps**: Seals open holes using Newell-plane 2D Ear-Clipping + multi-ring interior fairing (`Smooth & blend filled patch`), interpolating `POSITION`, `NORMAL`, `COLOR_0`, `UV`, and custom attributes across filled caps.
- **Weld Seams** & **Clean Debris**: Merges micro-crack duplicate vertices and removes tiny disconnected floating islands common in AI-generated 3D meshes.

### 4. PBR Material Editor, Scene Transforms & `.glb` Export
- Full glTF 2.0 PBR Material & Texture slot editor (`Base Color`, `Metalness`, `Roughness`, `Emissive`, `Opacity`, `Alpha Cutout`, `Double-Sided`, presets, texture swap/extract/clear).
- Transform gizmos (`Q/G/E/S`), Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), and binary **Save `.glb` (`Ctrl+S`)** export via `GLTFExporter`.

## Run Locally

```bash
cd glbEditor
npm install
npm run dev
```

Then open `http://localhost:5174`.
