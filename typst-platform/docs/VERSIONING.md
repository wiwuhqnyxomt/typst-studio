# Typst Platform — Version History & Comparison Architecture

This document describes the design, comparison semantics, and performance optimizations of the version history engine in `typst-platform`.

## 1. Comparison Semantics

### Single Mode vs Range Mode
The version history panel operates under two distinct comparison modes:

1. **Single Version Mode (Default)**:
   - When a user selects a version card $V$, it represents the **changes introduced in version $V$**.
   - The comparison compares the selected version (`toVid = V`) against the version captured immediately before it (`fromVid = V_{prev}`).
   - If $V$ is the initial project creation capture (no earlier version exists), `fromVid` is `null`, and all files present in $V$ are considered newly added (`New in this version.`).
   - Clicking a version card always resets into single mode and targets the selected version and its predecessor.

2. **Range Mode**:
   - When a user clicks **Compare** on a version card, that card is selected as the range target (`targetVid`).
   - The comparison compares the earlier version endpoint (`fromVid`) to the later version endpoint (`toVid`).
   - Diffs display lines added or removed across the entire range between the two versions. Clicking the selected target again toggles back to single mode.

### Changed File Targeting & Diffs
- Files in the file list are tagged with change markers (`new`, `edited`, `deleted`, `none`) by comparing `fromBody` and `toBody`.
- When switching versions, the editor automatically targets the first changed file (`mark !== 'none'`) so the user immediately sees the relevant diff rather than landing on an unchanged file.
- Unchanged files display `"No changes in this version."` (or `"No changes in this range."` in range mode) rather than showing a misleading empty diff.

---

## 2. Performance Architecture

### Delivering (HTTP Caching & ETags)
- **`GET /history`**: Checks SQLite metadata (`count(*)`, `max(created)`, `max(rowid)`, label length total, sum of auto) to compute an ETag. If unchanged, the server returns `304 Not Modified` immediately, avoiding database row fetching and JSON serialization during polling.
- **`GET /history/:vid`**: Version bodies are immutable once captured. The server issues an ETag based on version ID and label hash, returning `304 Not Modified` on cache hits.
- **`GET /history/authorship/:fid/:vid`**: Generates `auth-<vid>-<fid>` ETags with `304 Not Modified` support for author color spans.

### Loading (Precomputations & Parallel Retrieval)
- **Precomputed Modified Files**: `listVersions()` in `history.mjs` inspects adjacent versions' manifests and snapshot hashes in memory ($O(\text{files})$ string comparisons) to precompute the `modified: string[]` list of file names for each version. The frontend displays change summaries in version cards on the first paint without sequential background crawling.
- **Concurrent Prefetching**: When a user selects version $V$, the frontend prefetches both $V$ and $V_{prev}$ concurrently, ensuring immediate diff display.

### Rendering
- React diff components avoid redundant fetches of live document text during history inspection.
- The diff viewer cleanly formats insertions, deletions, and unchanged segments with syntax styling.
