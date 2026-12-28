# Map/game data boundary

Both entries use the live catalog, platform snapshots and migrations in `apps/2d/src`. Public maps and icons come from `apps/2d/public`; only the scene namespace and additional 3D registrations belong to `apps/3d`. Never copy historical 3D defaults back over the workbench.

Future extraction into this package must preserve PC/mobile, mode, map and stage isolation, stable object IDs, unknown round-trip fields, and versioned resource manifests. Raw extracted files belong to the external resource library and never to a browser bundle. No automatic cross-app data synchronization is enabled during directory migration.
