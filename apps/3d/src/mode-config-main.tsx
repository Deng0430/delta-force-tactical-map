import { migrateLegacy3DStorage } from './utils/migrateLegacy3DStorage'

// Finish the non-overwriting migration before the shared editor reads storage.
migrateLegacy3DStorage()
void import('../../2d/src/mode-config-main')
