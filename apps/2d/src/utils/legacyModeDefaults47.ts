import type { ModeMapOverride } from '../types'

// Frozen v47 signatures of the former 3D factory maps (first launch and after
// reload). Different keys/order, edits or deletions deliberately fail closed:
// those maps keep the ordinary field-by-field migrations. Never regenerate
// these from the live catalog. Only the volatile top-level edit time is ignored.
const defaults: Record<string, readonly string[]> = {
  'attack-defense/pc/ascent': ['29604:2648067895:604953109'],
  'attack-defense/pc/flashpoint': ['16135:3346771014:259118024'],
  'attack-defense/pc/fault': ['23775:2055694576:4192092004'],
  'attack-defense/pc/brokentrack': ['31130:3668105140:2035095870'],
  'attack-defense/pc/colosseum': ['24430:3245338633:2842946695'],
  'attack-defense/pc/stormeye': ['34202:4144802641:3947867675'],
  'attack-defense/pc/ember': ['28737:1401364320:420315898'],
  'attack-defense/pc/pyramid': ['21665:684425492:3969288362'],
  'attack-defense/pc/trench': ['22523:245873213:733626733'],
  'attack-defense/pc/umuscanal': ['17983:4017536183:1142202583'],
  'attack-defense/pc/aftershock': ['16026:2322226666:537010632'],
  'attack-defense/pc/mogoldtown': ['19069:965619668:2556619644'],
  'attack-defense/pc/skyport': ['16647:836735801:961009311'],
  'attack-defense/mobile/ascent': ['28401:536414528:2189065700'],
  'attack-defense/mobile/flashpoint': ['16199:120845632:196690098'],
  'attack-defense/mobile/fault': ['23827:1803883195:816263063'],
  'attack-defense/mobile/brokentrack': ['31206:3736303331:2988779149'],
  'attack-defense/mobile/colosseum': ['24514:3026942218:2565377460'],
  'attack-defense/mobile/stormeye': ['34318:2605775380:1718662280'],
  'attack-defense/mobile/ember': ['28877:2806759638:2337654724'],
  'attack-defense/mobile/pyramid': ['21737:1189348702:2168881418'],
  'attack-defense/mobile/trench': ['21163:2374503535:690263183'],
  'attack-defense/mobile/umuscanal': ['18468:3298911327:2026658141'],
  'attack-defense/mobile/aftershock': ['16130:2743873842:2711976678'],
  'attack-defense/mobile/mogoldtown': ['19069:965619668:2556619644'],
  'attack-defense/mobile/skyport': ['16699:2509532282:4285238572'],
  'winner-takes-all/pc/ascent': ['39781:526182093:3284429249'],
  'winner-takes-all/pc/flashpoint': ['16096:841059168:605280098'],
  'winner-takes-all/pc/fault': ['27185:951729552:1426662226'],
  'winner-takes-all/pc/brokentrack': ['35895:2711333693:926225375'],
  'winner-takes-all/pc/colosseum': ['24718:122666037:2286299521'],
  'winner-takes-all/pc/stormeye': ['39143:1560757126:2366694960'],
  'winner-takes-all/pc/ember': ['33215:3666304989:3405591447'],
  'winner-takes-all/pc/pyramid': ['21755:619486130:2322758422'],
  'winner-takes-all/pc/trench': ['34142:2842652190:460382206'],
  'winner-takes-all/pc/umuscanal': ['22051:4069922837:2183368727'],
  'winner-takes-all/pc/aftershock': ['22589:3139187063:2647335703'],
  'winner-takes-all/pc/mogoldtown': ['23052:4110961958:277958258', '22617:2689836494:1773280256'],
  'winner-takes-all/pc/skyport': ['16678:3943718339:2369783887'],
  'winner-takes-all/mobile/ascent': ['39781:526182093:3284429249'],
  'winner-takes-all/mobile/flashpoint': ['16096:841059168:605280098'],
  'winner-takes-all/mobile/fault': ['27185:951729552:1426662226'],
  'winner-takes-all/mobile/brokentrack': ['35895:2711333693:926225375'],
  'winner-takes-all/mobile/colosseum': ['24718:122666037:2286299521'],
  'winner-takes-all/mobile/stormeye': ['39143:1560757126:2366694960'],
  'winner-takes-all/mobile/ember': ['30607:1787504483:4220866383'],
  'winner-takes-all/mobile/pyramid': ['21755:619486130:2322758422'],
  'winner-takes-all/mobile/trench': ['27056:3479383369:3294485755'],
  'winner-takes-all/mobile/umuscanal': ['22051:4069922837:2183368727'],
  'winner-takes-all/mobile/aftershock': ['22589:3139187063:2647335703'],
  'winner-takes-all/mobile/mogoldtown': ['23052:4110961958:277958258', '22617:2689836494:1773280256'],
  'winner-takes-all/mobile/skyport': ['16730:1357665160:1374694908'],
}

// Length + two independent rolling checksums of the old serialized map.
// This is a synchronous version-migration check, not a file integrity check.
function fingerprint(map: ModeMapOverride): string {
  const raw = JSON.stringify({ ...map, updatedAt: 0 })
  let a = 2166136261, b = 5381
  for (let i = 0; i < raw.length; i++) {
    a = Math.imul(a ^ raw.charCodeAt(i), 16777619)
    b = Math.imul(b, 33) ^ raw.charCodeAt(i)
  }
  return [raw.length, a >>> 0, b >>> 0].join(':')
}

export function isUneditedV47Map(mode: string, platform: string, map: ModeMapOverride): boolean {
  return defaults[[mode, platform, map.mapId].join('/')]?.includes(fingerprint(map)) ?? false
}
