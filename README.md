# 3MF Gradient Editor

**Layer-by-layer colour gradients for any multi-colour 3D printer, built from classic 1D halftone / dithering patterns.**

It works with AMS / MMU-style filament changers, multi-head or tool-changer printers, and even single-extruder printers with manual filament swaps (M600). If your slicer can print the project with several filaments, it can print the gradient.

Load a `.3mf`, define one or more gradient zones, pick a pattern (Bresenham, PWM, frequency, Bayer…), preview it in 3D, and download a modified `.3mf`. The app writes the gradient as layer ranges in `Metadata/layer_config_ranges.xml`, the same per-height settings you get in Bambu Studio with *Height range modifier*. No painting is needed. The 3MF comes from Bambu Studio (and should also work with compatible slicers such as OrcaSlicer), but the printer can be any multi-colour printer that slicer supports.

It is a single static web page that runs entirely in your browser. Nothing is uploaded.

**▶ Live app: https://3mfge.santo.fr**

![3MF Gradient Editor](docs/screenshot.png)

*Printed result: blue → red gradient with the PWM pattern, 2 filaments, 0.2 mm layers.*

![Printed infinity cube with a blue to red layer gradient](docs/printed.jpeg)

---

## Why

A multi-colour printer can't mix two filaments within a layer, but it can choose which filament prints **each layer**. If you vary the proportion of colour-B layers along the height, the eye blends them into a gradient. This is exactly how halftone line screens work in print.

Doing this by hand in the slicer means creating dozens of height ranges. This tool computes them for you.

## Features

- **Reads your project**: filament colours, layer height, first-layer height, base extruder for each object, and real object height (from the mesh, transforms included).
- **Multiple zones**: each zone goes from colour A (bottom) to colour B (top) between two Z heights. Chain zones for 3 colours or more (1→2, then 2→3).
- **Mirror**: a zone can compute its pattern from the top instead of the bottom. The **⧉ Duplicate as mirror** button adds the reflected zone right above, so a gradient and its mirror meet exactly symmetrically (e.g. red → blue → red).
- **Patterns**:

  | Algorithm | What it does |
  |---|---|
  | **Bresenham / 1D error diffusion** | Spreads B layers as evenly as possible; 1:1 alternation in the middle. |
  | **PWM (fixed-period blocks)** | Blocks of N cells; the share of B inside each block grows (variable line width). Alignment can be centred (classic halftone), block start or block end. |
  | **Frequency** | Lines of constant thickness; only the spacing changes. You can choose whether the fixed lines are A or B. |
  | **Symmetric frequency** | Spaced B lines below 50 %, then spaced A lines above, so both ends look alike. |
  | **Ordered dither (1D Bayer)** | Bit-reversal thresholds over a period N, which gives a regular repeating pattern. |
  | **Random** | Seeded noise; organic, non-repeating look. |
  | **Threshold / Solid** | Hard switch at 50 %, or a single colour. |

- **Shaping**: linear, ease-in, ease-out, smoothstep or gamma curve; start/end density (%); **cell size** to group N layers so that every stripe is at least N layers thick.
- **Preview**:
  - a **three.js 3D view** of the object, coloured layer by layer;
  - 2D strips comparing *Target*, *Result* and the ranges already in the *File*;
  - a **side-by-side comparison** of all algorithms with your settings (click a column to apply it).
- **Stats**: layer count, ranges written, and above all the **number of filament changes**. Each change costs a purge, so this lets you compare patterns: on the cube above, Bresenham needs 49 changes and PWM only 15.
- **Export**: download the modified `.3mf`, or copy / download the XML only. Only `layer_config_ranges.xml` is rewritten; every other file in the archive is copied byte for byte. Ranges of other objects are kept.
- **English / French** interface.

## Usage

1. Prepare your project in Bambu Studio (or a compatible slicer): printer, filaments, plate. Save it as `.3mf`.
2. Open the app and drop the `.3mf` on it.
3. Pick the object, then set up your zones: Z start/end, colours A and B, algorithm, curve.
4. Check the 3D preview and the filament change count.
5. Click **Download modified .3mf**, open it in your slicer and slice. With a single extruder and manual swaps, set the filament change to M600 in your slicer's printer settings.

> Tip: tick **"Don't write ranges for the base extruder"** to match what Bambu Studio itself writes (only the ranges that differ from the object's extruder). Leave it unticked to write explicit ranges for the whole height.

## Running it

The easiest way is the live app: **https://3mfge.santo.fr**. To run it yourself:

The app is plain HTML + ES modules with no build step. Because it uses ES modules, serve it over HTTP: opening `index.html` as a `file://` URL won't work.

```bash
git clone https://github.com/N0NameN0/3MF_Gradient_Editor.git
cd 3MF_Gradient_Editor
python3 -m http.server 8000
```

Then open http://localhost:8000. Any static host (GitHub Pages, Apache, nginx…) works as well.

Everything, including three.js, is bundled in the repository (`vendor/`), so the app works fully offline.

## How it works

Bambu Studio stores per-height overrides of each object in `Metadata/layer_config_ranges.xml`:

```xml
<?xml version="1.0" encoding="utf-8"?>
<objects>
 <object id="1">
  <range min_z="0" max_z="2.2">
   <option opt_key="extruder">2</option>
   <option opt_key="layer_height">0.2</option>
  </range>
  ...
 </object>
</objects>
```

`object id` is the 1-based index of the object in the project, not the resource id of `3dmodel.model`.

The editor works in these steps:

1. It builds the layer stack from the first-layer and layer heights.
2. It assigns each layer to a zone and computes the target density of colour B for that layer (curve + start/end density).
3. It runs the chosen 1D pattern to decide A or B for every cell.
4. It merges consecutive layers of the same extruder into ranges aligned on layer boundaries.
5. It writes them back into the 3MF (ZIP) archive.

## Project layout

| File | Role |
|---|---|
| `index.html` / `style.css` | User interface |
| `app.js` | UI logic, 2D previews, stats, export |
| `gradient.js` | Layer stack, density curves, dithering algorithms, XML read/write, 3MF mesh parsing |
| `viewer3d.js` | three.js preview (per-layer colouring via a 1D texture in a shader) |
| `zip.js` | Dependency-free ZIP reader/writer (unchanged entries are copied raw) |
| `i18n.js` | English / French strings; add a language by adding a block to `DICT` and an entry to `LANGS` |
| `vendor/three/` | [three.js](https://threejs.org) r170 (`three.module.js` + `OrbitControls`), MIT licence |

## Limitations

- The 3MF project format is the one from Bambu Studio (tested with 2.x). Other slicers that read `layer_config_ranges.xml` (e.g. OrcaSlicer) may work but haven't been tested. The target printer doesn't matter: AMS, multi-head, tool changer or M600 manual swaps.
- Gradients are along Z only (horizontal layers).
- Patterns with many alternations (Bresenham, Bayer) produce many filament changes, which means a lot of purge waste and print time on single-nozzle printers, and a lot of manual swaps with M600. Increase **Cell** or use PWM / Frequency to reduce them.

## Credits

Vibe coded by **Antoine Santo** aka **NoNameNo**. Version 1.0.

3D preview powered by [three.js](https://threejs.org) (MIT, © three.js authors, see `vendor/three/LICENSE`).

The model in the screenshot and photo is the *Infinity Cube Fidget (Print-in-place)* by Nshark3d.

## License

[MIT](LICENSE) © 2026 Antoine Santo (NoNameNo)
