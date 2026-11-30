# 3D renderer boundary

Current implementation: apps/3d/src/three and apps/3d/src/components/ThreeMapView.tsx. The existing LeafletThreeProjection bridge is retained as a compatibility adapter, not removed during resource migration. A future standalone adapter must preserve input ownership, coordinate round-trips and edits before replacing it.
