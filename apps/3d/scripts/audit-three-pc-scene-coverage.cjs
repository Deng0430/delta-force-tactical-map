// Read-only completeness audit of retained PC scene metadata and mounted-index names.
// No extraction, decryption, application writes, model changes or gameplay overrides.
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const crypto = require('node:crypto')
const root = path.resolve(__dirname, '..')
const resource = path.join(root, 'resources/pc-1.101.37119.18')
const output = path.join(resource, 'map-audits-20261112/independent-scene-review')
const definitions = {
  ascent: { folder: 'ascension', world: 'Iceland', name: '攀升', main: 'Iceland_Breakthrough' },
  flashpoint: { folder: 'threshold', world: 'Gibraltar', name: '临界点', main: 'Gibraltar_Breakthrough' },
  stormeye: { folder: 'navalbattle-height', world: 'NavalBattle', name: '风暴眼', main: 'NavalBattle_Breakthrough' },
}
const sha = data => crypto.createHash('sha256').update(data).digest('hex')
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const count = (counter, name) => { counter[name] = (counter[name] || 0) + 1 }
const props = value => Object.fromEntries((value.properties || []).map(p => [p.name, p.value]))
const mapPaths = Object.fromEntries(Object.keys(definitions).map(id => [id, new Map()]))
const indexFiles = ['named-commander-resources/indexes', 'map-index-extension-20261112/indexes']
  .flatMap(dir => fs.readdirSync(path.join(resource, dir)).filter(file => file.endsWith('.json.gz'))
    .map(file => path.join(resource, dir, file)))
for (const file of indexFiles) {
  const index = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)))
  for (const entry of index.matches) {
    if (!entry.path.endsWith('.umap')) continue
    for (const [id, def] of Object.entries(definitions)) {
      const prefixes = [
        '../../../DeltaForce/Content/Maps/BuildMaps_HD/' + def.world + '/',
        '../../../DeltaForce/Content/Maps/' + def.world + '/',
      ]
      const prefix = prefixes.find(prefix => entry.path.startsWith(prefix))
      if (!prefix) continue
      let record = mapPaths[id].get(entry.path)
      if (!record) {
        const relative = entry.path.slice(prefix.length)
        const parts = relative.split('/')
        const group = parts[0] === 'Runtime' ? 'BuildMaps_HD/Runtime/' + parts[1]
          : (prefix.includes('BuildMaps_HD') ? 'BuildMaps_HD/' : 'World/') + parts.slice(0, -1).join('/')
        record = { path: entry.path, group, packages: [] }
        mapPaths[id].set(entry.path, record)
      }
      if (!record.packages.includes(index.pak)) record.packages.push(index.pak)
    }
  }
}
const reports = {}
for (const [id, def] of Object.entries(definitions)) {
  const base = path.join(resource, 'maps', def.folder)
  const sceneFile = path.join(base, 'scene-packages.json')
  let scene = read(sceneFile)
  let assembly = read(path.join(base, 'source-data/assembly-manifest.json'))
  const present = new Set(assembly.instances.map(item => item.package + '\0' + item.component))
  const groups = {}, classes = {}, roles = {}, absentExplicit = [], indirect = [], stateTags = {}
  const selected = new Set(scene.packages.map(p => p.asset_path))
  for (const item of assembly.instances) count(roles, item.render_role)
  for (const pack of scene.packages) {
    const rel = pack.asset_path.split('/Runtime/')[1] || pack.asset_path
    count(groups, rel.split('/')[0])
    for (let i = 0; i < pack.exports.length; i++) {
      const exp = pack.exports[i], values = props(exp)
      count(classes, exp.class)
      for (const key of Object.keys(values)) if (/Visible|Hidden|InitialState|DamageState|DestructibleState|StartBroken|StateIndex/.test(key)) count(stateTags, key)
      const mesh = typeof values.StaticMesh === 'string' && values.StaticMesh.startsWith('/Game/') ? values.StaticMesh.split('.')[0] : undefined
      const owner = exp.outer > 0 ? pack.exports[exp.outer - 1] : undefined
      const ownerValues = owner ? props(owner) : {}
      const common = {
        package: pack.asset_path, component: i + 1, component_name: exp.name, component_class: exp.class,
        owner: owner && { name: owner.name, class: owner.class, export: exp.outer },
        template: exp.template,
        template_path: exp.template < 0 ? pack.imports[-exp.template - 1]?.path : undefined,
        instance_state_values: Object.fromEntries(Object.entries(values).filter(([key]) => /Hidden|Visible|State|Damage|Broken|RootComponent|AttachParent|ChildActor|Mesh|Initial/.test(key))),
        owner_state_values: Object.fromEntries(Object.entries(ownerValues).filter(([key]) => /Hidden|Visible|State|Damage|Broken|RootComponent|Initial/.test(key))),
      }
      if (mesh && !present.has(pack.asset_path + '\0' + (i + 1))) {
        absentExplicit.push({ ...common, asset: mesh, explicit_hidden_component: !!values.bHiddenInGame || values.bVisible === false,
          explicit_hidden_actor: !!ownerValues.bHidden,
          interpretation: 'Not an independent proof of a missing visible building; hidden/empty/duplicate/zero-scale handling must be checked.' })
      }
      if (/Skeletal|GeometryCollection|LevelInstance|ChildActor|DesStaticMesh|DestructibleComponent/i.test(exp.class)) {
        indirect.push({ ...common, explicit_asset: mesh,
          baseline_includes_component: present.has(pack.asset_path + '\0' + (i + 1)),
          interpretation: 'No default/archetype/child-class resolution performed by this independent inventory.' })
      }
    }
  }
  const catalog = [...mapPaths[id].values()]
  const omitted = catalog.filter(item => !selected.has(item.path))
  const omittedGroups = {}
  for (const item of omitted) count(omittedGroups, item.group)
  const farLod = assembly.instances.filter(item => item.render_role === 'far_lod_reference')
    .map(({ id, package: pack, component, component_name, asset, world_bounds }) =>
      ({ id, package: pack, component, component_name, asset, world_bounds,
        interpretation: 'Legacy role was inferred from /Landmark/MergedAssets/ path, not independently demonstrated to be duplicate geometry.' }))
  const mainPath = path.join(resource, 'map-audits-20261112/pc/decoded-packages', def.main + '.json')
  const mainLevel = read(mainPath)
  const mainIndirect = mainLevel.exports.filter(exp => /Skeletal|GeometryCollection|LevelInstance|ChildActor/i.test(exp.class))
    .map(exp => ({ name: exp.name, class: exp.class, owner: mainLevel.exports[exp.outer - 1]?.name,
      ownerClass: mainLevel.exports[exp.outer - 1]?.class,
      sourceProperties: (exp.properties || []).filter(tag => /Skeletal|Mesh|Hidden|Visible|AttachParent/.test(tag.name)) }))
  reports[id] = {
    map: def.name, pc_source_version: '1.101.37119.18.19', source_scope: 'retained baseline metadata plus indexed names; no fresh package decoding',
    source_hashes: { scene_packages: sha(fs.readFileSync(sceneFile)),
      assembly_manifest: sha(fs.readFileSync(path.join(base, 'source-data/assembly-manifest.json'))) },
    baseline_scene_scope_declaration: scene.scope, baseline_complete_game_level: assembly.complete_game_level,
    baseline_packages: scene.packages.length, baseline_groups: groups, baseline_export_classes: classes,
    baseline_assembly_instances: assembly.instances.length, baseline_render_roles: roles, baseline_skip_counters: assembly.skipped,
    baseline_state_property_tag_census: stateTags,
    original_main_level_indirect_component_review: { source: mainPath, sha256: sha(fs.readFileSync(mainPath)), records: mainIndirect,
      interpretation: 'Observed GPSkeletalMesh components belong to BP_SectorAnchorFlag_Breakthrough capture flags, not established missing buildings.' },
    explicit_mesh_components_not_in_assembly: absentExplicit, indirect_render_classes_in_baseline: indirect,
    legacy_far_lod_hidden_references_requiring_role_validation: farLod,
    indexed_unique_primary_world_map_paths: catalog.length, indexed_paths_not_in_baseline: omitted.length,
    indexed_omitted_groups: omittedGroups, indexed_omitted_paths: omitted,
    known_scope_limits: [
      'Index names are installed asset presence, not proof that all levels are mounted or simultaneously visible.',
      'Baseline groups exclude InterActors/Blueprint defaults and inheritance; old explicit StaticMesh collection does not cover all source-visible architecture.',
      'No absence of Skeletal/GeometryCollection/LevelInstance in baseline may be extended to uninspected groups.',
      'ChildActor components in these baseline packages are attached FXDynamicActor lighting helpers, not established missing main buildings.',
      'DesHLOD tag or GeneBatch/MergedAssets name alone cannot decide whether a shell is duplicate or the only placed primary geometry.',
      'Initial intact state must follow resolved root/default/instance visibility and state bindings. Non-Broken spelling is not proof; prebroken source scenery must not be silently replaced.',
      'Runtime construction scripts, animation, replicated destruction, dynamic level streaming and mode event conditions remain unverified.',
    ],
    source_state_review_requirements: [
      'Retain actor/component/archetype inheritance chain and all overriding mesh, transform and visibility fields.',
      'For accepted roots, distinguish explicit instance visibility, inherited defaults and unverified runtime changes.',
      'When selecting a primary intact shell, retain alternatives and recorded reasons; do not union Section/Edge/Physics/Proxy meshes by proximity.',
      'Check actor root identity and component parents independently of asset filename; retain source coordinates and transforms.',
      'Treat ChildActor, skeletal reference pose, GeometryCollection initial transforms, LevelInstance offsets and instanced arrays as separate unverified pathways unless decoded.',
    ],
  }
  scene = null; assembly = null; if (global.gc) global.gc()
}
fs.mkdirSync(output, { recursive: true })
fs.writeFileSync(path.join(output, 'baseline-scene-coverage.json'), JSON.stringify({
  audit: 'independent-scene-completeness-and-state-review', date: '2026-11-12',
  read_only_sources: true, index_file_count: indexFiles.length, maps: reports,
}, null, 2))
let md = '# 三图基线场景完整性与状态独立审计\n\n'
md += '本报告只读检查已有场景元数据、装配清单和 242 份已保存索引。安装路径存在不代表运行时同时加载；这是补充提取前的完整性审查，不是全图完整保证。\n\n'
md += '| 地图 | 基线包 | 装配实例 | 可见source_geometry | 索引有而基线未扫的关卡 | 旧far_lod隐藏引用 |\n| --- | ---: | ---: | ---: | ---: | ---: |\n'
for (const [id, report] of Object.entries(reports)) {
  md += '| ' + report.map + ' | ' + report.baseline_packages + ' | ' + report.baseline_assembly_instances
    + ' | ' + report.baseline_render_roles.source_geometry + ' | ' + report.indexed_paths_not_in_baseline
    + ' | ' + report.legacy_far_lod_hidden_references_requiring_role_validation.length + ' |\n'
}
for (const [id, report] of Object.entries(reports)) {
  md += '\n## ' + report.map + '\n\n旧提取器只接受实例中显式 StaticMesh，不能覆盖 Blueprint 模板/继承链。未扫描目录统计如下，不能据关卡数量直接当作漏建筑数量：\n\n'
  md += '| 未扫目录类别 | 索引唯一关卡 |\n| --- | ---: |\n'
  for (const [group, count] of Object.entries(report.indexed_omitted_groups).sort((a, b) => b[1] - a[1])) md += '| ' + group + ' | ' + count + ' |\n'
  md += '\n原有 /Landmark/MergedAssets/ 只按路径被标为 far_lod_reference；未证明它们全部是重复几何，需单独复核。'
  const childActors = report.indirect_render_classes_in_baseline.filter(item => /ChildActor/.test(item.component_class)).length
  md += childActors ? '基线中 ' + childActors + ' 个 ChildActor 是灯具 FX 附属，不直接计入漏楼。\n'
    : '已扫静态基线没有 ChildActor 记录，不能推广到未扫目录。\n'
  md += '\n另查原始主关卡，' + report.original_main_level_indirect_component_review.records.length
    + ' 个 GPSkeletalMesh 均属于据点旗帜 BP_SectorAnchorFlag_Breakthrough，不能算作漏建筑。\n'
}
md += '\n## “未破坏态”选择必须保留的边界\n\n'
md += '源根组件默认可见主壳可作为静态基线，但必须有类默认/继承/实例覆盖、RootComponent 与 AttachParent 的源证据。DesHLOD 标签、非 Broken 文件名、建筑外形接近均不能单独证明状态。Section/Edge/Broken/Physics/Proxy 分支不能按位置一股脑叠加；反过来，源关卡本就摆放的破损装饰也不能仅按名字删除。\n\n'
md += 'Skeletal、GeometryCollection、LevelInstance、ChildActor、构造脚本生成、条件工事与动态破坏需要独立链路。此报告不替任何尚未解码类别背书。完整候选、状态字段及哈希见 baseline-scene-coverage.json。\n'
fs.writeFileSync(path.join(output, '三图基线完整性与状态审查.md'), md)
for (const [id, report] of Object.entries(reports)) console.log(id, JSON.stringify({
  baseline: report.baseline_packages, indexed: report.indexed_unique_primary_world_map_paths,
  omitted: report.indexed_paths_not_in_baseline, explicit_absent: report.explicit_mesh_components_not_in_assembly.length,
  indirect: report.indirect_render_classes_in_baseline.length, far_lod: report.legacy_far_lod_hidden_references_requiring_role_validation.length,
}))
console.log('REPORT', path.join(output, '三图基线完整性与状态审查.md'))

