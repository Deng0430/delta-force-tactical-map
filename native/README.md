# Native host entry points

desktop and android are local directory aliases to the current 2D native projects. They do not duplicate source or change relative build paths. Build using the root scripts (build:win:2d, android:2d); do not invoke a raw native build from an alias with different relative paths.

Both aliases are ignored by Git and can be recreated locally. The canonical tracked sources are currently apps/2d/src-tauri and apps/2d/android. The 3D native scaffold remains separate until its platform migration is verified.
