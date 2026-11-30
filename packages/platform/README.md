# Platform boundary

The current 2D Tauri/WebView2 implementation and both Capacitor entries remain in their application directories. The older 3D Electron configuration is preserved for compatibility, not copied back over 2D. Unifying native hosts is a separate, tested migration; no install identity, signing key, CSP or local-storage origin changes in this stage.
