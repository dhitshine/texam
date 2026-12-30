/**
 * Faithful minimal port of texys's TexysVfs.patchForLazyLoading() used to verify
 * TeXam preserves every Emscripten classic MEMFS internal hook required for lazy
 * byte-range bundle mounting.
 */
import { ensureDir } from './engine-loader.mjs';

export function patchMemfsForLazyLoading(emFs, resolveRange) {
  const memfs = emFs.filesystems.MEMFS;
  const stats = { lazyReadCount: 0, mmapReadCount: 0 };

  const resolveNode = (node) => {
    const contents = node.contents;
    if (!contents || ArrayBuffer.isView(contents) || Array.isArray(contents)) return;
    if (contents.__texys_lazy__ === true) {
      const resolved = resolveRange(contents);
      node.contents = resolved;
      node.usedBytes = resolved.length;
      stats.lazyReadCount += 1;
    }
  };

  const lazyRead = (stream, buffer, offset, length, position) => {
    resolveNode(stream.node);
    const contents = stream.node.contents;
    if (!contents || position >= stream.node.usedBytes) return 0;
    const size = Math.min(stream.node.usedBytes - position, length);
    if (ArrayBuffer.isView(contents)) {
      const view = new Uint8Array(contents.buffer, contents.byteOffset, contents.byteLength);
      buffer.set(view.subarray(position, position + size), offset);
      return size;
    }
    if (Array.isArray(contents)) {
      for (let i = 0; i < size; i += 1) buffer[offset + i] = contents[position + i];
      return size;
    }
    return 0;
  };

  memfs.stream_ops.read = lazyRead;
  if (memfs.ops_table?.file?.stream) {
    memfs.ops_table.file.stream.read = lazyRead;
  }

  const origMmap = memfs.stream_ops.mmap;
  if (typeof origMmap === 'function') {
    const lazyMmap = function (stream, length, position, prot, flags) {
      resolveNode(stream.node);
      stats.mmapReadCount += 1;
      return origMmap.call(this, stream, length, position, prot, flags);
    };
    memfs.stream_ops.mmap = lazyMmap;
    if (memfs.ops_table?.file?.stream) {
      memfs.ops_table.file.stream.mmap = lazyMmap;
    }
  }

  return stats;
}

export function mountLazyFile(emFs, filePath, bundleName, start, end) {
  const slash = filePath.lastIndexOf('/');
  const dirPath = slash > 0 ? filePath.slice(0, slash) : '/';
  const fileName = filePath.slice(slash + 1);
  ensureDir(emFs, dirPath);
  const parentNode = emFs.lookupPath(dirPath).node;
  const node = emFs.filesystems.MEMFS.createNode(parentNode, fileName, 33206, 0);
  node.contents = {
    __texys_lazy__: true,
    bundleName,
    start,
    end,
    length: end - start,
    byteLength: end - start,
  };
  node.usedBytes = end - start;
}
