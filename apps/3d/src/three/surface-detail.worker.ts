// Tileable recipes are evaluated once off the UI thread, never in the frame loop.
// RG = tangent normal XY, B = roughness, A = fine albedo modulation.
const channel = globalThis as unknown as {
  onmessage: ((event: MessageEvent<{ size: number }>) => void) | null
  postMessage: (message: unknown, transfer: Transferable[]) => void
}
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x))
function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ seed
  h = Math.imul(h ^ h >>> 13, 1274126177)
  return ((h ^ h >>> 16) >>> 0) / 4294967295
}
function noise(u: number, v: number, cells: number, seed: number): number {
  const x = u * cells, y = v * cells, ix = Math.floor(x), iy = Math.floor(y)
  const f = x - ix, g = y - iy, a = f*f*(3-2*f), b = g*g*(3-2*g)
  const at = (dx: number, dy: number) => hash((ix+dx)%cells, (iy+dy)%cells, seed)
  return (at(0,0)*(1-a)+at(1,0)*a)*(1-b)+(at(0,1)*(1-a)+at(1,1)*a)*b
}
channel.onmessage = event => {
  const size = clamp(Math.round(event.data.size), 64, 256), gutter = 2, cell = size+gutter*2
  const width = cell*4, height = cell*2, data = new Uint8Array(width*height*4)
  const rough = [.95,.91,.96,.86,.52,.98,.97,.83]
  for (let tile=0;tile<8;tile++) {
    const heights = new Float32Array(size*size), tones = new Float32Array(size*size)
    for (let y=0;y<size;y++) for (let x=0;x<size;x++) {
      const u=x/size,v=y/size,seed=tile*9173+41
      const large=noise(u,v,8,seed),grain=noise(u,v,64,seed+19),pore=hash(x,y,seed+31)
      let h=.2*large+.12*grain, tone=.84+.2*large+.1*grain
      if (tile===0) { h+=.18*noise(u,v,16,seed+3); tone+=.12*grain }
      if (tile===1) { h-=pore>.975?.2:0; tone-=pore>.985?.16:0 }
      if (tile===2 || tile===6) {
        const weave=Math.sin(u*Math.PI*64)*Math.sin(v*Math.PI*64)
        h+=weave*.055; tone+=weave*.04
      }
      if (tile===3) {
        const line=Math.sin(v*Math.PI*48+Math.sin(u*Math.PI*4)*.7)
        h+=line*.1; tone+=line*.09
      }
      if (tile===4) { h*=.18; h+=noise(u,v,64,seed+5)*.025; tone=.95+.06*grain }
      if (tile===5) { h+=.16*grain; tone=.81+.28*grain+.12*large }
      if (tile===7) { h+=Math.cos(u*Math.PI*8)*.15; tone+=Math.cos(u*Math.PI*8)*.05 }
      heights[y*size+x]=h; tones[y*size+x]=tone
    }
    // Neutral mean prevents added grain from tinting/darkening the source
    // albedo. Normal/roughness recipes remain independent of color accuracy.
    const meanTone=tones.reduce((sum,value)=>sum+value,0)/tones.length
    const at=(x: number,y: number)=>heights[((y+size)%size)*size+(x+size)%size]
    for (let y=-gutter;y<size+gutter;y++) for (let x=-gutter;x<size+gutter;x++) {
      const sx=(x+size)%size,sy=(y+size)%size
      const nx=(at(sx-1,sy)-at(sx+1,sy))*2,ny=(at(sx,sy-1)-at(sx,sy+1))*2
      const inv=1/Math.sqrt(nx*nx+ny*ny+1),offset=(((tile>>2)*cell+y+gutter)*width+(tile%4)*cell+x+gutter)*4
      data[offset]=Math.round((nx*inv*.5+.5)*255);data[offset+1]=Math.round((ny*inv*.5+.5)*255)
      data[offset+2]=Math.round(clamp(rough[tile]+(tones[sy*size+sx]-1)*.15,.25,1)*255)
      data[offset+3]=Math.round(clamp(1+tones[sy*size+sx]-meanTone,.6,1.4)*128)
    }
  }
  channel.postMessage({ data:data.buffer,width,height,size,gutter,cell },[data.buffer])
}
