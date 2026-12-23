import { Las } from 'copc';

/** Byte offset of the minor version in a LAS header */
const MINOR_VERSION_OFFSET = 25;

/** Length of the header bytes that copc.js requires */
const HEADER_BYTES = 375;

/** Byte offset of the classification in point formats 0 to 5 */
export const LEGACY_CLASSIFICATION_OFFSET = 15;

/** Dimensions that copc.js reads from the classification byte's flag bits */
export const CLASSIFICATION_FLAGS = new Set(['Synthetic', 'KeyPoint', 'Withheld', 'Overlap']);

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
  const isLegacy = file[24] === 1 && [0, 1, 3].includes(file[MINOR_VERSION_OFFSET]);
  if (!isLegacy) return file;
  const copy = file.slice();
  copy[MINOR_VERSION_OFFSET] = 2;
  return copy;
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
