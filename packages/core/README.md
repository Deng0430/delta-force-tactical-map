# Shared tactical foundations

Engine-independent context, coordinate, drawing and tactical state contracts. No React, Leaflet, Three.js, browser storage or native bridge dependency.

- `tactical-state.ts` is the common shape of tactical records and snapshots.
- `tactical-storage.ts` shares the v7–v17 tactical save decoder and stage/round snapshot and restore rules. The key, version and persisted shape are unchanged. Each app provides its catalog and reads/writes its own browser storage.
- `tactical-edits.ts` commits drawing frames and final piece positions. A mixed lasso move is one edit; attached route endpoints and descendants are updated with it by `tactical-route-positions.ts`.
- `tactical-history.ts` scopes undo/redo to platform, mode, map, stage, round and perspective. Replaying an entry touches only the changed tactical buckets. Continuous vehicle/building rotation is grouped without a timer.
- `tactical-rounds.ts` implements round selection, creation, copying and removal scoped to the selected stage, using the caller's existing snapshot and restore functions.
- `objective-states.ts` owns the stage-scoped objective identity, ownership transitions, countdown lookup and status colours used by both the map and point panel.
- `native-tactical-board.ts` builds and reads `.dfboard` packages. It writes the current v2 format, reads v1 and v2, and merges partial imports by stage and round. A full-board import replaces only the named platform/mode/map context; it does not transfer official map configuration.

Both perspectives in an included round travel together. A stage or round import leaves unlisted buckets and the local match state alone. Stage notes are shared by rounds: a current-round package does not overwrite an existing shared note. An all-data package includes match state; note attachments are bundled only when referenced.

The shared actions do not change storage keys, ship map data, or switch renderers. The 3D Leaflet adapter is intentionally retained.
