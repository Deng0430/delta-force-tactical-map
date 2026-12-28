import type { ModeDeployVehicle, ModeMapOverride, ModeVehicleRefreshRule } from '../types'
import { normalizeVehicleSpawnerInfo } from '../utils/vehicleSpawnerInfo'
import { DEPLOY_VEHICLE_CATALOG } from './deployVehicles'
import { SKYPORT_PC_COMMANDER_NOTE, SKYPORT_PC_STAGE_FOUR_NOTE } from './skyportPcHotfix'
import legacy from './skyportPcHotfixData.json'
import snapshot from './skyportPcWinnerData.json'

const oldS1 = legacy.commanderDraft.stages.find(stage => stage.id === 'S1')!
const oldCards = Object.values(legacy.commanderDraft.deploy).flatMap(stage => [...stage.attack, ...stage.defense])
const oldCommanderNote = 'PC 指挥官 MapID=616：S1 抢滩艇按刷新点标注，S2、S3 攻击艇从基地部署。鱼鹰为自动运输机，击毁后 60 秒重生。'
const oldEventNote = 'S4 为大事件后的 C3 阶段，双方各两个基地，沿用 S3 的两栖装甲运输车和 G1 生成位。C 区主轮廓仅供参考，事件后攻守活动区待核实。'
const commanderNote = 'PC 指挥官 MapID=616：S1 抢滩艇按刷新点标注，S2、S3 攻击艇从基地部署。攻方鱼鹰在 A2 西北约 77 米处上空生成，沿固定航线绕飞，击毁后 60 秒自动重生。'
const eventNote = 'S4 为大事件后的 C3 阶段，双方各两个基地，均不提供载具部署。C 区主轮廓仅供参考，事件后攻守活动区待核实。'

// 旧版把 S4 基地对 S3 生成器的引用误当成了仍可部署的载具。
const retiredEventCards = [
  { uid: 'spawn_pc_skyport_hotfix565_s3_attack_hub_afterbigevent', side: 'attack', icon: 'sxzjc', cd: 90 },
  { uid: 'spawn_pc_skyport_hotfix565_s3_defend_hub_afterbigevent2', side: 'defense', icon: 'g1bzc', cd: 150 },
]

/** v79：只清除旧内置卡片，保留大事件后的人员入口、自定义载具和手动改过的参数。 */
export function reviewSkyportPcWinnerEvent(current: ModeMapOverride): ModeMapOverride {
  if (current.mapId !== 'skyport') return current
  const spawns = current.spawns.map(spawn => {
    if (spawn.stageId !== 'S4') return spawn
    const old = retiredEventCards.find(item => item.uid === spawn.uid && item.side === spawn.side)
    if (!old) return spawn
    const original = snapshot.deployments.find(item => item.stageId === 'S3' && item.icon === old.icon)
    const deployVehicles = spawn.deployVehicles.filter(v => {
      if (v.icon !== old.icon || v.cd !== old.cd || v.num !== 1 || (v.deployCount ?? 1) !== 1 || v.allowTeammate) return true
      if (v.deployPositions && JSON.stringify(v.deployPositions) !== JSON.stringify(original?.deployPositions)) return true
      if (v.clientSpawner) return v.clientSpawner.mapId !== 616 || v.clientSpawner.spawnerIds[0] !== 'S3_GTI_AAV'
      return v.cooldownKnown !== false
    })
    if (deployVehicles.length === spawn.deployVehicles.length) return spawn
    return { ...spawn, deployVehicles, vehicleDeploy: deployVehicles.length > 0,
      vehicleCategories: [...new Set(deployVehicles.map(v => v.category))] }
  })
  const notes = current.notes.split('\n').map(line => {
    if (line === SKYPORT_PC_COMMANDER_NOTE || line === oldCommanderNote) return commanderNote
    if (line === SKYPORT_PC_STAGE_FOUR_NOTE || line === oldEventNote) return eventNote
    return line
  }).join('\n')
  return notes === current.notes && spawns.every((s, i) => s === current.spawns[i])
    ? current : { ...current, notes, spawns, updatedAt: Date.now() }
}

function catalogVehicle(icon: string) {
  const { name, iconUrl, legendKey, badge, category, allowTeammate } = DEPLOY_VEHICLE_CATALOG.find(v => v.icon === icon)!
  return { icon, name, iconUrl, legendKey, badge, category, allowTeammate }
}

function updateCard(card: ModeDeployVehicle, entry: typeof snapshot.deployments[number]): ModeDeployVehicle {
  const info = normalizeVehicleSpawnerInfo(entry.clientSpawner)
  const next = { ...card }
  if (card.icon !== entry.icon) {
    Object.assign(next, catalogVehicle(entry.icon), { allowTeammate: card.allowTeammate })
  }
  next.deployPositions ??= entry.deployPositions.map(([lat, lng]) => [lat, lng])
  // 旧版 1 是缺省值，不是次数上限。热更改名的轻坦和 G1 只有关卡位置，不借用其他车型的模板。
  if (card.deployCount === 1 && card.deployCountKnown == null) next.deployCountKnown = false
  if (info) {
    next.clientSpawner = info
    const previous = oldCards.find(v => v.spawnUid === entry.spawnUid && v.icon === card.icon)
    if (card.cooldownKnown === false && card.cd === previous?.cd) {
      next.cd = info.templateVehicleCd!
      delete next.cooldownKnown
    }
  }
  return next
}

function updateGroundRule(rule: ModeVehicleRefreshRule): ModeVehicleRefreshRule {
  const entry = snapshot.refresh.find(item => item.uid === rule.uid && item.stageId === rule.objective
    && item.icon === rule.vehicle.icon && rule.side === 'attack' && rule.action === 'refresh')
  const previous = legacy.commanderDraft.vehicleRefreshRules.find(item => item.uid === rule.uid)
  if (!entry || !previous || rule.clientSpawner || rule.trigger.type !== previous.trigger.type
    || rule.trigger.value !== previous.trigger.value || rule.refreshPointUid !== previous.refreshPointUid) return rule
  const info = normalizeVehicleSpawnerInfo(entry.clientSpawner)!
  const vehicle = { ...rule.vehicle }
  let note = rule.note
  if (vehicle.cooldownKnown === false && vehicle.cd === previous.vehicle.cd) {
    vehicle.cd = info.templateVehicleCd!
    delete vehicle.cooldownKnown
    if (!note) note = `刷新间隔 ${vehicle.cd} 秒`
  }
  return { ...rule, vehicle, note, clientSpawner: info }
}

/** 天际港 PC 胜者 v78。以原基地 ID、阶段、阵营和车型识别旧卡，保留用户删除和手动设置。 */
export function withSkyportPcWinnerVehicles(current: ModeMapOverride): ModeMapOverride {
  if (current.mapId !== 'skyport') return current
  const spawns = current.spawns.map(spawn => {
    const edit = snapshot.hubChanges.find(item => item.spawnUid === spawn.uid)
    const prior = oldS1.spawns.find(item => item.uid === spawn.uid)
    const move = edit && prior && spawn.stageId === 'S1' && spawn.side === 'attack'
      && spawn.lat === prior.lat && spawn.lng === prior.lng
    return { ...spawn, ...(move ? { lat: edit.lat, lng: edit.lng } : {}), deployVehicles: [...spawn.deployVehicles] }
  })
  for (const entry of snapshot.deployments) {
    const find = (uid: string) => spawns.find(spawn => spawn.uid === uid
      && spawn.stageId === entry.stageId && spawn.side === entry.side)
    const from = find(entry.previousSpawnUid ?? entry.spawnUid)
    const to = find(entry.spawnUid)
    if (!from || !to) continue
    const index = from.deployVehicles.findIndex(v => v.icon === (entry.previousIcon ?? entry.icon))
    const card = from.deployVehicles[index]
    if (!card || card.clientSpawner) continue
    const occupied = to.deployVehicles.some(v => v !== card && v.icon === entry.icon)
    if (occupied) {
      // 新入口已经由用户手动配置时，仅移除未编辑的旧副本。
      const old = oldCards.find(v => v.spawnUid === from.uid && v.icon === card.icon)
      if (!old || card.cd !== old.cd || card.cooldownKnown !== false || card.num !== old.num
        || card.deployCount !== 1 || card.deployPositions || card.allowTeammate !== old.allowTeammate) continue
      from.deployVehicles.splice(index, 1)
    } else if (from === to) {
      from.deployVehicles[index] = updateCard(card, entry)
    } else {
      from.deployVehicles.splice(index, 1)
      to.deployVehicles.push(updateCard(card, entry))
    }
    for (const spawn of new Set([from, to])) {
      spawn.vehicleDeploy = spawn.deployVehicles.length > 0
      spawn.vehicleCategories = [...new Set(spawn.deployVehicles.map(v => v.category))]
    }
  }

  const vehicleRefreshPoints = [...current.vehicleRefreshPoints]
  const vehicleRefreshRules = current.vehicleRefreshRules.map(updateGroundRule)
  // Base_S1_Attack_Land.IceLandAutoSpawners 是八个独立生成器，不计入基地可部署数量。
  if (current.stages.some(stage => stage.id === 'S1')) {
    for (const [index, boat] of snapshot.guideBoats.entries()) {
      const uid = `skyport_pc_commander_refresh_s1_landing_${index + 1}`
      if (vehicleRefreshPoints.some(p => p.uid === uid) || vehicleRefreshRules.some(r => r.uid === uid + '_rule')) continue
      vehicleRefreshPoints.push({ uid, name: `S1 · 抢滩艇 ${index + 1}`, lat: boat.lat, lng: boat.lng, verification: 'confirmed' })
      vehicleRefreshRules.push({
        uid: uid + '_rule', objective: 'S1', side: 'attack', action: 'refresh',
        trigger: { type: 'map-event', value: '抢滩登陆' },
        vehicle: { ...catalogVehicle('cfz'), num: 1, cd: boat.cd, deployCount: 1 },
        quantity: 1, refreshPointUid: uid, note: `抢滩登陆 · 刷新间隔 ${boat.cd} 秒`, verification: 'confirmed',
      })
    }
  }
  const next = reviewSkyportPcWinnerEvent({ ...current, spawns, vehicleRefreshPoints, vehicleRefreshRules })
  return JSON.stringify(next) === JSON.stringify(current) ? current : { ...next, updatedAt: Date.now() }
}
