/* A streaming player's audio, cut into pieces Lima can decode on their own.
 *
 * YouTube, SoundCloud and most streaming players feed their sound to the
 * page's media element through Media Source Extensions: an init segment
 * (the codec and its settings), then media in byte chunks cut wherever the
 * network left off. LimaAudioPulseChild copies the chunks of an audio-only
 * SourceBuffer as the page appends them (never touching playback) and hands
 * them to a SegmentStream, which gives back each whole cluster (WebM) or
 * fragment (MP4) as a small file of its own, the init segment followed by
 * that piece, with where it starts in the song. `decodeAudioData` reads
 * those like any song file, so the notes can follow the song's own beats.
 *
 * Only headers are read: a few bytes at the start of each element or box,
 * then a jump by its size, so the page's own copy of the bytes (in its
 * compartment) is read without copying it out. Pure, so it's tested in Node.
 */

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const INFO = 0x1549a966;
const TRACKS = 0x1654ae6b;
const TIMECODE_SCALE = 0x2ad7b1;
const CLUSTER_TIMECODE = 0xe7;
// What can follow a cluster at the top of a segment: where an unknown-sized
// cluster (a live stream's) ends.
const TOP_LEVEL = new Set([CLUSTER, 0x1c53bb6b /* Cues */, 0x114d9b74 /* SeekHead */, INFO, TRACKS,
  0x1254c367 /* Tags */, 0x1043a770 /* Chapters */, 0x1941a469 /* Attachments */]);
// A Segment of unknown size: the init then works with any one cluster after it.
const UNKNOWN_SIZE = [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
// Pieces bigger than this aren't audio a player streams; give up on the stream.
const MAX_PIECE = 8 * 1024 * 1024;

/** The kind of stream an audio-only SourceBuffer's type takes, or null when
 * it isn't one Lima reads (video, or a codec with no container to cut). */
export function streamKind(type) {
  const text = String(type ?? "").trim().toLowerCase();
  if (!text.startsWith("audio/")) return null;
  if (text.startsWith("audio/webm")) return "webm";
  if (text.startsWith("audio/mp4")) return "mp4";
  return null;
}

/** An EBML variable-length integer at `at`: { length, value } (the value
 * keeps its marker bit when `id`), null while the bytes aren't there yet,
 * or { invalid: true }. A size of all ones is unknown (value -1). */
export function readVint(bytes, at, id = false) {
  if (at >= bytes.length) return null;
  const first = bytes[at];
  if (!first) return { invalid: true };
  let length = 1;
  while (!(first & (0x80 >> (length - 1)))) length++;
  if (at + length > bytes.length) return null;
  let value = id ? first : first & (0xff >> length);
  let ones = (first & (0xff >> length)) === (0xff >> length);
  for (let index = 1; index < length; index++) {
    const byte = bytes[at + index];
    value = value * 256 + byte;
    if (byte !== 0xff) ones = false;
  }
  if (!id && ones) value = -1;
  return { length, value };
}

function readUint(bytes, at, length) {
  let value = 0;
  for (let index = 0; index < length; index++) value = value * 256 + bytes[at + index];
  return value;
}

function boxType(bytes, at) {
  return String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
}

/** An MP4 box header at `at`: { type, header, size } or null while it isn't all there. */
function readBox(bytes, at, end = bytes.length) {
  if (at + 8 > end) return null;
  let size = readUint(bytes, at, 4);
  let header = 8;
  if (size === 1) {
    if (at + 16 > end) return null;
    size = readUint(bytes, at + 8, 8);
    header = 16;
  }
  return { type: boxType(bytes, at), header, size };
}

/** The children of an MP4 box (or the whole range) as [{ type, at, header, size }]. */
function boxes(bytes, start, end) {
  const found = [];
  for (let at = start; at < end;) {
    const box = readBox(bytes, at, end);
    if (!box || box.size < box.header || at + box.size > end) break;
    found.push({ ...box, at });
    at += box.size;
  }
  return found;
}

function child(bytes, parent, type) {
  return boxes(bytes, parent.at + parent.header, parent.at + parent.size).find(box => box.type === type) ?? null;
}

/** The audio track's timescale (units a second) from an init segment's moov. */
export function mp4Timescale(bytes, moov) {
  for (const trak of boxes(bytes, moov.at + moov.header, moov.at + moov.size).filter(box => box.type === "trak")) {
    const mdia = child(bytes, trak, "mdia");
    const mdhd = mdia && child(bytes, mdia, "mdhd");
    if (!mdhd) continue;
    const body = mdhd.at + mdhd.header;
    const version = bytes[body];
    const scale = readUint(bytes, body + (version === 1 ? 20 : 12), 4);
    if (scale > 0) return scale;
  }
  return null;
}

/** Where a fragment starts, in its track's units, from moof → traf → tfdt. */
export function mp4FragmentTime(bytes, moof) {
  const traf = child(bytes, moof, "traf");
  const tfdt = traf && child(bytes, traf, "tfdt");
  if (!tfdt) return null;
  const body = tfdt.at + tfdt.header;
  return bytes[body] === 1 ? readUint(bytes, body + 4, 8) : readUint(bytes, body + 4, 4);
}

/**
 * Feed it the chunks a page appends to one audio SourceBuffer; it returns the
 * whole pieces they complete, each { bytes, time }: `bytes` a file of the
 * init segment followed by one piece, `time` where the piece starts (seconds,
 * before the SourceBuffer's timestampOffset), or null if it doesn't say.
 *
 * `make(length)` allocates the byte arrays it returns and keeps (the page's
 * own Uint8Array, so copies stay in its compartment); `bytes` given to push
 * may be any Uint8Array-like with `length`, indexes and `subarray`.
 */
export class SegmentStream {
  constructor(kind, make = length => new Uint8Array(length)) {
    this.kind = kind;
    this.make = make;
    this.init = null;
    this.scale = kind === "webm" ? 1e6 : null; // WebM: ns a tick; MP4: units a second
    this.pending = null;
    this.failed = false;
  }

  /** A new start (the page's abort(), a seek): what's half read is dropped,
   * the init segment kept. */
  reset() { this.pending = null; }

  join(parts) {
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const out = this.make(total);
    let at = 0;
    for (const part of parts) {
      if (Array.isArray(part)) for (const byte of part) out[at++] = byte;
      else { out.set(part, at); at += part.length; }
    }
    return out;
  }

  push(chunk) {
    if (this.failed || !chunk?.length) return [];
    this.pending = this.pending?.length ? this.join([this.pending, chunk]) : this.join([chunk]);
    const pieces = [];
    try {
      const used = this.kind === "webm" ? this.webm(pieces) : this.mp4(pieces);
      if (used > 0) this.pending = used >= this.pending.length ? null : this.pending.subarray(used);
      if (this.pending && this.pending.length > MAX_PIECE) this.failed = true;
    } catch (error) {
      this.failed = true;
      throw error;
    }
    return pieces;
  }

  /** WebM: the EBML header and segment's Info and Tracks are the init; each
   * Cluster is a piece, at its Timecode. Returns the bytes used. */
  webm(pieces) {
    const bytes = this.pending;
    let at = 0;
    for (;;) {
      const id = readVint(bytes, at, true);
      if (!id) return at;
      const size = readVint(bytes, at + id.length);
      if (!size) return at;
      if (id.invalid || size.invalid) { this.failed = true; return bytes.length; }
      const header = id.length + size.length;
      if (id.value === EBML) {
        if (size.value < 0 || at + header + size.value > bytes.length) return at;
        this.ebml = this.join([bytes.subarray(at, at + header + size.value)]);
        this.initParts = [];
        at += header + size.value;
        continue;
      }
      if (id.value === SEGMENT) {
        // Into the segment: its children follow at this level.
        at += header;
        continue;
      }
      if (id.value === CLUSTER) {
        if (!this.ebml) { this.failed = true; return bytes.length; }
        let end;
        if (size.value >= 0) {
          end = at + header + size.value;
          if (end > bytes.length) return at;
        } else {
          end = this.clusterEnd(bytes, at + header);
          if (end == null) return at;
        }
        if (!this.init) this.init = this.join([this.ebml, [0x18, 0x53, 0x80, 0x67], UNKNOWN_SIZE, ...this.initParts]);
        const timecode = this.timecode(bytes, at + header, end);
        pieces.push({
          bytes: this.join([this.init, bytes.subarray(at, end)]),
          time: timecode == null ? null : timecode * this.scale / 1e9,
        });
        at = end;
        continue;
      }
      if (size.value < 0) { this.failed = true; return bytes.length; }
      const end = at + header + size.value;
      if (end > bytes.length) return at;
      if (id.value === INFO || id.value === TRACKS) {
        // A new Info or Tracks (the player re-sent its init) starts the init over.
        if (this.init) { this.init = null; this.initParts = []; }
        this.initParts.push(this.join([bytes.subarray(at, end)]));
        if (id.value === INFO) this.readScale(bytes, at + header, end);
      }
      at = end;
    }
  }

  readScale(bytes, start, end) {
    for (let at = start; at < end;) {
      const id = readVint(bytes, at, true);
      const size = id && readVint(bytes, at + id.length);
      if (!size || size.value < 0) return;
      const body = at + id.length + size.length;
      if (id.value === TIMECODE_SCALE) this.scale = readUint(bytes, body, size.value) || 1e6;
      at = body + size.value;
    }
  }

  /** A cluster's Timecode (in TimecodeScale ticks), its first child. */
  timecode(bytes, start, end) {
    for (let at = start; at < end;) {
      const id = readVint(bytes, at, true);
      const size = id && readVint(bytes, at + id.length);
      if (!size || size.value < 0) return null;
      const body = at + id.length + size.length;
      if (id.value === CLUSTER_TIMECODE) return readUint(bytes, body, size.value);
      at = body + size.value;
    }
    return null;
  }

  /** Where a cluster of unknown size ends: at the next top-level element. */
  clusterEnd(bytes, start) {
    for (let at = start; at < bytes.length;) {
      const id = readVint(bytes, at, true);
      if (!id || id.invalid) return null;
      if (TOP_LEVEL.has(id.value)) return at;
      const size = readVint(bytes, at + id.length);
      if (!size || size.invalid || size.value < 0) return null;
      at += id.length + size.length + size.value;
    }
    return null;
  }

  /** MP4: ftyp and moov are the init; each moof with its mdat is a piece, at
   * its tfdt. Returns the bytes used. */
  mp4(pieces) {
    const bytes = this.pending;
    let at = 0;
    for (;;) {
      const box = readBox(bytes, at);
      if (!box) return at;
      if (box.size < box.header) { this.failed = true; return bytes.length; }
      if (at + box.size > bytes.length) return at;
      const whole = { ...box, at };
      if (box.type === "ftyp") {
        this.ftyp = this.join([bytes.subarray(at, at + box.size)]);
      } else if (box.type === "moov") {
        this.init = this.join([this.ftyp ?? [], bytes.subarray(at, at + box.size)]);
        this.scale = mp4Timescale(bytes, whole);
      } else if (box.type === "moof") {
        // The fragment is the moof and the mdat right after it.
        const next = readBox(bytes, at + box.size);
        if (!next || at + box.size + next.size > bytes.length) return at;
        if (next.type !== "mdat") { at += box.size; continue; }
        if (!this.init) { this.failed = true; return bytes.length; }
        const units = mp4FragmentTime(bytes, whole);
        pieces.push({
          bytes: this.join([this.init, bytes.subarray(at, at + box.size + next.size)]),
          time: units == null || !this.scale ? null : units / this.scale,
        });
        at += box.size + next.size;
        continue;
      }
      // styp, sidx, emsg, prft and the rest: not needed to decode.
      at += box.size;
    }
  }
}
