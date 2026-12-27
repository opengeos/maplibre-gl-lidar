import { useEffect, useRef } from 'react';
import { LidarControl } from './LidarControl';
import type { LidarControlReactProps } from './types';
import { hasLidarShareParams } from '../utils/share-url';

/**
 * React wrapper component for LidarControl.
 *
 * This component manages the lifecycle of a LidarControl instance,
 * adding it to the map on mount and removing it on unmount.
 *
 * @example
 * ```tsx
 * import { LidarControlReact } from 'maplibre-gl-lidar/react';
 *
 * function MyMap() {
 *   const [map, setMap] = useState<Map | null>(null);
 *
 *   return (
 *     <>
 *       <div ref={mapContainer} />
 *       {map && (
 *         <LidarControlReact
 *           map={map}
 *           title="LiDAR Viewer"
 *           collapsed={false}
 *           onLoad={(pc) => console.log('Loaded:', pc)}
 *         />
 *       )}
 *     </>
 *   );
 * }
 * ```
 *
 * @param props - Component props including map instance and control options
 * @returns null - This component renders nothing directly
 */
export function LidarControlReact({
  map,
  defaultUrl,
  onStateChange,
  onLoad,
  onError,
  onControlReady,
  ...options
}: LidarControlReactProps): null {
  const controlRef = useRef<LidarControl | null>(null);

  useEffect(() => {
    if (!map) return;

    // Create the control instance
    const control = new LidarControl(options);
    controlRef.current = control;

    // Register event handlers
    if (onStateChange) {
      control.on('statechange', (event) => {
        onStateChange(event.state);
      });
    }

    if (onLoad) {
      control.on('load', (event) => {
        // Load events always provide full PointCloudInfo (with 'name' field)
        if (event.pointCloud && 'name' in event.pointCloud) {
          onLoad(event.pointCloud);
        }
      });
    }

    if (onError) {
      control.on('loaderror', (event) => {
        if (event.error) {
          onError(event.error);
        }
      });
    }

    // Add control to map
    map.addControl(control, options.position || 'top-right');

    // Notify that control is ready
    if (onControlReady) {
      onControlReady(control);
    }

    // Load default URL if provided
    const hasShareUrl =
      typeof window !== 'undefined' &&
      options.restoreFromUrl !== false &&
      hasLidarShareParams(window.location.href);

    if (defaultUrl && !hasShareUrl) {
      control.loadPointCloud(defaultUrl).catch((err) => {
        console.error('Failed to load default URL:', err);
      });
    }

    // Cleanup on unmount
    return () => {
      if (map.hasControl(control)) {
        map.removeControl(control);
      }
      controlRef.current = null;
    };
  }, [map]);

  // Update options when they change
  useEffect(() => {
    if (controlRef.current) {
      // Handle collapsed state changes
      const currentState = controlRef.current.getState();
      if (options.collapsed !== undefined && options.collapsed !== currentState.collapsed) {
        if (options.collapsed) {
          controlRef.current.collapse();
        } else {
          controlRef.current.expand();
        }
      }

      // Handle style changes
      if (options.pointSize !== undefined && options.pointSize !== currentState.pointSize) {
        controlRef.current.setPointSize(options.pointSize);
      }

      if (options.opacity !== undefined && options.opacity !== currentState.opacity) {
        controlRef.current.setOpacity(options.opacity);
      }

      // Compared by value, since a custom scheme may be a new object on every render
      if (
        options.colorScheme !== undefined &&
        JSON.stringify(options.colorScheme) !== JSON.stringify(currentState.colorScheme)
      ) {
        controlRef.current.setColorScheme(options.colorScheme);
      }
    }
  }, [options.collapsed, options.pointSize, options.opacity, options.colorScheme]);

  // Apply filterRange when the prop itself changes, after any color scheme change,
  // which resets the filter. The constructor applies the initial value.
  const filterRangeKey = JSON.stringify(options.filterRange);
  const appliedFilterRangeKey = useRef(filterRangeKey);
  useEffect(() => {
    if (filterRangeKey === appliedFilterRangeKey.current) return;
    appliedFilterRangeKey.current = filterRangeKey;
    if (options.filterRange) {
      controlRef.current?.setFilterRange(options.filterRange[0], options.filterRange[1]);
    } else {
      controlRef.current?.clearFilterRange();
    }
  }, [filterRangeKey]);

  // Apply the return, overlap, noise and isolated point filters when the props themselves change
  const hiddenReturnsKey = JSON.stringify(options.hiddenReturns ?? []);
  const appliedHiddenReturnsKey = useRef(hiddenReturnsKey);
  useEffect(() => {
    if (hiddenReturnsKey === appliedHiddenReturnsKey.current) return;
    appliedHiddenReturnsKey.current = hiddenReturnsKey;
    controlRef.current?.setHiddenReturns(options.hiddenReturns ?? []);
  }, [hiddenReturnsKey]);

  const excludeOverlap = options.excludeOverlap ?? false;
  const appliedExcludeOverlap = useRef(excludeOverlap);
  useEffect(() => {
    if (excludeOverlap === appliedExcludeOverlap.current) return;
    appliedExcludeOverlap.current = excludeOverlap;
    controlRef.current?.setExcludeOverlap(excludeOverlap);
  }, [excludeOverlap]);

  const excludeNoise = options.excludeNoise ?? false;
  const appliedExcludeNoise = useRef(excludeNoise);
  useEffect(() => {
    if (excludeNoise === appliedExcludeNoise.current) return;
    appliedExcludeNoise.current = excludeNoise;
    controlRef.current?.setExcludeNoise(excludeNoise);
  }, [excludeNoise]);

  const isolationDistance = options.isolationDistance ?? null;
  const appliedIsolationDistance = useRef(isolationDistance);
  useEffect(() => {
    if (isolationDistance === appliedIsolationDistance.current) return;
    appliedIsolationDistance.current = isolationDistance;
    controlRef.current?.setIsolationDistance(isolationDistance);
  }, [isolationDistance]);

  return null;
}
