import assert from 'node:assert/strict'
import { gunzipSync } from 'node:zlib'
import zopfli from '@gfx/zopfli'

// Preserve the tar produced by npm, including file modes, licenses and native bytes.
export async function recompress(archive, { sdk = false } = {}) {
  const tar = gunzipSync(archive)
  // The SDK alternates between source text and three different machine
  // code sections. More block boundaries allow separate Huffman tables.
  // Pay this cost only when packing the SDK, never during an app build.
  const options = sdk ? { numiterations:10, blocksplittingmax:64 } : { numiterations:3 }
  const gzip = await zopfli.gzipAsync(tar, options)
  assert(tar.equals(gunzipSync(gzip)), 'Package contents changed during compression')
  return gzip
}
