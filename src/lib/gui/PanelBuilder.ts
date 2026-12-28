import type {
  ColormapName,
  ColorRangeConfig,
  ColorScheme,
  LidarSampleDataset,
  LidarState,
  PointCloudInfo,
  ReturnGroup,
} from '../core/types';
import { FileInput } from './FileInput';
import { RangeSlider } from './RangeSlider';
import { DualRangeSlider } from './DualRangeSlider';
import { ClassificationLegend } from './ClassificationLegend';
import { Colorbar } from './Colorbar';
import { PercentileRangeControl } from './PercentileRangeControl';
import { formatNumber, getAdaptiveRangeStep } from '../utils/helpers';
import { DEFAULT_ISOLATION_DISTANCE } from '../utils/isolated-points';
import { NOISE_CLASSES, OVERLAP_CLASS, RETURN_GROUPS } from '../utils/point-filters';
import { COLORMAP_LABELS, COLORMAP_NAMES } from '../colorizers/Colormaps';
import {
  colorSchemeToDomainKey,
  domainKeyToColorScheme,
  formatAttributeLabel,
  getCustomColorRamp,
  isGradientColorScheme,
} from '../colorizers/ColorScheme';

/** Labels of the return filter's checkboxes. */
const RETURN_GROUP_LABELS: Record<ReturnGroup, string> = {
  single: 'Single (only return)',
  first: 'First of many',
  intermediate: 'Intermediate',
  last: 'Last of many',
};

/**
 * One-click choices for the return filter. "Last returns" usually means the
 * final return of every pulse, which includes the only return of a pulse with
 * one; PDAL's `last` group, like ours, does not.
 */
const RETURN_PRESETS: { id: string; label: string; title: string; hidden: ReturnGroup[] }[] = [
  { id: 'all', label: 'All', title: 'Every return', hidden: [] },
  {
    id: 'first',
    label: 'First returns',
    title: "Each pulse's first return: single + first of many (canopy, roofs)",
    hidden: ['intermediate', 'last'],
  },
  {
    id: 'last',
    label: 'Last returns',
    title: "Each pulse's last return: single + last of many (closest to ground)",
    hidden: ['first', 'intermediate'],
  },
];

/**
 * Callbacks for panel interactions
 */
export interface PanelBuilderCallbacks {
  onFileSelect: (file: File) => void;
  onUrlSubmit: (url: string) => void;
  onPointSizeChange: (size: number) => void;
  onOpacityChange: (opacity: number) => void;
  onColorSchemeChange: (scheme: ColorScheme) => void;
  onColormapChange: (colormap: ColormapName) => void;
  onColorRangeChange: (config: ColorRangeConfig) => void;
  onUsePercentileChange: (usePercentile: boolean) => void;
  onElevationRangeChange: (range: [number, number] | null) => void;
  onFilterRangeChange: (range: [number, number] | null) => void;
  onHiddenReturnsChange: (hidden: ReturnGroup[]) => void;
  onExcludeOverlapChange: (exclude: boolean) => void;
  onExcludeNoiseChange: (exclude: boolean) => void;
  onIsolationDistanceChange: (distance: number | null) => void;
  onPickableChange: (pickable: boolean) => void;
  onZOffsetEnabledChange: (enabled: boolean) => void;
  onZOffsetChange: (offset: number) => void;
  onTerrainChange: (enabled: boolean) => void;
  onUnload: (id: string) => void;
  onZoomTo: (id: string) => void;
  onClassificationToggle: (classificationCode: number, visible: boolean) => void;
  onClassificationShowAll: () => void;
  onClassificationHideAll: () => void;
  onShowMetadata?: (id: string) => void;
  onCrossSectionPanel?: () => HTMLElement | null;
  onShareUrl?: () => string;
}

/** A panel section that can be collapsed to its header. */
interface CollapsibleSection {
  section: HTMLElement;
  body: HTMLElement;
  titleElement: HTMLElement;
  setExpanded: (expanded: boolean) => void;
}

/**
 * Builds and manages the LiDAR control panel UI.
 */
export class PanelBuilder {
  private _callbacks: PanelBuilderCallbacks;
  private _state: LidarState;
  private _sampleData: LidarSampleDataset[];
  private _sampleDataLabel: string;
  private _pointSizeReferenceZoom?: number;
  private _colorAttributes: string[];

  // UI component references
  private _fileInput?: FileInput;
  private _urlInput?: HTMLInputElement;
  private _loadButton?: HTMLButtonElement;
  private _colorSelect?: HTMLSelectElement;
  private _colormapSelect?: HTMLSelectElement;
  private _colormapGroup?: HTMLElement;
  private _colorbar?: Colorbar;
  private _colorbarContainer?: HTMLElement;
  private _colorRangeControl?: PercentileRangeControl;
  private _colorRangeContainer?: HTMLElement;
  private _percentileCheckbox?: HTMLInputElement;
  private _percentileGroup?: HTMLElement;
  private _pointSizeSlider?: RangeSlider;
  private _opacitySlider?: RangeSlider;
  private _pointCloudsList?: HTMLElement;
  private _pickableCheckbox?: HTMLInputElement;
  private _elevationSlider?: DualRangeSlider;
  private _elevationCheckbox?: HTMLInputElement;
  /** The elevation filter still spans everything: the user has not narrowed it */
  private _elevationRangeAuto = false;
  /** The range last applied automatically; unset while heights are unknown */
  private _elevationAppliedRange?: [number, number];
  /** The range already set when the filter was ticked */
  private _elevationRangeAtTick: [number, number] | null = null;
  private _filterSlider?: DualRangeSlider;
  private _filterCheckbox?: HTMLInputElement;
  private _filterSliderContainer?: HTMLElement;
  private _filterRangeContainer?: HTMLElement;
  private _returnFilterContainer?: HTMLElement;
  private _returnCheckboxes = new Map<ReturnGroup, HTMLInputElement>();
  private _returnPresetButtons: HTMLButtonElement[] = [];
  private _returnFilterNotice?: HTMLElement;
  private _overlapFilter?: { container: HTMLElement; checkbox: HTMLInputElement };
  private _noiseFilter?: { container: HTMLElement; checkbox: HTMLInputElement };
  private _isolationCheckbox?: HTMLInputElement;
  private _isolationSlider?: RangeSlider;
  private _shownIsolationDistance: number | null = null;
  /** The distance to filter at, which the slider's range and steps may not include */
  private _isolationDistance = DEFAULT_ISOLATION_DISTANCE;
  private _isolationTimer?: ReturnType<typeof setTimeout>;
  private _isolationSliderContainer?: HTMLElement;
  private _isolationHint?: HTMLElement;
  private _zOffsetCheckbox?: HTMLInputElement;
  private _zOffsetSlider?: RangeSlider;
  private _zOffsetSliderContainer?: HTMLElement;
  private _terrainCheckbox?: HTMLInputElement;
  private _loadingIndicator?: HTMLElement;
  private _errorMessage?: HTMLElement;
  private _classificationLegend?: ClassificationLegend;
  private _classificationLegendContainer?: HTMLElement;
  /** Whether the class list was last shown as the legend */
  private _classesAreLegend = false;
  private _filtersSection?: CollapsibleSection;
  private _shareFeedbackTimeout?: ReturnType<typeof setTimeout>;

  constructor(
    callbacks: PanelBuilderCallbacks,
    initialState: LidarState,
    options?: {
      sampleData?: LidarSampleDataset[];
      sampleDataLabel?: string;
      pointSizeReferenceZoom?: number;
      colorAttributes?: string[];
    }
  ) {
    this._callbacks = callbacks;
    this._state = initialState;
    this._sampleData = options?.sampleData ?? [];
    this._sampleDataLabel = options?.sampleDataLabel ?? 'Load sample data...';
    this._pointSizeReferenceZoom = options?.pointSizeReferenceZoom;
    this._colorAttributes = options?.colorAttributes ?? [];
  }

  /**
   * Builds and returns the panel content.
   *
   * @returns The panel content element
   */
  build(): HTMLElement {
    const content = document.createElement('div');
    content.className = 'lidar-control-content';
    // The content fills the panel (flex: 1) and scrolls as needed; the panel's
    // own height/max-height is managed by LidarControl._updatePanelPosition().

    // File input section
    content.appendChild(this._buildFileSection());

    // Styling section
    content.appendChild(this._buildStylingSection());

    // Filters section
    content.appendChild(this._buildFiltersSection());

    // Point clouds list
    content.appendChild(this._buildPointCloudsList());

    // Cross-section panel (if callback provided)
    const crossSectionPanel = this._buildCrossSectionSection();
    if (crossSectionPanel) {
      content.appendChild(crossSectionPanel);
    }

    // Loading indicator
    content.appendChild(this._buildLoadingIndicator());

    // Error message
    content.appendChild(this._buildErrorMessage());

    const shareSection = this._buildShareSection();
    if (shareSection) {
      content.appendChild(shareSection);
    }

    return content;
  }

  /**
   * Updates the UI to reflect the current state.
   *
   * @param state - New state
   */
  updateState(state: LidarState): void {
    this._state = state;

    // Update loading state
    if (this._loadingIndicator) {
      if (state.loading) {
        this._loadingIndicator.classList.add('active');
      } else {
        this._loadingIndicator.classList.remove('active');
      }
    }

    // Update error message
    if (this._errorMessage) {
      if (state.error) {
        this._errorMessage.textContent = state.error;
        this._errorMessage.style.display = 'block';
      } else {
        this._errorMessage.style.display = 'none';
      }
    }

    // Update point clouds list
    this._updatePointCloudsList();

    // Update sliders
    if (this._pointSizeSlider) {
      this._pointSizeSlider.setValue(state.pointSize);
    }
    if (this._opacitySlider) {
      this._opacitySlider.setValue(state.opacity);
    }

    // Update color scheme
    if (this._colorSelect) {
      this._colorSelect.value = colorSchemeToDomainKey(state.colorScheme);
      this._updatePercentileVisibility(state.colorScheme);
    }

    // Update colormap selector
    if (this._colormapSelect && state.colormap) {
      this._colormapSelect.value = state.colormap;
    }

    // Update colorbar
    if (this._colorbar) {
      if (state.colormap) {
        this._colorbar.setColormap(state.colormap);
      }
      this._colorbar.setRamp(getCustomColorRamp(state.colorScheme));
      if (state.computedColorBounds) {
        this._colorbar.setRange(state.computedColorBounds.min, state.computedColorBounds.max);
      }
    }

    // Update color range control
    if (this._colorRangeControl && state.colorRange) {
      this._colorRangeControl.setConfig(state.colorRange);
      // Also update data bounds based on current color scheme
      const bounds = this._getDataBoundsForCurrentScheme();
      this._colorRangeControl.setDataBounds(bounds);
      // Update computed bounds for mode switching
      this._colorRangeControl.setComputedBounds(state.computedColorBounds);
    }

    // Update percentile checkbox (legacy)
    if (this._percentileCheckbox) {
      this._percentileCheckbox.checked = state.usePercentile ?? true;
    }

    // Update pickable checkbox
    if (this._pickableCheckbox) {
      this._pickableCheckbox.checked = state.pickable ?? false;
    }

    // Update Z offset controls
    if (this._zOffsetCheckbox) {
      this._zOffsetCheckbox.checked = state.zOffsetEnabled ?? false;
    }
    if (this._zOffsetSliderContainer) {
      this._zOffsetSliderContainer.style.display = state.zOffsetEnabled ? 'block' : 'none';
    }
    if (this._zOffsetSlider) {
      // Update slider bounds centered around -zOffsetBase (the default z-offset)
      if (state.zOffsetBase !== undefined) {
        const defaultOffset = -state.zOffsetBase;
        const sliderMin = defaultOffset - 100;
        const sliderMax = defaultOffset + 100;
        this._zOffsetSlider.setBounds(sliderMin, sliderMax);
      }
      this._zOffsetSlider.setValue(state.zOffset ?? 0);
    }

    // Update terrain checkbox
    if (this._terrainCheckbox) {
      this._terrainCheckbox.checked = state.terrainEnabled ?? false;
    }

    // Update elevation slider bounds when point clouds change
    if (this._elevationSlider && state.pointClouds.length > 0) {
      const bounds = this._getElevationBounds();
      this._elevationSlider.setBounds(bounds.min, bounds.max);
      // If filter is not active, reset range to full bounds
      if (!this._elevationCheckbox?.checked) {
        this._elevationSlider.setRange(bounds.min, bounds.max);
      } else if (this._elevationRangeAuto && this._hasKnownHeights()) {
        this._followElevationBounds(bounds);
      }
    }

    if (this._filterRangeContainer) {
      this._filterRangeContainer.style.display = this._hasRangeFilter(state.colorScheme)
        ? 'block'
        : 'none';
    }

    // Reflect external range filter changes (like share URLs)
    if (this._filterCheckbox) {
      const hasFilter = state.filterRange !== null;
      if (this._filterCheckbox.checked !== hasFilter) {
        this._filterCheckbox.checked = hasFilter;
        if (this._filterSliderContainer) {
          this._filterSliderContainer.style.display = hasFilter ? 'block' : 'none';
        }
      }
      this._filterCheckbox.disabled = !hasFilter && !this._hasKnownFilterBounds();
    }

    // Keep range filter bounds on the current color scheme's domain
    if (this._filterSlider && (state.pointClouds.length > 0 || this._hasKnownFilterBounds())) {
      const bounds = this._getFilterSliderBounds();
      this._filterSlider.setStep(getAdaptiveRangeStep(bounds));
      this._filterSlider.setBounds(bounds.min, bounds.max);
      if (state.filterRange) {
        this._filterSlider.setRange(state.filterRange[0], state.filterRange[1]);
      } else {
        this._filterSlider.setRange(bounds.min, bounds.max);
      }
    }

    this._updateReturnFilter();
    this._updateExcludeFilters();
    this._updateIsolationFilter();
    this.updateFilterCount(state);

    // Update classification legend
    if (this._classificationLegend && state.availableClassifications) {
      this._classificationLegend.setClassifications(
        Array.from(state.availableClassifications),
        state.hiddenClassifications || new Set(),
        state.classificationStyles
      );
    }

    // Disable/enable inputs during loading
    const enabled = !state.loading;
    this._fileInput?.setEnabled(enabled);
    if (this._urlInput) this._urlInput.disabled = !enabled;
    if (this._loadButton) this._loadButton.disabled = !enabled;
  }

  /**
   * Updates the loading progress display.
   *
   * @param progress - Progress value (0-100)
   * @param message - Optional progress message
   */
  updateLoadingProgress(progress: number, message?: string): void {
    if (!this._loadingIndicator) return;

    const progressBar = this._loadingIndicator.querySelector('.lidar-loading-bar-fill') as HTMLElement;
    const progressText = this._loadingIndicator.querySelector('.lidar-loading-progress') as HTMLElement;

    if (progressBar) {
      progressBar.style.width = `${progress}%`;
    }

    if (progressText && message) {
      progressText.textContent = message;
    }
  }

  /**
   * Builds the file input section.
   */
  private _buildFileSection(): HTMLElement {
    const section = document.createElement('div');
    section.className = 'lidar-control-section';

    // File upload
    this._fileInput = new FileInput({
      accept: '.las,.laz,.vpc',
      onChange: (file) => this._callbacks.onFileSelect(file),
    });
    section.appendChild(this._fileInput.render());

    // Sample-data dropdown (opt-in; fills the URL input)
    const sampleDropdown = this._buildSampleDropdown();
    if (sampleDropdown) section.appendChild(sampleDropdown);

    // URL input
    const urlGroup = document.createElement('div');
    urlGroup.className = 'lidar-control-group';
    urlGroup.style.marginTop = '12px';

    const urlLabel = document.createElement('label');
    urlLabel.className = 'lidar-control-label';
    urlLabel.textContent = 'Load COPC, EPT or VPC from URL';
    urlGroup.appendChild(urlLabel);

    const urlRow = document.createElement('div');
    urlRow.className = 'lidar-control-flex';

    const urlInput = document.createElement('input');
    urlInput.type = 'text';
    urlInput.className = 'lidar-control-input';
    urlInput.placeholder = 'https://example.com/pointcloud.laz';
    urlInput.style.flex = '1';
    this._urlInput = urlInput;

    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'lidar-control-button';
    loadBtn.textContent = 'Load';
    loadBtn.addEventListener('click', () => {
      const url = urlInput.value.trim();
      if (url) {
        this._callbacks.onUrlSubmit(url);
        urlInput.value = '';
      }
    });
    this._loadButton = loadBtn;

    // Allow Enter key to submit
    urlInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        loadBtn.click();
      }
    });

    urlRow.appendChild(urlInput);
    urlRow.appendChild(loadBtn);
    urlGroup.appendChild(urlRow);
    section.appendChild(urlGroup);

    return section;
  }

  /**
   * Builds the "Load sample data" dropdown: a custom (not native `<select>`)
   * dropdown so the menu themes correctly in dark mode. Picking an entry fills
   * the URL input. Returns null when no samples are configured.
   */
  private _buildSampleDropdown(): HTMLElement | null {
    if (this._sampleData.length === 0) return null;

    const group = document.createElement('div');
    group.className = 'lidar-control-group';
    group.style.marginTop = '12px';

    const label = document.createElement('label');
    label.className = 'lidar-control-label';
    label.textContent = 'Sample data';
    group.appendChild(label);

    const triggerLabel = document.createElement('span');
    triggerLabel.className = 'lidar-sample-trigger-label';
    triggerLabel.textContent = this._sampleDataLabel;
    const caret = document.createElement('span');
    caret.className = 'lidar-sample-caret';
    caret.textContent = '▾';
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'lidar-sample-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-label', this._sampleDataLabel);
    trigger.appendChild(triggerLabel);
    trigger.appendChild(caret);

    const menu = document.createElement('div');
    menu.className = 'lidar-sample-menu';
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;

    let menuOpen = false;
    const setMenuOpen = (open: boolean): void => {
      menuOpen = open;
      menu.hidden = !open;
      trigger.setAttribute('aria-expanded', String(open));
      trigger.classList.toggle('open', open);
      if (open) (menu.firstElementChild as HTMLElement | null)?.focus();
    };

    for (const sample of this._sampleData) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'lidar-sample-option';
      option.setAttribute('role', 'option');
      option.textContent = sample.label;
      option.title = sample.url;
      option.addEventListener('click', () => {
        setMenuOpen(false);
        trigger.focus();
        if (this._urlInput) this._urlInput.value = sample.url;
      });
      menu.appendChild(option);
    }

    trigger.addEventListener('click', () => setMenuOpen(!menuOpen));

    const dropdown = document.createElement('div');
    dropdown.className = 'lidar-sample-dropdown';
    dropdown.appendChild(trigger);
    dropdown.appendChild(menu);
    group.appendChild(dropdown);

    // Close on Escape or when focus leaves the dropdown (no document listener).
    group.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && menuOpen) {
        setMenuOpen(false);
        trigger.focus();
      }
    });
    group.addEventListener('focusout', (e) => {
      const next = e.relatedTarget as Node | null;
      if (!next || !group.contains(next)) setMenuOpen(false);
    });

    return group;
  }

  /**
   * Builds the styling controls section.
   */
  private _buildStylingSection(): HTMLElement {
    const section = document.createElement('div');
    section.className = 'lidar-control-section';

    // Section header
    const header = document.createElement('div');
    header.className = 'lidar-control-section-header';
    header.textContent = 'Styling';
    section.appendChild(header);

    // Color scheme selector
    const colorGroup = document.createElement('div');
    colorGroup.className = 'lidar-control-group';

    const colorLabel = document.createElement('label');
    colorLabel.className = 'lidar-control-label';
    colorLabel.textContent = 'Color By';
    colorGroup.appendChild(colorLabel);

    const colorSelect = document.createElement('select');
    colorSelect.className = 'lidar-control-select';
    this._colorSelect = colorSelect;
    this._addColorOptions(colorSelect);
    // An attribute that isn't in colorAttributes matches no option and shows blank
    colorSelect.value = colorSchemeToDomainKey(this._state.colorScheme);
    colorSelect.addEventListener('change', () => {
      const scheme = domainKeyToColorScheme(colorSelect.value);
      this._callbacks.onColorSchemeChange(scheme);
      // Show/hide percentile option based on color scheme
      this._updatePercentileVisibility(scheme);
    });
    colorGroup.appendChild(colorSelect);
    section.appendChild(colorGroup);

    // Colormap selector (shown only for elevation and intensity)
    section.appendChild(this._buildColormapSelector());

    // Colorbar (shown only for elevation and intensity)
    section.appendChild(this._buildColorbar());

    // Color range control (replaces percentile checkbox)
    section.appendChild(this._buildColorRangeControl());

    // Point size slider
    this._pointSizeSlider = new RangeSlider({
      label:
        this._pointSizeReferenceZoom === undefined
          ? 'Point Size'
          : `Point Size (at z${this._pointSizeReferenceZoom})`,
      min: 1,
      max: 10,
      step: 0.5,
      value: this._state.pointSize,
      onChange: (v) => this._callbacks.onPointSizeChange(v),
    });
    section.appendChild(this._pointSizeSlider.render());

    // Opacity slider
    this._opacitySlider = new RangeSlider({
      label: 'Opacity',
      min: 0,
      max: 1,
      step: 0.05,
      value: this._state.opacity,
      onChange: (v) => this._callbacks.onOpacityChange(v),
    });
    section.appendChild(this._opacitySlider.render());

    // 3D Terrain toggle
    section.appendChild(this._buildTerrainCheckbox());

    // Pickable checkbox
    section.appendChild(this._buildPickableCheckbox());

    // Z offset control (collapsible)
    section.appendChild(this._buildZOffsetControl());

    return section;
  }

  /**
   * Builds the collapsible section holding every filter. They all apply
   * whatever the points are colored by, except the range filter, which is on
   * the "Color By" value.
   */
  private _buildFiltersSection(): HTMLElement {
    this._filtersSection = this._buildCollapsibleSection('Filters', true);
    const { section, body } = this._filtersSection;
    section.classList.add('lidar-filters-section');

    // Elevation filter (collapsible)
    body.appendChild(this._buildElevationFilter());

    // Range filter on the "Color By" attribute (collapsible)
    body.appendChild(this._buildFilterRangeControl());

    // Classes, which double as the legend when coloring by classification
    body.appendChild(this._buildClassificationLegend());

    // Returns (shown only for data that has them)
    body.appendChild(this._buildReturnFilter());

    // Overlap, noise and isolated points
    body.appendChild(this._buildHideFilters());

    this._updateClassLegend(this._state.colorScheme);
    this.updateFilterCount(this._state);
    return section;
  }

  /**
   * Shows how many filters are on in the section's header, so that they are
   * noticed while it is collapsed.
   *
   * @param state - Current state
   */
  updateFilterCount(state: LidarState): void {
    if (!this._filtersSection) return;
    const count = [
      state.elevationRange !== null,
      state.filterRange !== null && this._hasRangeFilter(state.colorScheme),
      state.hiddenClassifications.size > 0,
      state.hiddenReturns.size > 0,
      state.excludeOverlap,
      state.excludeNoise,
      state.isolationDistance !== null,
    ].filter(Boolean).length;
    this._filtersSection.titleElement.textContent = count > 0 ? `Filters (${count} on)` : 'Filters';
  }

  /**
   * Adds the "Color By" options: the built-in schemes, then the configured
   * colorAttributes.
   */
  private _addColorOptions(select: HTMLSelectElement): void {
    select.innerHTML = `
      <option value="elevation">Elevation</option>
      <option value="intensity">Intensity</option>
      <option value="classification">Classification</option>
      <option value="rgb">RGB (if available)</option>
    `;
    if (this._colorAttributes.length > 0) {
      const group = document.createElement('optgroup');
      group.label = 'Attributes';
      for (const name of this._colorAttributes) {
        const option = document.createElement('option');
        option.value = colorSchemeToDomainKey({ type: 'gradient', attribute: name });
        option.textContent = formatAttributeLabel(name);
        group.appendChild(option);
      }
      select.appendChild(group);
    }
  }

  /**
   * Builds the elevation filter controls with checkbox and dual slider.
   */
  private _buildElevationFilter(): HTMLElement {
    const group = document.createElement('div');
    group.className = 'lidar-control-group';

    // Checkbox row
    const labelRow = document.createElement('div');
    labelRow.className = 'lidar-control-label-row';
    labelRow.style.cursor = 'pointer';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = 'lidar-elevation-filter-checkbox';
    checkbox.style.marginRight = '6px';
    this._elevationCheckbox = checkbox;

    const label = document.createElement('label');
    label.className = 'lidar-control-label';
    label.htmlFor = 'lidar-elevation-filter-checkbox';
    label.style.display = 'inline';
    label.style.cursor = 'pointer';
    label.textContent = 'Elevation Filter';

    labelRow.appendChild(checkbox);
    labelRow.appendChild(label);
    group.appendChild(labelRow);

    // Slider container (hidden by default)
    const sliderContainer = document.createElement('div');
    sliderContainer.style.display = 'none';
    sliderContainer.style.marginTop = '8px';

    // Get elevation bounds from loaded point clouds
    const bounds = this._getElevationBounds();

    // Create dual range slider
    this._elevationSlider = new DualRangeSlider({
      label: 'Range (m)',
      min: bounds.min,
      max: bounds.max,
      step: 1,
      valueLow: bounds.min,
      valueHigh: bounds.max,
      onChange: (low, high) => {
        if (checkbox.checked && this._hasKnownHeights()) {
          this._elevationRangeAuto = false;
          this._callbacks.onElevationRangeChange([low, high]);
        }
      },
      formatValue: (v) => v.toFixed(0),
    });

    sliderContainer.appendChild(this._elevationSlider.render());
    group.appendChild(sliderContainer);

    // Toggle visibility and filter
    checkbox.addEventListener('change', () => {
      sliderContainer.style.display = checkbox.checked ? 'block' : 'none';
      if (checkbox.checked) {
        // Update bounds when enabling filter
        const newBounds = this._getElevationBounds();
        this._elevationSlider?.setBounds(newBounds.min, newBounds.max);
        this._elevationSlider?.setRange(newBounds.min, newBounds.max);
        this._elevationRangeAuto = true;
        this._elevationAppliedRange = undefined;
        this._elevationRangeAtTick = this._state.elevationRange ?? null;
        // A tile set has no heights until a tile is read, and a range taken
        // from its placeholder would hide every point.
        if (this._hasKnownHeights()) this._followElevationBounds(newBounds);
      } else {
        this._elevationRangeAuto = false;
        this._callbacks.onElevationRangeChange(null);
      }
    });

    return group;
  }

  /**
   * Whether a color scheme gets the range filter: gradient schemes other than
   * elevation, which the elevation filter already covers.
   */
  private _hasRangeFilter(colorScheme: ColorScheme): boolean {
    return isGradientColorScheme(colorScheme) && colorScheme !== 'elevation';
  }

  /** False while a custom attribute's range is unknown, i.e. before any data has it. */
  private _hasKnownFilterBounds(): boolean {
    const { colorScheme, attributeDataBounds, computedColorBounds } = this._state;
    return (
      typeof colorScheme === 'string' || (attributeDataBounds ?? computedColorBounds) !== undefined
    );
  }

  /**
   * Gets the filter slider's bounds: the data range, widened to hold the set
   * filter. The slider would otherwise clamp the filter and narrow it when moved.
   */
  private _getFilterSliderBounds(): { min: number; max: number } {
    const { min, max } = this._getDataBoundsForCurrentScheme();
    const [low, high] = this._state.filterRange ?? [min, max];
    return { min: Math.min(min, low), max: Math.max(max, high) };
  }

  /**
   * Builds the range filter controls (checkbox + dual slider), which exclude
   * points outside the range for the current "Color By" attribute.
   */
  private _buildFilterRangeControl(): HTMLElement {
    const group = document.createElement('div');
    group.className = 'lidar-control-group';
    group.style.display = this._hasRangeFilter(this._state.colorScheme) ? 'block' : 'none';
    this._filterRangeContainer = group;

    // Checkbox row
    const labelRow = document.createElement('div');
    labelRow.className = 'lidar-control-label-row';
    labelRow.style.cursor = 'pointer';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = 'lidar-filter-range-checkbox';
    checkbox.checked = this._state.filterRange !== null;
    checkbox.disabled = !checkbox.checked && !this._hasKnownFilterBounds();
    checkbox.style.marginRight = '6px';
    this._filterCheckbox = checkbox;

    const label = document.createElement('label');
    label.className = 'lidar-control-label';
    label.htmlFor = 'lidar-filter-range-checkbox';
    label.style.display = 'inline';
    label.style.cursor = 'pointer';
    label.textContent = 'Range Filter';

    labelRow.appendChild(checkbox);
    labelRow.appendChild(label);
    group.appendChild(labelRow);

    // Slider container (hidden until enabled)
    const sliderContainer = document.createElement('div');
    sliderContainer.style.display = checkbox.checked ? 'block' : 'none';
    sliderContainer.style.marginTop = '8px';
    this._filterSliderContainer = sliderContainer;

    // The default formatter scales decimals to the step, kept in sync via setStep()
    const bounds = this._getFilterSliderBounds();
    this._filterSlider = new DualRangeSlider({
      label: 'Range',
      min: bounds.min,
      max: bounds.max,
      step: getAdaptiveRangeStep(bounds),
      valueLow: this._state.filterRange?.[0] ?? bounds.min,
      valueHigh: this._state.filterRange?.[1] ?? bounds.max,
      onChange: (low, high) => {
        if (checkbox.checked) {
          this._callbacks.onFilterRangeChange([low, high]);
        }
      },
    });

    sliderContainer.appendChild(this._filterSlider.render());
    group.appendChild(sliderContainer);

    // Toggle visibility and filter
    checkbox.addEventListener('change', () => {
      sliderContainer.style.display = checkbox.checked ? 'block' : 'none';
      if (checkbox.checked) {
        const newBounds = this._getDataBoundsForCurrentScheme();
        this._filterSlider?.setStep(getAdaptiveRangeStep(newBounds));
        this._filterSlider?.setBounds(newBounds.min, newBounds.max);
        this._filterSlider?.setRange(newBounds.min, newBounds.max);
        // Not the slider's own values, which are rounded to its step
        this._callbacks.onFilterRangeChange([newBounds.min, newBounds.max]);
      } else {
        this._callbacks.onFilterRangeChange(null);
      }
    });

    return group;
  }

  /**
   * Builds the return filter: buttons for the usual combinations, and a
   * checkbox per return group, checked while shown.
   */
  private _buildReturnFilter(): HTMLElement {
    const group = document.createElement('div');
    group.className = 'lidar-control-group';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Returns');
    this._returnFilterContainer = group;

    const title = document.createElement('div');
    title.className = 'lidar-control-label';
    title.textContent = 'Returns';
    group.appendChild(title);

    const presets = document.createElement('div');
    presets.className = 'lidar-return-presets';
    this._returnPresetButtons = RETURN_PRESETS.map(({ id, label, title: tooltip, hidden }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = `lidar-returns-${id}`;
      button.className = 'lidar-return-preset-btn';
      button.textContent = label;
      button.title = tooltip;
      button.addEventListener('click', () => this._callbacks.onHiddenReturnsChange([...hidden]));
      return button;
    });
    presets.append(...this._returnPresetButtons);
    group.appendChild(presets);

    const grid = document.createElement('div');
    grid.className = 'lidar-filter-grid';
    group.appendChild(grid);

    for (const returnGroup of RETURN_GROUPS) {
      const item = document.createElement('div');
      item.className = 'lidar-classification-legend-item';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.id = `lidar-return-${returnGroup}`;
      checkbox.addEventListener('change', () => {
        const hidden = new Set(this._state.hiddenReturns);
        if (checkbox.checked) hidden.delete(returnGroup);
        else hidden.add(returnGroup);
        this._callbacks.onHiddenReturnsChange([...hidden]);
      });
      this._returnCheckboxes.set(returnGroup, checkbox);

      const label = document.createElement('label');
      label.className = 'lidar-classification-label';
      label.htmlFor = checkbox.id;
      label.textContent = RETURN_GROUP_LABELS[returnGroup];

      item.appendChild(checkbox);
      item.appendChild(label);
      grid.appendChild(item);
    }

    const notice = document.createElement('div');
    notice.className = 'lidar-return-filter-notice';
    notice.setAttribute('role', 'status');
    notice.textContent = 'Points without a valid return number are also hidden.';
    this._returnFilterNotice = notice;
    group.appendChild(notice);

    this._updateReturnFilter();
    return group;
  }

  /**
   * Drops an isolation distance picked on the slider but not applied yet. The
   * next state update shows the one in effect again.
   */
  cancelIsolationChange(): void {
    clearTimeout(this._isolationTimer);
    this._shownIsolationDistance = null;
  }

  /** Reflects the state in the return filter. */
  private _updateReturnFilter(): void {
    const { hiddenReturns, hasReturnAttributes } = this._state;
    for (const [group, checkbox] of this._returnCheckboxes) {
      checkbox.checked = !hiddenReturns.has(group);
    }
    this._returnPresetButtons.forEach((button, i) => {
      const { hidden } = RETURN_PRESETS[i];
      const active =
        hidden.length === hiddenReturns.size && hidden.every((group) => hiddenReturns.has(group));
      button.setAttribute('aria-pressed', String(active));
    });
    if (this._returnFilterNotice) {
      this._returnFilterNotice.style.display = hiddenReturns.size > 0 ? 'block' : 'none';
    }
    if (this._returnFilterContainer) {
      // An active filter stays on offer, so it can be turned off
      this._returnFilterContainer.style.display =
        hasReturnAttributes || hiddenReturns.size > 0 ? 'block' : 'none';
    }
  }

  /**
   * Builds the row of checkboxes that each hide a kind of point. Overlap and
   * noise are shown only for data that has them.
   */
  private _buildHideFilters(): HTMLElement {
    const group = document.createElement('div');
    group.className = 'lidar-control-group';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Hide');

    const title = document.createElement('div');
    title.className = 'lidar-control-label';
    title.textContent = 'Hide';

    const row = document.createElement('div');
    row.className = 'lidar-filter-grid lidar-filter-grid-narrow';
    this._overlapFilter = this._buildExcludeFilter(
      'lidar-exclude-overlap-checkbox',
      'Overlap',
      'Hides points flagged as flight line overlap or in class 12',
      (exclude) => this._callbacks.onExcludeOverlapChange(exclude)
    );
    this._noiseFilter = this._buildExcludeFilter(
      'lidar-exclude-noise-checkbox',
      'Noise',
      'Hides points classified as noise (classes 7 and 18)',
      (exclude) => this._callbacks.onExcludeNoiseChange(exclude)
    );
    const isolation = this._buildIsolationFilter();
    row.append(this._overlapFilter.container, this._noiseFilter.container, isolation.toggle);
    this._updateExcludeFilters();

    group.append(title, row, isolation.settings);
    return group;
  }

  /**
   * Builds a checkbox that leaves out a kind of point.
   */
  private _buildExcludeFilter(
    id: string,
    text: string,
    tooltip: string,
    onChange: (exclude: boolean) => void
  ): { container: HTMLElement; checkbox: HTMLInputElement } {
    const container = document.createElement('div');
    container.className = 'lidar-filter-toggle';
    container.title = tooltip;

    const item = document.createElement('div');
    item.className = 'lidar-classification-legend-item';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = id;
    checkbox.addEventListener('change', () => onChange(checkbox.checked));

    const label = document.createElement('label');
    label.className = 'lidar-classification-label';
    label.htmlFor = id;
    label.textContent = text;

    item.append(checkbox, label);
    container.appendChild(item);
    return { container, checkbox };
  }

  /**
   * Builds the isolated point filter: a checkbox, and a distance slider while on.
   */
  private _buildIsolationFilter(): { toggle: HTMLElement; settings: HTMLElement } {
    const { container, checkbox } = this._buildExcludeFilter(
      'lidar-isolation-checkbox',
      'Isolated points',
      'Hides stray points with almost nothing around them. Can also hide thin features such as wires.',
      (exclude) =>
        this._callbacks.onIsolationDistanceChange(exclude ? this._isolationDistance : null)
    );
    this._isolationCheckbox = checkbox;

    // Debounced, as every distance searches all points again
    const applyDistance = () => {
      clearTimeout(this._isolationTimer);
      this._isolationTimer = setTimeout(() => {
        if (checkbox.checked) this._callbacks.onIsolationDistanceChange(this._isolationDistance);
      }, 200);
    };
    this._isolationSlider = new RangeSlider({
      label: 'Neighbor distance (m)',
      min: 5,
      max: 100,
      step: 5,
      value: this._isolationDistance,
      formatValue: String,
      onChange: (distance) => {
        this._isolationDistance = distance;
        this._updateIsolationHint();
        applyDistance();
      },
    });
    this._isolationHint = document.createElement('div');
    this._isolationHint.className = 'lidar-return-filter-notice';
    this._isolationSliderContainer = document.createElement('div');
    this._isolationSliderContainer.append(this._isolationSlider.render(), this._isolationHint);

    this._updateIsolationFilter();
    return { toggle: container, settings: this._isolationSliderContainer };
  }

  /** Reflects the state in the isolated point filter. */
  private _updateIsolationFilter(): void {
    const { isolationDistance } = this._state;
    if (this._isolationCheckbox) this._isolationCheckbox.checked = isolationDistance !== null;
    if (this._isolationSliderContainer) {
      this._isolationSliderContainer.style.display = isolationDistance !== null ? 'block' : 'none';
    }
    // Only when changed elsewhere, so that other updates do not undo a drag in progress
    if (isolationDistance !== null && isolationDistance !== this._shownIsolationDistance) {
      this._isolationDistance = isolationDistance;
      this._isolationSlider?.setValue(isolationDistance);
    }
    this._shownIsolationDistance = isolationDistance;
    this._updateIsolationHint();
  }

  /** Says in words what the isolated point filter's slider is set to. */
  private _updateIsolationHint(): void {
    if (!this._isolationHint) return;
    this._isolationHint.textContent = `Hides points with almost no others within ${this._isolationDistance} m.`;
  }

  /**
   * Reflects the state in the overlap and noise filters. An active filter stays
   * on offer even when no loaded data has such points, so it can be turned off.
   */
  private _updateExcludeFilters(): void {
    const { excludeOverlap, excludeNoise, hasOverlapFlag, availableClassifications } = this._state;
    const hasClass = (code: number) => availableClassifications?.has(code) ?? false;
    const update = (filter: typeof this._overlapFilter, active: boolean, available: boolean) => {
      if (!filter) return;
      filter.checkbox.checked = active;
      filter.container.style.display = active || available ? 'block' : 'none';
    };
    update(this._overlapFilter, excludeOverlap, hasOverlapFlag || hasClass(OVERLAP_CLASS));
    update(this._noiseFilter, excludeNoise, NOISE_CLASSES.some(hasClass));
  }

  /**
   * Builds the Z offset control with checkbox and slider.
   */
  private _buildZOffsetControl(): HTMLElement {
    const group = document.createElement('div');
    group.className = 'lidar-control-group';

    // Checkbox row
    const labelRow = document.createElement('div');
    labelRow.className = 'lidar-control-label-row';
    labelRow.style.cursor = 'pointer';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = 'lidar-zoffset-checkbox';
    checkbox.checked = this._state.zOffsetEnabled ?? false;
    checkbox.style.marginRight = '6px';
    this._zOffsetCheckbox = checkbox;

    const label = document.createElement('label');
    label.className = 'lidar-control-label';
    label.htmlFor = 'lidar-zoffset-checkbox';
    label.style.display = 'inline';
    label.style.cursor = 'pointer';
    label.textContent = 'Z Offset';

    labelRow.appendChild(checkbox);
    labelRow.appendChild(label);
    group.appendChild(labelRow);

    // Slider container (hidden by default)
    const sliderContainer = document.createElement('div');
    sliderContainer.style.display = this._state.zOffsetEnabled ? 'block' : 'none';
    sliderContainer.style.marginTop = '8px';
    this._zOffsetSliderContainer = sliderContainer;

    // Slider range centered around -zOffsetBase (the default z-offset for relative height)
    // Range: [-zOffsetBase - 100, -zOffsetBase + 100]
    const zOffsetBase = this._state.zOffsetBase ?? 0;
    const defaultOffset = -zOffsetBase;
    const sliderMin = defaultOffset - 100;
    const sliderMax = defaultOffset + 100;

    // Create slider
    this._zOffsetSlider = new RangeSlider({
      label: 'Offset (m)',
      min: sliderMin,
      max: sliderMax,
      step: 1,
      value: this._state.zOffset ?? defaultOffset,
      onChange: (v) => this._callbacks.onZOffsetChange(v),
    });

    sliderContainer.appendChild(this._zOffsetSlider.render());
    group.appendChild(sliderContainer);

    // Toggle visibility and enable/disable offset
    checkbox.addEventListener('change', () => {
      sliderContainer.style.display = checkbox.checked ? 'block' : 'none';
      this._callbacks.onZOffsetEnabledChange(checkbox.checked);
      if (!checkbox.checked) {
        // Reset offset to 0 when disabled
        this._zOffsetSlider?.setValue(0);
        this._callbacks.onZOffsetChange(0);
      }
    });

    return group;
  }

  /**
   * Builds the 3D terrain toggle checkbox.
   */
  private _buildTerrainCheckbox(): HTMLElement {
    const group = document.createElement('div');
    group.className = 'lidar-control-group';

    const labelRow = document.createElement('div');
    labelRow.className = 'lidar-control-label-row';
    labelRow.style.cursor = 'pointer';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = 'lidar-terrain-checkbox';
    checkbox.checked = this._state.terrainEnabled ?? false;
    checkbox.style.marginRight = '6px';
    this._terrainCheckbox = checkbox;

    const label = document.createElement('label');
    label.className = 'lidar-control-label';
    label.htmlFor = 'lidar-terrain-checkbox';
    label.style.display = 'inline';
    label.style.cursor = 'pointer';
    label.textContent = '3D Terrain';

    labelRow.appendChild(checkbox);
    labelRow.appendChild(label);
    group.appendChild(labelRow);

    checkbox.addEventListener('change', () => {
      this._callbacks.onTerrainChange(checkbox.checked);
    });

    return group;
  }

  /** Applies the full elevation range to the filter, if it is not already. */
  private _followElevationBounds({ min, max }: { min: number; max: number }): void {
    const applied = this._elevationAppliedRange;
    const current = this._state.elevationRange ?? null;
    // Before anything is applied, any new range (even an equal one) is not ours.
    const overridden = applied
      ? current?.[0] !== applied[0] || current[1] !== applied[1]
      : current !== this._elevationRangeAtTick;
    if (overridden) {
      // Changed some other way, e.g. by setElevationRange(): leave it be.
      this._elevationRangeAuto = false;
      return;
    }
    if (applied?.[0] === min && applied[1] === max) return;
    this._elevationAppliedRange = [min, max];
    this._elevationSlider?.setRange(min, max);
    this._callbacks.onElevationRangeChange([min, max]);
  }

  /** The point clouds whose heights are known: not a tile set yet to read one. */
  private _cloudsWithHeights(): LidarState['pointClouds'] {
    return this._state.pointClouds.filter(
      ({ heightsKnown }) => heightsKnown !== false,
    );
  }

  /** False only when there are clouds and none of them has heights yet. */
  private _hasKnownHeights(): boolean {
    return this._state.pointClouds.length === 0 || this._cloudsWithHeights().length > 0;
  }

  /**
   * Gets the elevation bounds from loaded point clouds.
   */
  private _getElevationBounds(): { min: number; max: number } {
    const pointClouds = this._cloudsWithHeights();
    if (pointClouds.length === 0) {
      return { min: 0, max: 100 };
    }

    let minZ = Infinity;
    let maxZ = -Infinity;

    for (const pc of pointClouds) {
      minZ = Math.min(minZ, pc.bounds.minZ);
      maxZ = Math.max(maxZ, pc.bounds.maxZ);
    }

    // Round to nice values
    minZ = Math.floor(minZ);
    maxZ = Math.ceil(maxZ);

    return { min: minZ, max: maxZ };
  }

  /**
   * Gets the intensity bounds.
   * Intensity values are normalized to 0-1 range during loading.
   */
  private _getIntensityBounds(): { min: number; max: number } {
    return { min: 0, max: 1 };
  }

  /**
   * Gets the appropriate data bounds based on the current color scheme.
   */
  private _getDataBoundsForCurrentScheme(): { min: number; max: number } {
    const colorScheme = this._state.colorScheme;
    if (typeof colorScheme !== 'string') {
      return (
        this._state.attributeDataBounds ?? this._state.computedColorBounds ?? { min: 0, max: 1 }
      );
    }
    if (colorScheme === 'intensity') {
      return this._getIntensityBounds();
    }
    return this._getElevationBounds();
  }

  /**
   * Builds the colormap selector dropdown.
   */
  private _buildColormapSelector(): HTMLElement {
    const group = document.createElement('div');
    group.className = 'lidar-colormap-group';
    this._colormapGroup = group;

    // Set initial visibility based on current color scheme
    group.style.display = isGradientColorScheme(this._state.colorScheme) ? 'block' : 'none';

    const label = document.createElement('label');
    label.className = 'lidar-control-label';
    label.textContent = 'Colormap';
    group.appendChild(label);

    // Select dropdown
    const select = document.createElement('select');
    select.className = 'lidar-colormap-select';

    for (const name of COLORMAP_NAMES) {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = COLORMAP_LABELS[name];
      select.appendChild(option);
    }
    select.value = this._state.colormap || 'viridis';
    this._colormapSelect = select;

    select.addEventListener('change', () => {
      const colormap = select.value as ColormapName;
      this._callbacks.onColormapChange(colormap);
    });

    group.appendChild(select);

    return group;
  }

  /**
   * Builds the colorbar component.
   */
  private _buildColorbar(): HTMLElement {
    const container = document.createElement('div');
    container.className = 'lidar-control-group';
    this._colorbarContainer = container;

    // Set initial visibility based on current color scheme
    container.style.display = this._showColorbar(this._state.colorScheme) ? 'block' : 'none';

    // Create the colorbar
    this._colorbar = new Colorbar({
      colormap: this._state.colormap || 'viridis',
      minValue: this._state.computedColorBounds?.min ?? 0,
      maxValue: this._state.computedColorBounds?.max ?? 100,
    });
    this._colorbar.setRamp(getCustomColorRamp(this._state.colorScheme));

    container.appendChild(this._colorbar.render());
    return container;
  }

  /**
   * Builds the color range control (replaces percentile checkbox).
   */
  private _buildColorRangeControl(): HTMLElement {
    const container = document.createElement('div');
    container.className = 'lidar-control-group';
    this._colorRangeContainer = container;

    // Set initial visibility based on current color scheme
    container.style.display = this._showColorRange(this._state.colorScheme) ? 'block' : 'none';

    // Get data bounds based on current color scheme
    const dataBounds = this._getDataBoundsForCurrentScheme();

    // Create the control
    this._colorRangeControl = new PercentileRangeControl({
      config: this._state.colorRange || {
        mode: 'percentile',
        percentileLow: 2,
        percentileHigh: 98,
      },
      dataBounds,
      computedBounds: this._state.computedColorBounds,
      onChange: (config) => {
        this._callbacks.onColorRangeChange(config);
      },
    });

    container.appendChild(this._colorRangeControl.render());
    return container;
  }

  /**
   * Whether to show the color range control: for gradient schemes, except a
   * custom attribute whose range isn't known, which absolute mode would need.
   */
  private _showColorRange(colorScheme: ColorScheme): boolean {
    return isGradientColorScheme(colorScheme) && this._hasKnownFilterBounds();
  }

  /**
   * Whether to show the colorbar: for gradient schemes, except a custom
   * attribute that no loaded point cloud has, which has no range to show.
   */
  private _showColorbar(colorScheme: ColorScheme): boolean {
    return (
      isGradientColorScheme(colorScheme) &&
      this._state.showColorbar &&
      (typeof colorScheme === 'string' || this._state.computedColorBounds !== undefined)
    );
  }

  /**
   * Updates the visibility of color-related controls based on color scheme.
   * Shows colormap/colorbar/range for gradient schemes (elevation, intensity
   * or a custom attribute). Shows classification legend for classification.
   */
  private _updatePercentileVisibility(colorScheme: ColorScheme): void {
    const showColorControls = isGradientColorScheme(colorScheme);

    // Show/hide colormap selector
    if (this._colormapGroup) {
      this._colormapGroup.style.display = showColorControls ? 'block' : 'none';
    }

    // Show/hide colorbar
    if (this._colorbarContainer) {
      this._colorbarContainer.style.display = this._showColorbar(colorScheme) ? 'block' : 'none';
    }

    // Show/hide color range control and update bounds for the new scheme
    if (this._colorRangeContainer) {
      this._colorRangeContainer.style.display = this._showColorRange(colorScheme)
        ? 'block'
        : 'none';
    }
    if (this._colorRangeControl && showColorControls) {
      // Update data bounds when switching between gradient domains
      const bounds = this._getDataBoundsForCurrentScheme();
      this._colorRangeControl.setDataBounds(bounds);
    }

    // Legacy percentile group (keep for backward compatibility)
    if (this._percentileGroup) {
      this._percentileGroup.style.display = 'none'; // Hide legacy control
    }

    this._updateClassLegend(colorScheme);
  }

  /**
   * Shows the class list for data that has classes. Its color swatches only
   * show while coloring by classification; switching to that opens the filters
   * section, as the list is then the legend.
   */
  private _updateClassLegend(colorScheme: ColorScheme): void {
    const isLegend = colorScheme === 'classification';
    if (this._classificationLegendContainer) {
      const hasClasses = (this._state.availableClassifications?.size ?? 0) > 0;
      this._classificationLegendContainer.style.display = isLegend || hasClasses ? 'block' : 'none';
      this._classificationLegendContainer.classList.toggle('lidar-classes-uncolored', !isLegend);
    }
    if (isLegend && !this._classesAreLegend) this._filtersSection?.setExpanded(true);
    this._classesAreLegend = isLegend;
  }

  /**
   * Builds the classification legend component.
   */
  private _buildClassificationLegend(): HTMLElement {
    const container = document.createElement('div');
    container.className = 'lidar-control-group';
    this._classificationLegendContainer = container;

    const title = document.createElement('div');
    title.className = 'lidar-control-label';
    title.textContent = 'Classes';
    container.appendChild(title);

    // Create the legend component
    this._classificationLegend = new ClassificationLegend({
      classifications: Array.from(this._state.availableClassifications || new Set()),
      hiddenClassifications: this._state.hiddenClassifications || new Set(),
      onToggle: (code, visible) => this._callbacks.onClassificationToggle(code, visible),
      onShowAll: () => this._callbacks.onClassificationShowAll(),
      onHideAll: () => this._callbacks.onClassificationHideAll(),
      styles: this._state.classificationStyles,
    });

    container.appendChild(this._classificationLegend.render());
    return container;
  }

  /**
   * Builds the pickable checkbox control.
   */
  private _buildPickableCheckbox(): HTMLElement {
    const group = document.createElement('div');
    group.className = 'lidar-control-group';

    const labelRow = document.createElement('div');
    labelRow.className = 'lidar-control-label-row';
    labelRow.style.cursor = 'pointer';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = 'lidar-pickable-checkbox';
    checkbox.checked = this._state.pickable ?? false;
    checkbox.style.marginRight = '6px';
    this._pickableCheckbox = checkbox;

    const label = document.createElement('label');
    label.className = 'lidar-control-label';
    label.htmlFor = 'lidar-pickable-checkbox';
    label.style.display = 'inline';
    label.style.cursor = 'pointer';
    label.textContent = 'Enable point picking';

    checkbox.addEventListener('change', () => {
      this._callbacks.onPickableChange(checkbox.checked);
    });

    labelRow.appendChild(checkbox);
    labelRow.appendChild(label);
    group.appendChild(labelRow);

    return group;
  }

  /**
   * Builds the loaded point clouds list.
   */
  private _buildPointCloudsList(): HTMLElement {
    const section = document.createElement('div');
    section.className = 'lidar-control-section lidar-pointclouds-section';

    const header = document.createElement('div');
    header.className = 'lidar-control-section-header';
    header.textContent = 'Loaded Point Clouds';
    section.appendChild(header);

    const list = document.createElement('div');
    list.className = 'lidar-pointclouds-list';
    this._pointCloudsList = list;
    section.appendChild(list);

    this._updatePointCloudsList();

    return section;
  }

  /**
   * Updates the point clouds list display.
   */
  private _updatePointCloudsList(): void {
    if (!this._pointCloudsList) return;

    this._pointCloudsList.innerHTML = '';

    if (this._state.pointClouds.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'lidar-pointclouds-empty';
      empty.textContent = 'No point clouds loaded';
      this._pointCloudsList.appendChild(empty);
      return;
    }

    for (const pc of this._state.pointClouds) {
      this._pointCloudsList.appendChild(this._buildPointCloudItem(pc));
    }
  }

  /**
   * Builds a single point cloud list item.
   */
  private _buildPointCloudItem(pc: PointCloudInfo): HTMLElement {
    const item = document.createElement('div');
    item.className = 'lidar-pointcloud-item';

    const info = document.createElement('div');
    info.className = 'lidar-pointcloud-info';

    const name = document.createElement('div');
    name.className = 'lidar-pointcloud-name';
    name.textContent = pc.name;
    name.title = pc.name;

    const details = document.createElement('div');
    details.className = 'lidar-pointcloud-details';
    details.textContent = pc.tileCount
      ? `${formatNumber(pc.tileCount)} tiles`
      : `${formatNumber(pc.pointCount)} points`;

    info.appendChild(name);
    info.appendChild(details);

    const actions = document.createElement('div');
    actions.className = 'lidar-pointcloud-actions';

    // Info button
    if (this._callbacks.onShowMetadata && !pc.tileCount) {
      const infoBtn = document.createElement('button');
      infoBtn.type = 'button';
      infoBtn.className = 'lidar-pointcloud-action info';
      infoBtn.textContent = 'Info';
      infoBtn.title = 'Show metadata';
      infoBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._callbacks.onShowMetadata!(pc.id);
      });
      actions.appendChild(infoBtn);
    }

    const zoomBtn = document.createElement('button');
    zoomBtn.type = 'button';
    zoomBtn.className = 'lidar-pointcloud-action';
    zoomBtn.textContent = 'Zoom';
    zoomBtn.title = 'Zoom to point cloud';
    zoomBtn.addEventListener('click', () => this._callbacks.onZoomTo(pc.id));

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'lidar-pointcloud-action remove';
    removeBtn.textContent = 'Remove';
    removeBtn.title = 'Remove point cloud';
    removeBtn.addEventListener('click', (e) => {
      e.stopPropagation(); // Prevent click-outside handler from collapsing panel
      this._callbacks.onUnload(pc.id);
    });

    actions.appendChild(zoomBtn);
    actions.appendChild(removeBtn);

    item.appendChild(info);
    item.appendChild(actions);

    return item;
  }

  /**
   * Builds the loading indicator.
   */
  private _buildLoadingIndicator(): HTMLElement {
    const loading = document.createElement('div');
    loading.className = 'lidar-loading';
    loading.innerHTML = `
      <div class="lidar-loading-spinner"></div>
      <div class="lidar-loading-text">Loading point cloud...</div>
      <div class="lidar-loading-progress">Preparing...</div>
      <div class="lidar-loading-bar">
        <div class="lidar-loading-bar-fill"></div>
      </div>
    `;
    this._loadingIndicator = loading;
    return loading;
  }

  /**
   * Builds the error message display.
   */
  private _buildErrorMessage(): HTMLElement {
    const error = document.createElement('div');
    error.className = 'lidar-error';
    error.style.display = 'none';
    this._errorMessage = error;
    return error;
  }

  /**
   * Builds the share URL button section if sharing is enabled.
   */
  private _buildShareSection(): HTMLElement | null {
    if (!this._callbacks.onShareUrl) return null;

    const section = document.createElement('div');
    section.className = 'lidar-control-section lidar-share-section';

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lidar-control-button lidar-share-button';
    button.textContent = 'Share URL';

    const status = document.createElement('div');
    status.className = 'lidar-share-status';
    status.setAttribute('aria-live', 'polite');

    button.addEventListener('click', async () => {
      try {
        const url = this._callbacks.onShareUrl?.();
        if (!url) {
          throw new Error('No share URL available');
        }
        await this._copyToClipboard(url);
        this._setShareStatus(status, 'Copied');
      } catch {
        this._setShareStatus(status, 'Copy failed');
      }
    });

    section.appendChild(button);
    section.appendChild(status);

    return section;
  }

  /**
   * Copies text to the clipboard, falling back to a hidden textarea for older browsers.
   */
  private async _copyToClipboard(text: string): Promise<void> {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }

    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    document.body.appendChild(textarea);
    textarea.select();

    const copied = document.execCommand('copy');
    textarea.remove();

    if (!copied) {
      throw new Error('Clipboard copy failed');
    }
  }

  /**
   * Shows short share button feedback.
   */
  private _setShareStatus(status: HTMLElement, message: string): void {
    status.textContent = message;
    if (this._shareFeedbackTimeout) {
      clearTimeout(this._shareFeedbackTimeout);
    }
    this._shareFeedbackTimeout = setTimeout(() => {
      status.textContent = '';
    }, 2000);
  }

  /**
   * Builds the cross-section section if callback is provided.
   *
   * @returns Cross-section section or null if not available
   */
  private _buildCrossSectionSection(): HTMLElement | null {
    if (!this._callbacks.onCrossSectionPanel) return null;

    const panel = this._callbacks.onCrossSectionPanel();
    if (!panel) return null;

    const { section, body } = this._buildCollapsibleSection('Cross-Section');
    section.classList.add('lidar-crosssection-section');
    body.appendChild(panel);
    return section;
  }

  /**
   * Builds a section whose header shows or hides its body.
   */
  private _buildCollapsibleSection(title: string, startExpanded = false): CollapsibleSection {
    const section = document.createElement('div');
    section.className = 'lidar-control-section';

    const header = document.createElement('div');
    header.className = 'lidar-control-section-header lidar-section-collapsible';
    header.setAttribute('role', 'button');
    header.tabIndex = 0;
    header.style.cursor = 'pointer';

    const toggle = document.createElement('span');
    toggle.className = 'lidar-section-toggle';
    toggle.setAttribute('aria-hidden', 'true');
    const titleElement = document.createElement('span');
    titleElement.textContent = title;
    header.append(toggle, titleElement);

    const body = document.createElement('div');
    body.className = 'lidar-section-body';

    const setExpanded = (expanded: boolean) => {
      body.style.display = expanded ? 'block' : 'none';
      toggle.textContent = expanded ? '▼' : '▶';
      header.setAttribute('aria-expanded', String(expanded));
    };
    setExpanded(startExpanded);
    const flip = () => setExpanded(body.style.display === 'none');
    header.addEventListener('click', flip);
    header.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      flip();
    });

    section.append(header, body);
    return { section, body, titleElement, setExpanded };
  }
}
