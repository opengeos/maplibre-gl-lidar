# maplibre-gl-lidar

A MapLibre GL JS plugin for visualizing LiDAR point clouds using deck.gl.

[![npm version](https://img.shields.io/npm/v/maplibre-gl-lidar.svg)](https://www.npmjs.com/package/maplibre-gl-lidar)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Open in CodeSandbox](https://img.shields.io/badge/Open%20in-CodeSandbox-blue?logo=codesandbox)](https://codesandbox.io/p/github/opengeos/maplibre-gl-lidar)
[![Open in StackBlitz](https://img.shields.io/badge/Open%20in-StackBlitz-blue?logo=stackblitz)](https://stackblitz.com/github/opengeos/maplibre-gl-lidar)

## Features

- Load and visualize LAS/LAZ/COPC point cloud files (LAS 1.0 - 1.4)
- **Dynamic COPC streaming** - viewport-based loading for large cloud-optimized point clouds
- **EPT (Entwine Point Tile) support** - stream large point cloud datasets from EPT servers
- Multiple color schemes: elevation, intensity, classification, RGB
- **Classification legend with toggle** - interactive legend to show/hide individual classification types
- **Percentile-based coloring** - use 2-98% percentile range for better color distribution (clips outliers)
- Interactive GUI control panel with scrollable content
- **Point picking** - hover over points to see all available attributes (coordinates, elevation, intensity, classification, RGB, GPS time, return number, etc.)
- **Z offset adjustment** - shift point clouds vertically for alignment
- **Elevation filtering** - filter points by elevation range
- **Class, return, overlap and noise filtering** - show or hide classes and single, first, intermediate and last returns, exclude overlap and noise points, and hide isolated points
- Automatic coordinate transformation (projected CRS to WGS84)
- Programmatic API for loading and styling
- React integration with hooks
- Vue integration with [@geoql/v-maplibre](https://github.com/geoql/v-maplibre)
- deck.gl PointCloudLayer with optimized chunking for large datasets
- TypeScript support

## Demo

Try the [live demo](https://opengeos.org/maplibre-gl-lidar).

![](https://github.com/user-attachments/assets/db03b60d-918d-438d-9f3f-1f922b1a0a2b)

## Online Viewer

Use the [Online Viewer](https://opengeos.org/maplibre-gl-lidar/viewer/) to load and visualize any COPC point cloud by entering a URL. You can also use URL parameters for direct linking:

```
https://opengeos.org/maplibre-gl-lidar/viewer/?url=https://s3.amazonaws.com/hobu-lidar/autzen-classified.copc.laz
```

This allows you to share links that automatically load specific point clouds.

## Installation

```bash
npm install maplibre-gl-lidar
```

## Quick Start

### Basic Usage (Vanilla JS/TypeScript)

```typescript
import maplibregl from "maplibre-gl";
import { LidarControl } from "maplibre-gl-lidar";
import "maplibre-gl-lidar/style.css";
import "maplibre-gl/dist/maplibre-gl.css";

const map = new maplibregl.Map({
  container: "map",
  style: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
  center: [-122.4, 37.8],
  zoom: 12,
  pitch: 60,
  maxPitch: 85, // Allow higher pitch for better 3D viewing
});

map.on("load", () => {
  // Add the LiDAR control
  const lidarControl = new LidarControl({
    title: "LiDAR Viewer",
    collapsed: true,
    pointSize: 2,
    colorScheme: "elevation",
    pickable: true, // Enable point picking for hover tooltips
  });

  map.addControl(lidarControl, "top-right");

  // Listen for events
  lidarControl.on("load", (event) => {
    console.log("Point cloud loaded:", event.pointCloud);
    lidarControl.flyToPointCloud();
  });

  // Load a point cloud programmatically
  lidarControl.loadPointCloud(
    "https://s3.amazonaws.com/hobu-lidar/autzen-classified.copc.laz"
  );
});
```

### React Usage

```tsx
import { useEffect, useRef, useState } from "react";
import maplibregl, { Map } from "maplibre-gl";
import { LidarControlReact, useLidarState } from "maplibre-gl-lidar/react";
import "maplibre-gl-lidar/style.css";
import "maplibre-gl/dist/maplibre-gl.css";

function App() {
  const mapContainer = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<Map | null>(null);
  const { state, setColorScheme, setPointSize } = useLidarState();

  useEffect(() => {
    if (!mapContainer.current) return;

    const mapInstance = new maplibregl.Map({
      container: mapContainer.current,
      style: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
      center: [-122.4, 37.8],
      zoom: 12,
      pitch: 60,
      maxPitch: 85, // Allow higher pitch for better 3D viewing
    });

    mapInstance.on("load", () => setMap(mapInstance));

    return () => mapInstance.remove();
  }, []);

  return (
    <div style={{ width: "100%", height: "100vh" }}>
      <div ref={mapContainer} style={{ width: "100%", height: "100%" }} />
      {map && (
        <LidarControlReact
          map={map}
          title="LiDAR Viewer"
          pointSize={state.pointSize}
          colorScheme={state.colorScheme}
          onLoad={(pc) => console.log("Loaded:", pc)}
          defaultUrl="https://s3.amazonaws.com/hobu-lidar/autzen-classified.copc.laz"
        />
      )}
    </div>
  );
}
```

### Vue Usage

The [`@geoql/v-maplibre`](https://github.com/geoql/v-maplibre) package provides a `VControlLidar` component that wraps maplibre-gl-lidar for Vue/Nuxt applications.

```bash
npm install @geoql/v-maplibre maplibre-gl-lidar
```

```vue
<script setup lang="ts">
import { VMap, VControlLidar } from "@geoql/v-maplibre";
import "maplibre-gl-lidar/style.css";
import "maplibre-gl/dist/maplibre-gl.css";

const mapOptions = {
  style: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
  center: [-123.075, 44.05],
  zoom: 14,
  pitch: 60,
  maxPitch: 85,
};

const lidarOptions = {
  collapsed: false,
  pointSize: 2,
  colorScheme: "elevation",
  pickable: true,
  autoZoom: true,
};

const copcUrl =
  "https://s3.amazonaws.com/hobu-lidar/autzen-classified.copc.laz";
</script>

<template>
  <VMap :options="mapOptions" style="width: 100%; height: 100vh">
    <VControlLidar
      position="top-right"
      :options="lidarOptions"
      :default-url="copcUrl"
      @load="(info) => console.log('Loaded:', info)"
    />
  </VMap>
</template>
```

#### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `options` | `LidarControlOptions` | See defaults | Configuration options for the LiDAR control |
| `position` | `'top-left' \| 'top-right' \| 'bottom-left' \| 'bottom-right'` | `'top-right'` | Position of the control on the map |
| `defaultUrl` | `string` | — | URL of a point cloud file to auto-load on mount |

#### Events

All [LidarControl events](#events) are available as Vue events: `@load`, `@loadstart`, `@loaderror`, `@unload`, `@statechange`, `@stylechange`, `@collapse`, `@expand`, `@streamingstart`, `@streamingstop`, `@streamingprogress`, `@budgetreached`.

#### Exposed Methods

Access methods via template ref:

```vue
<script setup lang="ts">
import { ref } from "vue";
import { VControlLidar } from "@geoql/v-maplibre";

const lidarRef = ref<InstanceType<typeof VControlLidar> | null>(null);

// Load a point cloud programmatically
const loadFile = async (url: string) => {
  await lidarRef.value?.loadPointCloud(url);
};

// Classification control
const showOnlyBuildings = () => {
  lidarRef.value?.hideAllClassifications();
  lidarRef.value?.setClassificationVisibility(6, true);
};
</script>

<template>
  <VControlLidar ref="lidarRef" :options="{ colorScheme: 'classification' }" />
</template>
```

Available methods: `loadPointCloud`, `unloadPointCloud`, `flyToPointCloud`, `setPointSize`, `setColorScheme`, `setOpacity`, `setPickable`, `setUsePercentile`, `setElevationRange`, `clearElevationRange`, `setZOffset`, `setZOffsetEnabled`, `getShareUrl`, `restoreFromUrl`, `toggle`, `expand`, `collapse`, `getState`, `getPointClouds`, `stopStreaming`, `isStreaming`.

**Vue examples:** [EPT Streaming](https://mapcn-vue.geoql.in/examples/lidar-ept) · [Classification Filter](https://mapcn-vue.geoql.in/examples/lidar-classification)
**Full docs:** [@geoql/v-maplibre LidarControl](https://v-maplibre.geoql.in/controls/lidar)

## API Reference

### LidarControl

The main control class implementing MapLibre's `IControl` interface.

#### Constructor Options

```typescript
interface LidarControlOptions {
  // Panel settings
  collapsed?: boolean; // Start collapsed (default: true)
  position?: string; // 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
  title?: string; // Panel title (default: 'LiDAR Viewer')
  panelWidth?: number; // Initial panel width in pixels (default: 365)
  panelMaxHeight?: number; // Panel max height with scrollbar (default: 500)
  theme?: 'auto' | 'light' | 'dark'; // Color theme (default: 'auto', follows OS)
  className?: string; // Custom CSS class
  sampleData?: LidarSampleDataset[]; // Sample point clouds shown as a "Load sample data" dropdown above the URL input (hidden when empty)
  sampleDataLabel?: string; // Dropdown placeholder (default: 'Load sample data...')
  closeOnOutsideClick?: boolean; // Collapse on outside click; false keeps the panel open until the close button (default: true)

  // Point cloud styling
  pointSize?: number; // Point size in pixels (default: 2)
  pointSizeReferenceZoom?: number; // Scale point size with zoom; pointSize is the pixel size at this zoom (default: undefined, constant pixel size)
  minPointSizeMeters?: number; // Minimum point size in meters when pointSizeReferenceZoom is set (default: 0)
  opacity?: number; // Opacity 0-1 (default: 1.0)
  colorScheme?: ColorScheme; // Color scheme (default: 'elevation')
  colorAttributes?: string[]; // Extra point attributes offered in "Color By", as named in the file (default: [])
  usePercentile?: boolean; // Use 2-98% percentile for coloring (default: true)
  pointBudget?: number; // Max points to display (default: 1000000)

  // Filters and adjustments
  elevationRange?: [number, number] | null; // Elevation filter
  filterRange?: [number, number] | null; // Filter by the color scheme's value, for intensity and extra attributes only (default: null)
  hiddenReturns?: ('single' | 'first' | 'intermediate' | 'last')[]; // Return groups to leave out (default: [])
  excludeOverlap?: boolean; // Leave out points with the overlap flag or in class 12 (default: false)
  excludeNoise?: boolean; // Leave out noise points, classes 7 and 18 (default: false)
  isolationDistance?: number | null; // Leave out stray points with next to nothing within this many meters (default: null, off)
  zOffsetEnabled?: boolean; // Enable Z offset adjustment (default: false)
  zOffset?: number; // Z offset in meters (default: 0)
  autoZOffset?: boolean; // Shift clouds down to elevation 0; set false when using interleaved with 3D terrain (default: true)

  // Interaction
  pickable?: boolean; // Enable point picking/hover tooltips (default: false)
  pickInfoFields?: string[]; // Fields to show in tooltip (default: all)

  // Behavior
  autoZoom?: boolean; // Auto zoom to data after loading (default: true)
  shareUrl?: boolean; // Show Share URL button in the panel (default: true)
  restoreFromUrl?: boolean; // Restore from Share URL query params on add (default: true)

  // COPC Streaming (dynamic loading)
  copcLoadingMode?: "full" | "dynamic"; // Loading mode for COPC files (default: 'dynamic')
  streamingPointBudget?: number; // Max points for streaming (default: 5000000)
  streamingMaxConcurrentRequests?: number; // Concurrent node requests (default: 4)
  streamingViewportDebounceMs?: number; // Viewport change debounce (default: 150)

  // Rendering
  terrainSourceId?: string; // Existing raster-dem source to use for terrain (default: adds AWS Terrain Tiles)
  interleaved?: boolean; // Draw into MapLibre's WebGL context instead of a separate canvas (default: false)
}
```

#### Methods

```typescript
// Loading
loadPointCloud(source: string | File | ArrayBuffer, options?: { loadingMode?: 'full' | 'dynamic' }): Promise<PointCloudInfo>
loadPointCloudStreaming(source: string | File | ArrayBuffer, options?: StreamingLoaderOptions): Promise<PointCloudInfo>
loadPointCloudTileSet(source: string | File | { href: string; bbox: number[] }[], options?: TileSetLoadOptions): Promise<PointCloudInfo>
stopStreaming(): void  // Stop dynamic loading and clean up
unloadPointCloud(id?: string): void
getPointClouds(): PointCloudInfo[]
flyToPointCloud(id?: string): void
getShareUrl(): string
restoreFromUrl(url?: string): Promise<PointCloudInfo[]>

// Styling
setPointSize(size: number): void
setOpacity(opacity: number): void
setColorScheme(scheme: ColorScheme): void
setUsePercentile(usePercentile: boolean): void
getUsePercentile(): boolean
setElevationRange(min: number, max: number): void
clearElevationRange(): void
setFilterRange(min: number, max: number): void // For intensity and extra attributes; no effect on classification or RGB
clearFilterRange(): void
setHiddenReturns(groups: Iterable<ReturnGroup>): void // 'single' | 'first' | 'intermediate' | 'last'; [] shows every point
getHiddenReturns(): ReturnGroup[]
setExcludeOverlap(exclude: boolean): void
getExcludeOverlap(): boolean
setExcludeNoise(exclude: boolean): void // Classes 7 (low) and 18 (high)
getExcludeNoise(): boolean
setIsolationDistance(distance: number | null): void // Meters; null shows isolated points
getIsolationDistance(): number | null
setPickable(pickable: boolean): void

// Z Offset
setZOffsetEnabled(enabled: boolean): void
setZOffset(offset: number): void
getZOffset(): number

// Pick info customization
setPickInfoFields(fields?: string[]): void
getPickInfoFields(): string[] | undefined

// Classification visibility (in every color scheme)
setClassificationVisibility(code: number, visible: boolean): void
showAllClassifications(): void
hideAllClassifications(): void
getHiddenClassifications(): number[]
getAvailableClassifications(): number[]

// Theme
setTheme(theme: 'auto' | 'light' | 'dark'): void
getTheme(): 'auto' | 'light' | 'dark'

// Panel control
toggle(): void
expand(): void
collapse(): void

// Events
on(event: LidarControlEvent, handler: LidarControlEventHandler): void
off(event: LidarControlEvent, handler: LidarControlEventHandler): void

// State
getState(): LidarState
getMap(): MapLibreMap | undefined
```

`first`, `intermediate` and `last` cover pulses with several returns, and `single` those with one, so `setHiddenReturns(['first', 'intermediate'])` keeps the last return of every pulse. While any group is hidden, points without a valid return number are hidden too. The filter needs the `ReturnNumber` and `NumberOfReturns` attributes, which EPT datasets with LAZ tiles do not currently provide; point clouds without them are not filtered by return.

Share URLs use readable query parameters such as `url`, `lon`, `lat`, `zoom`, `pitch`, `bearing`, `color`, `cmap`, `size`, `opacity`, and `zoff`.

#### Theming

The control adapts to light and dark themes. By default (`theme: 'auto'`) it follows the operating system / browser `prefers-color-scheme` setting. Set `theme: 'dark'` or `theme: 'light'` to force a theme, which is handy when pairing the control with a dark basemap, and call `setTheme(...)` to switch at runtime:

```typescript
const control = new LidarControl({ theme: 'dark' });
// later
control.setTheme('auto');
```

All colors are driven by `--lidar-*` CSS custom properties, so you can override individual tokens (or the whole palette) in your own stylesheet. Forced themes add a `lidar-theme-dark` / `lidar-theme-light` class to the `<html>` element so panels and modals rendered at the document root inherit the theme too.

#### Resizable panel

The panel can be resized by dragging the grip in its free bottom corner (bottom-left for right-anchored positions, bottom-right for left-anchored positions). It expands to use the available vertical space and shows a vertical scrollbar only when the content overflows.

#### Events

- `load` - Point cloud loaded successfully
- `loadstart` - Loading started
- `loaderror` - Loading failed
- `unload` - Point cloud unloaded
- `statechange` - Control state changed
- `stylechange` - Styling changed
- `collapse` - Panel collapsed
- `expand` - Panel expanded
- `streamingstart` - Dynamic streaming started
- `streamingstop` - Dynamic streaming stopped
- `streamingprogress` - Streaming progress update
- `budgetreached` - Point budget limit reached

### Color Schemes

- `'elevation'` - Viridis-like color ramp based on Z values
- `'intensity'` - Grayscale based on intensity attribute
- `'classification'` - ASPRS standard classification colors
- `'rgb'` - Use embedded RGB colors (if available)

### Percentile-Based Coloring

By default, elevation and intensity coloring uses the 2nd-98th percentile range instead of the full min-max range. This clips outliers and provides better color distribution across the point cloud.

```typescript
// Percentile coloring is enabled by default
const control = new LidarControl({
  colorScheme: "elevation",
  usePercentile: true, // default
});

// Disable to use full value range (min-max)
control.setUsePercentile(false);

// Check current setting
console.log(control.getUsePercentile()); // true or false
```

The percentile toggle is also available in the GUI panel when using "Elevation" or "Intensity" color schemes. Uncheck "Use percentile range (2-98%)" to use the full value range.

### Point Picking

When `pickable` is enabled, hovering over points displays a tooltip with all available attributes:

- **X, Y, Z** - Coordinates and elevation
- **Intensity** - Reflectance value
- **Classification** - ASPRS class name (Ground, Building, Vegetation, etc.)
- **Red, Green, Blue** - RGB color values (if available)
- **GpsTime** - GPS timestamp
- **ReturnNumber / NumberOfReturns** - Return information
- **PointSourceId** - Scanner source ID
- **ScanAngle** - Scan angle
- And more (EdgeOfFlightLine, ScanDirectionFlag, UserData, etc.)

Enable via constructor option or toggle in the GUI panel:

```typescript
// Via constructor
const control = new LidarControl({ pickable: true });

// Or programmatically
control.setPickable(true);

// Optionally filter which fields to display
control.setPickInfoFields([
  "Classification",
  "Intensity",
  "GpsTime",
  "ReturnNumber",
]);
```

With `pickable` on, a click on a point emits `pointclick` with the point (its cloud id, index, coordinates and attributes):

```typescript
control.on("pointclick", (event) => {
  const point = event.point!;
  console.log(point.pointCloudId, point.index, point.classification);
});
```

### Drawing above the point cloud

`getDeckOverlay().addLayer(id, layer, { overlay: true })` adds a deck.gl layer that is always drawn after the point cloud, even after chunks that stream in later, so selections, measurements or annotation geometry stay on top. Add `parameters: { depthCompare: 'always' }` (deck.gl v9) to keep it visible through the points.

### Z Offset

Shift point clouds vertically for alignment with terrain or other data:

```typescript
// Via constructor
const control = new LidarControl({
  zOffsetEnabled: true,
  zOffset: 50, // Shift up 50 meters
});

// Or programmatically
control.setZOffsetEnabled(true);
control.setZOffset(50);

// Get current offset
console.log(control.getZOffset()); // 50
```

The Z offset can also be adjusted interactively via the "Z Offset" checkbox and slider in the GUI panel.

### Per-cloud styles

`PointCloudManager` styles every cloud it holds with one set of options. A
single cloud can override its color scheme, colormap, color range, point size
and Z offset; fields it leaves unset follow the manager-wide options, and the
overrides survive streamed updates and manager-wide style changes.

```typescript
import { DeckOverlay, PointCloudManager } from "maplibre-gl-lidar";

const manager = new PointCloudManager(new DeckOverlay(map), { colorScheme: "elevation" });
manager.addPointCloud("context", contextData); // follows the manager-wide style
manager.addPointCloud("highlight", highlightData, { colorScheme: "intensity", pointSize: 4 });

manager.setPointCloudStyle("highlight", { zOffset: 0.5 }); // replaces the overrides
manager.setPointCloudStyle("highlight", null); // back to the manager-wide style
manager.getPointCloudStyle("highlight"); // => {}
```

The colorbar bounds (`getLastComputedBounds()`) only come from clouds that use
the manager-wide color settings.

### Classification Legend

When using the "Classification" color scheme, an interactive legend appears showing all classification types found in the point cloud data. Each classification displays:

- A color swatch matching the ASPRS standard colors
- The classification name (Ground, Building, Vegetation, etc.)
- A checkbox to toggle visibility

**Features:**

- **Show All / Hide All buttons** - Quickly toggle all classifications at once
- **Individual toggles** - Show or hide specific classification types
- **Auto-detection** - Classifications are automatically detected from loaded data
- **Streaming support** - Classifications update as data streams in for COPC files

```typescript
// Via GUI: Select "Classification" from the Color By dropdown
// The legend automatically appears with checkboxes for each class

// Programmatically control visibility
control.setColorScheme("classification");

// Hide specific classifications (e.g., hide noise points)
control.setClassificationVisibility(7, false); // Hide "Low Point (Noise)"
control.setClassificationVisibility(18, false); // Hide "High Noise"

// Show only ground and buildings
control.hideAllClassifications();
control.setClassificationVisibility(2, true); // Ground
control.setClassificationVisibility(6, true); // Building

// Get available classifications in the data
const available = control.getAvailableClassifications();
console.log("Classifications:", available); // [2, 3, 4, 5, 6, ...]

// Get currently hidden classifications
const hidden = control.getHiddenClassifications();
console.log("Hidden:", hidden); // [7, 18]
```

**ASPRS Classification Codes:**
| Code | Name |
|------|------|
| 2 | Ground |
| 3 | Low Vegetation |
| 4 | Medium Vegetation |
| 5 | High Vegetation |
| 6 | Building |
| 7 | Low Point (Noise) |
| 9 | Water |
| 17 | Bridge Deck |

The default colour for every code is exported as `CLASSIFICATION_COLORS` (a `Record<number, [r, g, b]>`, from a module with no dependencies), so a host can draw a matching legend or class picker without copying the table:

```typescript
import { CLASSIFICATION_COLORS, getClassificationName } from "maplibre-gl-lidar";

const ground = CLASSIFICATION_COLORS[2]; // [165, 113, 78]
const label = getClassificationName(2); // "Ground"
```

### Dynamic COPC Streaming

For large COPC (Cloud Optimized Point Cloud) files, dynamic streaming loads only the points visible in the current viewport, dramatically reducing initial load time and memory usage.

**Key features:**

- **Viewport-based loading** - Only loads octree nodes visible in the current map view
- **Level-of-detail (LOD)** - Automatically selects appropriate detail level based on zoom
- **Center-first priority** - Points near the viewport center load first
- **Point budget** - Limits total points in memory (default: 5 million)

**How it works:**

1. When loading a COPC file (from URL or local file), dynamic mode is used by default
2. As you pan/zoom the map, new nodes are streamed based on viewport
3. Deeper octree levels (more detail) load as you zoom in
4. Parent nodes provide coverage where child nodes don't exist

```typescript
// Dynamic loading is the default for COPC files
const control = new LidarControl();
control.loadPointCloud("https://example.com/large-pointcloud.copc.laz");

// Explicitly set loading mode
const control = new LidarControl({
  copcLoadingMode: "dynamic", // or 'full' for complete load
  streamingPointBudget: 10_000_000, // 10 million points max
});

// Override per-load
control.loadPointCloud(file, { loadingMode: "full" }); // Force full load
control.loadPointCloud(url, { loadingMode: "dynamic" }); // Force streaming
```

**Loading modes:**

- `'dynamic'` (default for COPC) - Stream nodes based on viewport, ideal for large files
- `'full'` - Load entire point cloud upfront, better for small files

**Note:** Non-COPC files (regular LAS/LAZ) always use full loading mode since they don't have the octree structure required for streaming.

**Full detail for an area:** `loadRegion` loads every octree node intersecting a bounding box, at every depth, and pins it so viewport streaming never evicts it. The area is then held at the data's full density whatever the zoom, which suits annotation or measurement. It also works while streaming is paused (see `pauseStreaming`), since it only appends points; when streaming is running and the area does not fit in the point budget, nodes outside it are evicted first.

```typescript
// [west, south, east, north] in WGS84; refuses areas larger than maxPoints.
const { nodes, points } = await control.loadRegion(cloudId, [-123.074, 44.054, -123.065, 44.059], {
  maxPoints: 4_000_000,
});
control.clearPinnedRegion(cloudId); // let the area stream normally again
```

### Which URLs stream

`loadPointCloud(url)` streams VPCs (URLs ending in `.vpc`), EPT datasets (URLs ending in `/ept.json`) and remote COPC files (`http(s)` URLs containing `.copc.`, unless the loading mode is `'full'`), and downloads anything else whole. If starting a COPC stream fails with a network or CORS error, it falls back to downloading the whole file, with no size limit.

The same rules (the initial routing) are exported so a host can treat a URL the way the control will. Pass the effective loading mode: the `loadingMode` option given to `loadPointCloud`, else the control's `copcLoadingMode` (default `'dynamic'`). Because of the fallback, a host that caps download size should check streamed COPC URLs too; only EPT datasets never download whole.

```typescript
import { LidarControl, isStreamedPointCloudUrl } from "maplibre-gl-lidar";

const copcLoadingMode = "full";
const control = new LidarControl({ copcLoadingMode });
// Pass the same mode the control loads with:
isStreamedPointCloudUrl("https://example.com/a.copc.laz", copcLoadingMode); // false: downloaded whole
isStreamedPointCloudUrl("https://example.com/a.copc.laz", "dynamic"); // true (may still fall back)
isStreamedPointCloudUrl("https://example.com/data/ept.json"); // true
```

### Virtual Point Clouds (VPC)

A virtual point cloud lists the tiles of a dataset, and loads as one layer. The file is [PDAL's VPC](https://github.com/PDAL/wrench/blob/main/vpc-spec.md): a FeatureCollection with a WGS84 `bbox` and an `assets.data.href` per tile. Tiles must be COPC or EPT at `http(s)` URLs; plain LAS and LAZ tiles are skipped.

```typescript
// A URL or a local .vpc File
control.loadPointCloud("https://example.com/tiles.vpc");

// Or a list of tiles, without a file
control.loadPointCloudTileSet(
  [{ href: "https://example.com/a.copc.laz", bbox: [-84.54, 38.06, -84.53, 38.07] }],
  { name: "My tiles", minDetailZoom: 12, maxOpenTiles: 8, pointBudget: 5_000_000 }
);
```

- A tile is opened when it is in view and the zoom is at least `minDetailZoom`, nearest first, up to `maxOpenTiles`. Footprints are drawn for the others.
- The open tiles share the point budget, one Z offset (from the first tiles shown) and one elevation or intensity color range.
- A local `.vpc` file or a tile list needs absolute hrefs. Relative ones resolve only against a VPC URL.
- A tile that cannot be opened is skipped and reported through the `loaderror` event.
- Metadata, `loadRegion` and point editing are not available for a tile set.

### EPT (Entwine Point Tile) Support

maplibre-gl-lidar supports [Entwine Point Tile (EPT)](https://entwine.io/en/latest/entwine-point-tile.html) datasets, a widely-used format for serving large point clouds over HTTP with viewport-based streaming.

**Key features:**

- **Directory-based format** - Metadata in ept.json, hierarchy in ept-hierarchy/, data in ept-data/
- **Viewport-based streaming** - Points load dynamically based on current map view
- **LAZ compression** - Efficient data transfer using LAZ compression
- **Automatic CRS transformation** - Coordinates transformed from source CRS to WGS84

**Loading EPT data:**

```typescript
// Load EPT dataset by URL (automatically detected via ept.json)
lidarControl.loadPointCloud("https://na-c.entwine.io/dublin/ept.json");

// Or load programmatically
lidarControl.loadPointCloudEptStreaming(
  "https://na-c.entwine.io/dublin/ept.json",
  {
    pointBudget: 5_000_000, // Max points in memory
  }
);
```

**Sample EPT datasets:**

- Dublin, Ireland: `https://na-c.entwine.io/dublin/ept.json`
- New York City (4.7B points): `https://na-c.entwine.io/nyc/ept.json`
- Red Rocks: `https://na-c.entwine.io/red-rocks/ept.json`

**Note:** EPT datasets require CORS support from the server. The sample datasets from entwine.io are CORS-enabled.

### React Hooks

#### useLidarState

```typescript
const {
  state,
  setState,
  setPointSize,
  setOpacity,
  setColorScheme,
  setUsePercentile,
  setElevationRange,
  setZOffsetEnabled,
  setZOffset,
  toggle,
  reset,
} = useLidarState(initialState?);
```

#### usePointCloud

```typescript
const { data, loading, error, progress, load, reset } = usePointCloud();

// Load a file
await load(file);
console.log(`Loaded ${data.pointCount} points`);
```

## Supported Formats

- LAS 1.0 - 1.4 (all versions supported via copc.js + loaders.gl fallback)
- LAZ (compressed LAS)
- COPC (Cloud Optimized Point Cloud) - with dynamic streaming support
- EPT (Entwine Point Tile) - viewport-based streaming from HTTP servers

**Note:** All LAS versions are loaded using copc.js. Files it cannot read, such as LAZ files with waveform point formats, automatically fall back to @loaders.gl/las, which does not provide extra attributes.

## Framework Integration

### Nuxt

maplibre-gl-lidar works with Nuxt via [`@geoql/v-maplibre`](https://github.com/geoql/v-maplibre). The `VControlLidar` component handles dynamic imports internally, so no additional bundler configuration is needed. Wrap the map in `<ClientOnly>` for SSR compatibility:

```vue
<template>
  <ClientOnly>
    <VMap :options="mapOptions" style="height: 500px">
      <VControlLidar
        position="top-right"
        :options="{ colorScheme: 'elevation', pickable: true }"
        :default-url="copcUrl"
      />
    </VMap>
  </ClientOnly>
</template>
```

### Next.js

maplibre-gl-lidar works with Next.js out of the box, including Turbopack (the default bundler in Next.js 15+). The library bundles browser-safe shims for Node.js modules that are statically referenced but never executed in browsers.

**Note for older Next.js versions or custom webpack configs:** If you encounter "Can't resolve 'fs'" errors, add this to your `next.config.js`:

```javascript
/** @type {import('next').NextConfig} */
const nextConfig = {
  webpack: (config, { isServer }) => {
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        path: false,
      };
    }
    return config;
  },
};

module.exports = nextConfig;
```

## Coordinate Systems

Point clouds are automatically transformed to WGS84 (EPSG:4326) for display on the map. The loader reads the WKT coordinate reference system from the file and uses proj4 to transform coordinates. Supported features:

- Projected coordinate systems (State Plane, UTM, etc.)
- Compound coordinate systems (horizontal + vertical)
- Automatic unit conversion (feet to meters for elevation)

## Docker

The examples can be run using Docker. The image is automatically built and published to GitHub Container Registry.

### Pull and Run

```bash
# Pull the latest image
docker pull ghcr.io/opengeos/maplibre-gl-lidar:latest

# Run the container
docker run -p 8080:80 ghcr.io/opengeos/maplibre-gl-lidar:latest
```

Then open http://localhost:8080/maplibre-gl-lidar/ in your browser to view the examples.

### Build Locally

```bash
# Build the image
docker build -t maplibre-gl-lidar .

# Run the container
docker run -p 8080:80 maplibre-gl-lidar
```

### Available Tags

| Tag      | Description                      |
| -------- | -------------------------------- |
| `latest` | Latest release                   |
| `x.y.z`  | Specific version (e.g., `1.0.0`) |
| `x.y`    | Minor version (e.g., `1.0`)      |

## Dependencies

- [deck.gl](https://deck.gl/) - WebGL visualization layers
- [copc.js](https://github.com/connormanning/copc.js) - COPC/LAS/LAZ parsing
- [@loaders.gl/las](https://loaders.gl/modules/las/docs) - EPT LAZ parsing and LAS/LAZ fallback
- [laz-perf](https://github.com/hobu/laz-perf) - LAZ decompression
- [proj4](http://proj4js.org/) - Coordinate transformation
- [maplibre-gl](https://maplibre.org/) - Map rendering

## License

MIT

## Credits

- Microsoft Planetary Computer: [USGS 3DEP Lidar Point Cloud Dataset](https://planetarycomputer.microsoft.com/dataset/usgs-3dep-lidar)
- AWS Open Data: [USGS 3DEP LiDAR Point Clouds](https://registry.opendata.aws/usgs-lidar)
- [Hobu, Inc.](https://hobu.co)
- [COPC.io](https://copc.io)
- [Entwine](https://entwine.io)
