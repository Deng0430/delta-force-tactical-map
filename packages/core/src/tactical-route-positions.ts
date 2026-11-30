import type { TacticalRoute } from './tactical-state'

export type TacticalPosition = [lat: number, lng: number]

export function samePosition(a: TacticalPosition | undefined, b: TacticalPosition): boolean {
  return a?.[0] === b[0] && a?.[1] === b[1]
}

const freeBranch = (route: TacticalRoute): TacticalRoute => ({
  ...route, anchorMode: 'free', branchFromRouteUid: undefined, branchFromWaypointIndex: undefined,
})

/** Resolve branch origins parent-first, without recursion or repeated whole-route scans. */
export function syncBranchRouteOrigins(routes: TacticalRoute[]): TacticalRoute[] {
  const byId = new Map(routes.map(route => [route.uid, route]))
  const children = new Map<string, TacticalRoute[]>()
  const roots: TacticalRoute[] = []
  let changed = false
  for (const route of routes) {
    const parentId = route.anchorMode === 'branch' ? route.branchFromRouteUid : undefined
    if (!parentId) { roots.push(route); continue }
    if (!byId.has(parentId)) {
      const detached = freeBranch(route)
      byId.set(route.uid, detached)
      roots.push(detached)
      changed = true
      continue
    }
    const list = children.get(parentId) ?? []
    list.push(route)
    children.set(parentId, list)
  }
  // A cycle has no root; leave it alone instead of chasing inconsistent origins.
  for (let i = 0; i < roots.length; i++) {
    const parent = roots[i]
    for (const branch of children.get(parent.uid) ?? []) {
      const last = parent.waypoints.length - 1
      const requested = branch.branchFromWaypointIndex
      const index = Math.max(0, Math.min(last, Number.isFinite(requested) ? Math.trunc(requested!) : last))
      const origin = parent.waypoints[index]
      const resolved = !origin ? freeBranch(branch)
        : samePosition(branch.waypoints[0], origin) && branch.branchFromWaypointIndex === index ? branch
        : { ...branch, branchFromWaypointIndex: index, waypoints: [[...origin] as TacticalPosition, ...branch.waypoints.slice(1)] }
      if (resolved !== branch) { byId.set(resolved.uid, resolved); changed = true }
      roots.push(resolved)
    }
  }
  return changed ? routes.map(route => byId.get(route.uid) ?? route) : routes
}

export function syncRouteTargetPosition(
  routes: TacticalRoute[], kind: NonNullable<TacticalRoute['target']>['kind'], uid: string, point: TacticalPosition,
): TacticalRoute[] {
  return syncBranchRouteOrigins(routes.map(route => {
    if (route.target?.kind !== kind || route.target.uid !== uid || samePosition(route.waypoints.at(-1), point)) return route
    return { ...route, waypoints: [...route.waypoints.slice(0, -1), [...point]] }
  }))
}
