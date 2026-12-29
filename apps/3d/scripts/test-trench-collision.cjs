/* Real triangle geometry, not box-only collision or screenshot assertions. */
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const vm = require('node:vm')
const { pathToFileURL } = require('node:url')

async function main() {
  const root = path.resolve(__dirname, '..'), THREE = await import('three'), { build } = await import('rolldown')
  const output = path.join(root, 'tmp/tests-trench-collision/runtime.mjs')
  await fs.mkdir(path.dirname(output), { recursive: true })
  await build({ input: path.join(root, 'src/three/StaticSceneCollider.ts'), external: ['three'], output: { file: output, format: 'esm' }, logLevel: 'silent' })
  const { StaticSceneCollider } = await import(pathToFileURL(output).href)
  let count = 0
  const test = (name, run) => { run(); count++; console.log('PASS', name) }
  const identity = () => new Float32Array(new THREE.Matrix4().elements)
  const wall = (x0, x1, y0 = 0, y1 = 4, z = 0) => new Float32Array([x0,y0,z,x1,y0,z,x1,y1,z,x0,y1,z])
  const faces = new Uint16Array([0,1,2,0,2,3])
  const eye = (x, y, z) => new THREE.Vector3(x, y, z)

  test('label sight lines stop at the first real wall, not a doorway, a hidden phase or a wall beyond the label', () => {
    const c = new StaticSceneCollider()
    c.add('left',wall(-5,-.6),faces,identity(),'standard')
    c.add('right',wall(.6,5),faces,identity(),'standard')
    c.add('debris',wall(-.6,.6),faces,identity(),'event')
    const blocked = (x, end = -20) => c.occludes(eye(x,1.7,20),eye(x,1.7,end))
    assert(!blocked(0)); assert(blocked(-1)); assert(blocked(1))
    assert(!blocked(1,5)); assert(!blocked(1,0))
    assert.equal(c.stats.builtTrees,0)
    c.move(eye(1,1.7,1),eye(1,1.7,-1))
    assert.ok(c.stats.builtTrees > 0); assert(blocked(1))
    c.setPhase('event')
    assert(blocked(0)); assert(!blocked(1))
    c.setPhase('standard')
    assert(!blocked(0)); assert(blocked(1))
    c.dispose()
  })
  test('mirrored and exaggerated objects occlude in display coordinates', () => {
    const c = new StaticSceneCollider()
    const matrix = new THREE.Matrix4().makeScale(-2,1.5,.5).setPosition(4,0,2)
    c.add('wall',wall(0,1),faces,new Float32Array(matrix.elements))
    const eyePoint = eye(3,8,-10), label = eye(3,8,10)
    assert(!c.occludes(eyePoint,label))
    assert(c.occludes(eyePoint,label,2))
    assert(!c.occludes(eye(5,8,-10),eye(5,8,10),2))
  })

  test('capsules cannot pass a thin wall from either direction, including fast flight', () => {
    const c = new StaticSceneCollider(); c.add('wall', wall(-5,5), faces, identity())
    assert(c.move(eye(0,1.7,10),eye(0,1.7,-10)).z >= .279)
    assert(c.move(eye(0,1.7,-10),eye(0,1.7,10)).z <= -.279)
    const slide = c.move(eye(0,1.7,1),eye(2,1.7,-3))
    assert(slide.z >= .279); assert(Math.abs(slide.x-2)<.001)
    c.dispose(); assert(Math.abs(c.move(eye(0,1.7,1),eye(0,1.7,-1)).z+1)<.001)
  })
  test('a real door gap remains passable instead of using an entire building bounding box as solid', () => {
    const c = new StaticSceneCollider()
    c.add('left',wall(-5,-.6),faces,identity()); c.add('right',wall(.6,5),faces,identity())
    assert(c.move(eye(0,1.7,1),eye(0,1.7,-1)).z < -.99)
    assert(c.move(eye(2,1.7,1),eye(2,1.7,-1)).z > .279)
  })
  test('upper floors support the capsule and ceilings block upward flight', () => {
    const floor = new Float32Array([-5,2,-5,5,2,-5,5,2,5,-5,2,5]), c = new StaticSceneCollider()
    c.add('floor',floor,faces,identity())
    const stood = c.move(eye(0,6,0),eye(0,1.7,0)); assert(Math.abs(stood.y-3.7001)<.002)
    const ceiling = c.move(eye(0,1.7,0),eye(0,5,0)); assert(ceiling.y <= 1.851)
    const scaled = c.move(eye(0,7,0),eye(0,1.7,0),2); assert(Math.abs(scaled.y-5.7001)<.002)
  })
  test('nonuniform mirrored instance matrices are tested in world units and do not follow render-matrix hiding', () => {
    const c = new StaticSceneCollider(), matrix = new THREE.Matrix4().makeScale(-2,1.5,.5).setPosition(4,0,2)
    const data = new Float32Array(matrix.elements); c.add('wall',wall(-5,5),faces,data)
    data.fill(0) // Nearby LOD rendering can hide source matrices; collision must remain.
    assert(c.move(eye(4,1.7,4),eye(4,1.7,0)).z > 2.279)
    c.refine('wall',new Float32Array([-10,0,0,10,0,0,10,4,0,-10,4,0,0,2,0]),new Uint16Array([0,1,4,1,2,4,2,3,4,3,0,4]))
    assert(c.move(eye(4,1.7,4),eye(4,1.7,0)).z > 2.279)
  })
  test('spatial broad phase and a shared lazy BVH avoid testing every placement on every frame', () => {
    const c = new StaticSceneCollider(), matrices = new Float32Array(800*16), matrix = new THREE.Matrix4()
    for(let i=0;i<800;i++) matrix.makeTranslation(i*30,0,0).toArray(matrices,i*16)
    c.add('wall',wall(-5,5),faces,matrices)
    assert.equal(c.stats.builtTrees,0)
    const start=performance.now(), position=c.move(eye(0,1.7,2),eye(0,1.7,-2)), elapsed=performance.now()-start
    assert(position.z>.279);assert.equal(c.stats.builtTrees,1);assert(c.stats.triangleTests<200)
    console.log(`BENCH 800 placements: local sweep ${elapsed.toFixed(2)} ms, ${c.stats.triangleTests} triangle tests`)
  })
  test('procedural material color modulation has neutral mean and wrapped texture gutters', () => {
    const ts = require('typescript'), source = require('node:fs').readFileSync(path.join(root,'src/three/surface-detail.worker.ts'),'utf8')
    const code = ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText
    let result
    const channel = {postMessage: value => {result=value}}
    vm.runInNewContext(code,{globalThis:channel,Uint8Array,Float32Array,Math})
    channel.onmessage({data:{size:64}})
    const {width,size,gutter,cell}=result,data=new Uint8Array(result.data)
    for(let tile=0;tile<8;tile++){
      const offset=(x,y)=>(((tile>>2)*cell+y+gutter)*width+(tile%4)*cell+x+gutter)*4
      let sum=0;for(let y=0;y<size;y++)for(let x=0;x<size;x++)sum+=data[offset(x,y)+3]
      assert(Math.abs(sum/(size*size)-128)<.1)
      for(let y=0;y<size;y++)for(let x=-gutter;x<0;x++) assert.deepEqual(data.slice(offset(x,y),offset(x,y)+4),data.slice(offset(size+x,y),offset(size+x,y)+4))
    }
  })
  test('spatial distance is an endpoint Euclidean length, not sampled terrain length or exaggerated height',()=>{
    const ts=require('typescript'),module={exports:{}},source=require('node:fs').readFileSync(path.join(root,'src/utils/mapDistance.ts'),'utf8')
    new Function('module','exports',ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(module,module.exports)
    const {spatialMapDistance}=module.exports
    assert.equal(spatialMapDistance(5,10,22),13)
    assert.equal(spatialMapDistance(100,0,0),100) // Intervening hills don't enter this calculation.
    assert.equal(spatialMapDistance(0,10,22),12)
    assert.equal(spatialMapDistance(5,null,22),null)
  })
  console.log(`\n${count} collision and material regressions passed.`)
}
main().catch(error=>{console.error(error);process.exitCode=1})
