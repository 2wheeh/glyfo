---
'glyfo': patch
---

Reused a single lazy `Font.Session` per source font with bounded concurrency in `glyfo/vite`, enabled disk caching in `Font.Session.subset`, and excluded `excludedByFaceRangeCount` from cache keys so unrelated characters outside a face's `unicodeRange` no longer invalidate cached subsets.
