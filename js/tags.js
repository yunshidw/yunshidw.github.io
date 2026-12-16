/**
 * Minimal, dependency-free metadata writers for MP3 (ID3v2.3) and FLAC
 * (Vorbis Comment + PICTURE). Only the metadata blocks are rebuilt; audio
 * frames are copied byte-for-byte.
 */

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8')

export function toUint8(input) {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  return new Uint8Array(input)
}

function concatBytes(parts) {
  let total = 0
  for (const part of parts) total += part.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function ascii(text) {
  return encoder.encode(String(text))
}

function utf16leWithBom(text) {
  const value = String(text ?? '')
  const out = new Uint8Array(2 + value.length * 2)
  out[0] = 0xff
  out[1] = 0xfe
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    out[2 + i * 2] = code & 0xff
    out[3 + i * 2] = code >> 8
  }
  return out
}

function synchsafe(value) {
  const n = value & 0x0fffffff
  return [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]
}

function readSynchsafe(bytes, offset) {
  return (
    ((bytes[offset] & 0x7f) << 21) |
    ((bytes[offset + 1] & 0x7f) << 14) |
    ((bytes[offset + 2] & 0x7f) << 7) |
    (bytes[offset + 3] & 0x7f)
  )
}

// ---------------------------------------------------------------------------
// MP3 / ID3v2.3
// ---------------------------------------------------------------------------

function id3TextFrame(id, text) {
  if (text === undefined || text === null || text === '') return null
  const body = concatBytes([new Uint8Array([0x01]), utf16leWithBom(text)])
  const header = new Uint8Array(10)
  header.set(ascii(id).subarray(0, 4), 0)
  new DataView(header.buffer).setUint32(4, body.length, false)
  return concatBytes([header, body])
}

function id3UsltFrame(lyrics) {
  if (!lyrics) return null
  // encoding=1 (UTF-16 with BOM), language='chi', empty descriptor (BOM +
  // terminator), text. A bare 00 00 descriptor makes some parsers look for a
  // BOM and reject the whole frame.
  const body = concatBytes([
    new Uint8Array([0x01]),
    ascii('chi'),
    new Uint8Array([0xff, 0xfe, 0x00, 0x00]),
    utf16leWithBom(lyrics),
  ])
  const header = new Uint8Array(10)
  header.set(ascii('USLT'), 0)
  new DataView(header.buffer).setUint32(4, body.length, false)
  return concatBytes([header, body])
}

function id3ApicFrame(cover) {
  if (!cover?.bytes?.length) return null
  const mime = ascii(cover.mime || 'image/jpeg')
  const body = concatBytes([
    new Uint8Array([0x00]), // ISO-8859-1 description
    mime,
    new Uint8Array([0x00, 0x03, 0x00]), // NUL, front cover, empty description + NUL
    toUint8(cover.bytes),
  ])
  const header = new Uint8Array(10)
  header.set(ascii('APIC'), 0)
  new DataView(header.buffer).setUint32(4, body.length, false)
  return concatBytes([header, body])
}

export function skipId3v2(bytes) {
  if (bytes.length < 10) return 0
  if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return 0
  const size = readSynchsafe(bytes, 6)
  const footer = bytes[5] & 0x10 ? 10 : 0
  return Math.min(bytes.length, 10 + size + footer)
}

export function buildId3Tag({ song, lyrics = '', cover = null }) {
  const frames = []
  const add = (frame) => {
    if (frame) frames.push(frame)
  }
  add(id3TextFrame('TIT2', song.name))
  add(id3TextFrame('TPE1', song.artistNames))
  add(id3TextFrame('TALB', song.album?.name || ''))
  add(id3TextFrame('TPE2', song.artistNames))
  if (song.publishTime) {
    add(id3TextFrame('TYER', String(new Date(Number(song.publishTime) + 8 * 60 * 60 * 1000).getUTCFullYear())))
  }
  if (song.trackNo) add(id3TextFrame('TRCK', String(song.trackNo)))
  if (song.disc) add(id3TextFrame('TPOS', String(song.disc)))
  add(id3UsltFrame(lyrics))
  add(id3ApicFrame(cover))

  // Remove accidental empty/placeholder text frames from above.
  const valid = frames.filter((frame) => frame && frame.length > 10)
  const payload = concatBytes(valid)
  const header = new Uint8Array(10)
  header.set(ascii('ID3'), 0)
  header[3] = 3 // ID3v2.3
  header[4] = 0
  header[5] = 0
  header.set(synchsafe(payload.length), 6)
  return concatBytes([header, payload])
}

function embedMp3(bytes, meta) {
  const audioStart = skipId3v2(bytes)
  const audio = bytes.subarray(audioStart)
  const tag = buildId3Tag(meta)
  return concatBytes([tag, audio])
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

function imageDimensions(bytes) {
  const b = toUint8(bytes)
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
    return { width: view.getUint32(16, false), height: view.getUint32(20, false) }
  }
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) }
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < b.length) {
      if (b[offset] !== 0xff) {
        offset += 1
        continue
      }
      const marker = b[offset + 1]
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2
        continue
      }
      if (marker === 0xda || marker === 0xd9) break
      const length = (b[offset + 2] << 8) | b[offset + 3]
      if (length < 2) break
      const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
      if (isSof) {
        return { height: (b[offset + 5] << 8) | b[offset + 6], width: (b[offset + 7] << 8) | b[offset + 8] }
      }
      offset += 2 + length
    }
  }
  return { width: 0, height: 0 }
}

// ---------------------------------------------------------------------------
// FLAC metadata blocks
// ---------------------------------------------------------------------------

const BLOCK_STREAMINFO = 0
const BLOCK_VORBIS_COMMENT = 4
const BLOCK_PICTURE = 6

function parseFlacBlocks(bytes) {
  if (bytes.length < 8) throw new Error('FLAC 文件过短')
  let start = 0
  // Extremely rare, but some taggers prepend ID3v2 to FLAC files.
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) start = skipId3v2(bytes)
  if (bytes[start] !== 0x66 || bytes[start + 1] !== 0x4c || bytes[start + 2] !== 0x61 || bytes[start + 3] !== 0x43) {
    throw new Error('不是有效的 FLAC 文件')
  }
  let pos = start + 4
  const blocks = []
  let last = false
  let guard = 0
  while (!last) {
    if (pos + 4 > bytes.length) throw new Error('FLAC 元数据不完整')
    const header = bytes[pos]
    last = Boolean(header & 0x80)
    const type = header & 0x7f
    const length = (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]
    const dataStart = pos + 4
    const dataEnd = dataStart + length
    if (dataEnd > bytes.length) throw new Error('FLAC 元数据长度异常')
    blocks.push({ type, data: bytes.subarray(dataStart, dataEnd) })
    pos = dataEnd
    guard += 1
    if (guard > 128) throw new Error('FLAC 元数据块过多')
  }
  return { blocks, audioStart: pos }
}

function readU32LE(bytes, offset) {
  return (
    (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
  )
}

function writeU32LE(value) {
  const n = Number(value) >>> 0
  return new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff])
}

function writeU32BE(value) {
  const n = Number(value) >>> 0
  return new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff])
}

function parseVorbisComment(data) {
  try {
    let pos = 0
    const vendorLength = readU32LE(data, pos)
    pos += 4
    const vendor = decoder.decode(data.subarray(pos, pos + vendorLength))
    pos += vendorLength
    const count = readU32LE(data, pos)
    pos += 4
    const comments = []
    for (let i = 0; i < count && i < 100000; i += 1) {
      const length = readU32LE(data, pos)
      pos += 4
      if (pos + length > data.length) break
      const text = decoder.decode(data.subarray(pos, pos + length))
      pos += length
      const eq = text.indexOf('=')
      if (eq > 0) comments.push([text.slice(0, eq), text.slice(eq + 1)])
      else if (text) comments.push(['', text])
    }
    return { vendor, comments }
  } catch {
    return { vendor: '', comments: [] }
  }
}

function buildVorbisCommentBlock(comments, vendor = 'Yunshi PWA') {
  const parts = []
  const vendorBytes = encoder.encode(vendor)
  parts.push(writeU32LE(vendorBytes.length), vendorBytes, writeU32LE(comments.length))
  for (const [key, value] of comments) {
    const entry = encoder.encode(`${key}=${value}`)
    parts.push(writeU32LE(entry.length), entry)
  }
  return concatBytes(parts)
}

function buildPictureBlock(cover) {
  if (!cover?.bytes?.length) return null
  const data = toUint8(cover.bytes)
  const mime = encoder.encode(cover.mime || 'image/jpeg')
  const dimensions = imageDimensions(data)
  return concatBytes([
    writeU32BE(3), // front cover (PICTURE fields are big-endian)
    writeU32BE(mime.length),
    mime,
    writeU32BE(0), // empty description
    writeU32BE(dimensions.width),
    writeU32BE(dimensions.height),
    writeU32BE(24), // colour depth
    writeU32BE(0), // indexed colours
    writeU32BE(data.length),
    data,
  ])
}

function embedFlac(bytes, meta) {
  const { song, lyrics = '', cover = null } = meta
  const { blocks, audioStart } = parseFlacBlocks(bytes)
  const streamInfo = blocks.find((block) => block.type === BLOCK_STREAMINFO)
  if (!streamInfo) throw new Error('FLAC 缺少 STREAMINFO')

  const existingCommentBlock = blocks.find((block) => block.type === BLOCK_VORBIS_COMMENT)
  const existing = existingCommentBlock ? parseVorbisComment(existingCommentBlock.data) : { vendor: '', comments: [] }
  const overridden = new Set([
    'TITLE',
    'ARTIST',
    'ALBUM',
    'ALBUMARTIST',
    'TRACKNUMBER',
    'TRACKTOTAL',
    'DISCNUMBER',
    'DISCTOTAL',
    'DATE',
    'GENRE',
    'LYRICS',
    'UNSYNCEDLYRICS',
    'COMMENT',
    'ENCODER',
  ])
  const preserved = existing.comments.filter(([key]) => !overridden.has(String(key).toUpperCase()))
  const ours = [['TITLE', song.name]]
  for (const artist of song.artists || []) {
    if (artist?.name) ours.push(['ARTIST', artist.name])
  }
  if (!song.artists?.length) ours.push(['ARTIST', song.artistNames])
  if (song.album?.name) ours.push(['ALBUM', song.album.name])
  ours.push(['ALBUMARTIST', song.artistNames])
  if (song.trackNo) ours.push(['TRACKNUMBER', String(song.trackNo)])
  if (song.disc) ours.push(['DISCNUMBER', String(song.disc)])
  const date = song.publishTime ? new Date(song.publishTime) : null
  if (date && !Number.isNaN(date.getTime())) {
    // NetEase timestamps are Beijing-midnight values; format the calendar date
    // in UTC+8 so the tag stays correct regardless of the browser's timezone.
    const beijingDate = new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
    ours.push(['DATE', beijingDate])
  }
  if (song.album?.genre) ours.push(['GENRE', String(song.album.genre)])
  if (lyrics) ours.push(['LYRICS', lyrics])
  ours.push(['COMMENT', 'Downloaded with Yunshi PWA'])
  ours.push(['ENCODER', 'Yunshi PWA'])
  const entries = [...ours, ...preserved]
  const commentBlock = buildVorbisCommentBlock(entries, existing.vendor || 'Yunshi PWA')

  const rest = blocks.filter(
    (block) =>
      block.type !== BLOCK_STREAMINFO &&
      block.type !== BLOCK_VORBIS_COMMENT &&
      (cover ? block.type !== BLOCK_PICTURE : true),
  )
  const newBlocks = [
    { type: BLOCK_STREAMINFO, data: streamInfo.data },
    { type: BLOCK_VORBIS_COMMENT, data: commentBlock },
  ]
  if (cover) {
    const picture = buildPictureBlock(cover)
    if (picture) newBlocks.push({ type: BLOCK_PICTURE, data: picture })
  }
  newBlocks.push(...rest)

  const parts = [new Uint8Array([0x66, 0x4c, 0x61, 0x43])]
  for (let i = 0; i < newBlocks.length; i += 1) {
    const block = newBlocks[i]
    const length = block.data.length
    if (length > 0xffffff) throw new Error('FLAC 元数据块过大')
    const header = new Uint8Array([
      (i === newBlocks.length - 1 ? 0x80 : 0) | (block.type & 0x7f),
      (length >> 16) & 0xff,
      (length >> 8) & 0xff,
      length & 0xff,
    ])
    parts.push(header, block.data)
  }
  parts.push(bytes.subarray(audioStart))
  return concatBytes(parts)
}

/**
 * Embed title/artist/album/cover/lyrics into a downloaded buffer.
 * @param {ArrayBuffer|Uint8Array} input
 * @param {{format: string, song: object, lyrics?: string, cover?: {bytes: Uint8Array, mime: string}|null}} meta
 */
export function embedAudioMetadata(input, meta) {
  const bytes = toUint8(input)
  const format = String(meta?.format || '').toLowerCase()
  if (format === 'mp3') {
    return { buffer: embedMp3(bytes, { lyrics: meta.lyrics || '', cover: meta.cover || null, song: meta.song }), embedded: true, format }
  }
  if (format === 'flac') {
    return { buffer: embedFlac(bytes, { lyrics: meta.lyrics || '', cover: meta.cover || null, song: meta.song }), embedded: true, format }
  }
  return { buffer: bytes, embedded: false, format }
}

/** Exported for tests. */
export function parseFlacForTests(input) {
  return parseFlacBlocks(toUint8(input))
}

export { imageDimensions, parseVorbisComment }
