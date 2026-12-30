// Preserve classic FS.filesystems.MEMFS compatibility for Emscripten >= 6.0.13 (PR #27940)
// so downstream lazy VFS layers (e.g. TexysVfs) work alongside Module.MEMFS.
if (typeof FS !== 'undefined' && typeof MEMFS !== 'undefined') {
  FS.filesystems = FS.filesystems || {};
  if (!FS.filesystems.MEMFS) {
    FS.filesystems.MEMFS = MEMFS;
  }
}
