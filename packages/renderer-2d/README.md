# 2D renderer boundary

Both builds use `apps/2d/src/components/MapView.tsx` and its layers. The full build injects its optional workspace through `MapRendererExtension`, preserving the same Leaflet instance across camera switches. Do not import 3D/Three.js into the lightweight entry.
