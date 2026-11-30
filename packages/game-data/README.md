# Map/game data boundary

The two applications currently retain their existing frozen data snapshots. Do not overwrite the newer 2D data with the historical 3D snapshot.

Future extraction into this package must preserve PC/mobile, mode, map and stage isolation, stable object IDs, unknown round-trip fields, and versioned resource manifests. Raw extracted files belong to the external resource library and never to a browser bundle. No automatic cross-app data synchronization is enabled during directory migration.
