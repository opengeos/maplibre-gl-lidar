import { Las } from 'copc';

/** Byte offsets of the version and point format in a LAS header */
const MAJOR_VERSION_OFFSET = 24;
const MINOR_VERSION_OFFSET = 25;
const POINT_FORMAT_OFFSET = 104;

/** The highest point format that LAS 1.4 defines */
const MAX_POINT_FORMAT = 10;

/** Length of the header bytes that copc.js requires */
export const HEADER_BYTES = 375;

/** Byte offset of the classification in point formats 0 to 5 */
const LEGACY_CLASSIFICATION_OFFSET = 15;

/** Dimensions that copc.js reads from the classification byte's flag bits */
const CLASSIFICATION_FLAGS = new Set(['Synthetic', 'KeyPoint', 'Withheld', 'Overlap']);

/** Size of the wave packet fields, which follow the other standard fields of a point */
const WAVE_PACKET_LENGTH = 29;

/**
 * Point formats with wave packets, mapped to the format that has the same fields
 * without them.
 */
const WAVEFORM_BASE_FORMATS: Record<number, number> = { 4: 1, 5: 3, 9: 6, 10: 8 };

/**
 * Relabels a LAS 1.0, 1.1 or 1.3 file as 1.2, since copc.js rejects those versions.
 * The header fields that a 1.2 reader uses, the VLRs and the point formats have the
 * same layout in all four versions, except for the flag bits that LAS 1.1 added to
 * the classification byte (see {@link ReadableLasHeader.plainClassification}).
 *
 * @param file - The file's bytes, or at least its header. Not modified.
 * @returns A relabeled copy, or the same array if the version needs no change
 */
export function toSupportedLasVersion(file: Uint8Array): Uint8Array {
  const isLegacy = file[MAJOR_VERSION_OFFSET] === 1 && [0, 1, 3].includes(file[MINOR_VERSION_OFFSET]);
  if (!isLegacy) return file;
  const copy = file.slice();
  copy[MINOR_VERSION_OFFSET] = 2;
  return copy;
}

/**
 * Whether copc.js and laz-perf can decode a LAZ file. laz-perf can't decompress point
 * formats with wave packets.
 *
 * @param bytes - The LAZ file's bytes
 */
export function canDecodeWithCopc(bytes: Uint8Array): boolean {
  // The high bits of the point format mark compression
  const pointFormat = bytes[POINT_FORMAT_OFFSET] & 0x3f;
  return (
    bytes[MAJOR_VERSION_OFFSET] === 1 &&
    bytes[MINOR_VERSION_OFFSET] <= 4 &&
    pointFormat <= MAX_POINT_FORMAT &&
    !(pointFormat in WAVEFORM_BASE_FORMATS)
  );
}

/** A LAS header that copc.js can read points with */
export interface ReadableLasHeader {
  header: Las.Header;
  /**
   * Definitions to put before the file's own Extra Bytes, to skip point fields that
   * copc.js does not know
   */
  skippedFields: Las.ExtraBytes[];
  /** Whether the whole classification byte is the class, as in LAS 1.0, with no flag bits */
  plainClassification: boolean;
}

/**
 * Parses the header of any LAS 1.0 to 1.4 file for reading its points with copc.js.
 * Point formats with wave packets are described as the matching format without them.
 *
 * @param file - The file's bytes
 * @returns The header, and the point fields to skip
 */
export function parseLasHeader(file: Uint8Array): ReadableLasHeader {
  const header = Las.Header.parse(toSupportedLasVersion(file.subarray(0, HEADER_BYTES)));
  const plainClassification = file[MINOR_VERSION_OFFSET] === 0;
  const baseFormat = WAVEFORM_BASE_FORMATS[header.pointDataRecordFormat];
  if (baseFormat === undefined) return { header, skippedFields: [], plainClassification };
  return {
    header: { ...header, pointDataRecordFormat: baseFormat },
    // copc.js skips over Extra Bytes that have no type
    skippedFields: [{ name: '', description: 'Wave packet', length: WAVE_PACKET_LENGTH }],
    plainClassification,
  };
}

/**
 * Keeps class 12 (overlap) in point formats 0 to 5, which copc.js reads as class 0 with an
 * Overlap dimension set.
 *
 * @param view - A view from {@link createLasView}
 * @param pointData - The view's points, uncompressed
 * @param lasHeader - The parsed header
 * @returns The view, with class 12 kept
 */
export function keepOverlapClass(
  view: ReturnType<typeof Las.View.create>,
  pointData: Uint8Array,
  { header, plainClassification }: ReadableLasHeader
): ReturnType<typeof Las.View.create> {
  if (plainClassification || header.pointDataRecordFormat > 5) return view;
  const getClass = (i: number) =>
    pointData[i * header.pointDataRecordLength + LEGACY_CLASSIFICATION_OFFSET] & 0x1f;
  return {
    ...view,
    getter: (name) => (name === 'Classification' ? getClass : view.getter(name)),
  };
}

/**
 * Creates a view of a LAS file's decompressed points, from a header that
 * {@link parseLasHeader} read.
 *
 * @param pointData - The points, uncompressed
 * @param lasHeader - The parsed header
 * @param extraBytes - The file's own Extra Bytes definitions
 * @returns The view
 */
export function createLasView(
  pointData: Uint8Array,
  { header, skippedFields, plainClassification }: ReadableLasHeader,
  extraBytes: Las.ExtraBytes[]
): ReturnType<typeof Las.View.create> {
  const view = Las.View.create(pointData, header, [...skippedFields, ...extraBytes]);
  if (!plainClassification) return view;

  // Skip flags read from a byte that has none, but keep stored attributes with those names
  const dimensions = Object.fromEntries(
    Object.entries(view.dimensions).filter(
      ([name]) => !CLASSIFICATION_FLAGS.has(name) || extraBytes.some((eb) => eb.name === name)
    )
  );
  const getClass = (i: number) =>
    pointData[i * header.pointDataRecordLength + LEGACY_CLASSIFICATION_OFFSET];
  return {
    ...view,
    dimensions,
    getter: (name) => (name === 'Classification' ? getClass : view.getter(name)),
  };
}
