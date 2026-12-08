// Bake mapped footprints into compact, batched meshes; no runtime GIS library.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ShapeUtils, Vector2 } from '../console/node_modules/three/build/three.module.js';
import { HEIGHT_TILE_SUFFIX, decodeHeights } from '../console/src/scene/heightTiles.ts';

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const PACK=join(ROOT,'content/terrains/taiwan-strait');
const OUT=process.argv[3] ?? join(PACK,'structures');
const metadata=JSON.parse(readFileSync(join(PACK,'metadata.json')));
const detail=JSON.parse(readFileSync(join(PACK,'detail/manifest.json')));
const tileCache=new Map();
const cells=2**detail.maxLevel, n=detail.segments;
function sample(east,north){
  const gx=Math.max(0,Math.min(cells*n,(east/metadata.widthMeters+.5)*cells*n));
  const gy=Math.max(0,Math.min(cells*n,(.5-north/metadata.heightMeters)*cells*n));
  const x=Math.min(cells-1,Math.floor(gx/n)),y=Math.min(cells-1,Math.floor(gy/n));
  const key=`${x}-${y}`;
  if(!tileCache.has(key)) {
    const b=gunzipSync(readFileSync(join(PACK,'detail',detail.revision,String(detail.maxLevel),`${key}${HEIGHT_TILE_SUFFIX}`)));
    tileCache.set(key,decodeHeights(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),n+1,detail.heightStep));
  }
  const h=tileCache.get(key), fx=gx-x*n,fy=gy-y*n;
  const ix=Math.min(n-1,Math.floor(fx)),iy=Math.min(n-1,Math.floor(fy));
  const tx=fx-ix,ty=fy-iy,at=(x,y)=>h[y*(n+1)+x];
  // Match the rendered triangle diagonal, rather than the coarser physics grid.
  return tx+ty<=1 ? at(ix,iy)+(at(ix+1,iy)-at(ix,iy))*tx+(at(ix,iy+1)-at(ix,iy))*ty
    : at(ix+1,iy+1)+(at(ix,iy+1)-at(ix+1,iy+1))*(1-tx)+(at(ix+1,iy)-at(ix+1,iy+1))*(1-ty);
}
function inside(ring,[x,y]){
  let yes=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [ax,ay]=ring[i],[bx,by]=ring[j];
    if((ay>y)!=(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax)yes=!yes;
  }
  return yes;
}
const center=f=>f.ring.reduce((a,p)=>[a[0]+p[0]/f.ring.length,a[1]+p[1]/f.ring.length],[0,0]);
const geometry=origin=>({origin,positions:[],indices:[[],[],[],[],[]],counts:{building:0,road:0,aeroway:0,urban:0},bounds:[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity]});
function vertex(g,x,y,z){
  const idx=g.positions.length/3;
  g.positions.push(x-g.origin[0],y,z+g.origin[1]);
  for(const [k,v] of [[0,x],[1,y],[2,z]]){g.bounds[k]=Math.min(g.bounds[k],v);g.bounds[k+3]=Math.max(g.bounds[k+3],v);}
  return idx;
}
function polygon(g,f,material,building=false){
  let rings=[f.ring,...f.holes].map(r=>r.map(p=>new Vector2(...p)));
  // Winding is normalized together with hole orientation for the roof and walls.
  if(!ShapeUtils.isClockWise(rings[0]))rings[0].reverse();
  for(const hole of rings.slice(1))if(ShapeUtils.isClockWise(hole))hole.reverse();
  const triangles=ShapeUtils.triangulateShape(rings[0],rings.slice(1));
  if(!triangles.length)return;
  const flat=rings.flat(), base=Math.max(0,...flat.map(p=>sample(p.x,p.y)))+.7;
  const offset=g.positions.length/3;
  for(const p of flat)vertex(g,p.x,building?base+f.height:Math.max(0,sample(p.x,p.y))+.9,-p.y);
  for(const [a,b,c] of triangles)g.indices[material].push(offset+a,offset+b,offset+c);
  if(building){
    for(const ring of rings)for(let i=0;i<ring.length;i++){
      const a=ring[i],b=ring[(i+1)%ring.length];
      const bottom=f.minHeight>0?base+f.minHeight:Math.max(0,Math.min(base,sample(a.x,a.y),sample(b.x,b.y)))-.3;
      const j=vertex(g,a.x,bottom,-a.y);
      vertex(g,b.x,bottom,-b.y);vertex(g,a.x,base+f.height,-a.y);vertex(g,b.x,base+f.height,-b.y);
      g.indices[material].push(j,j+2,j+1,j+1,j+2,j+3);
    }
  }
  g.counts[f.kind]++;
}
function stroke(g,f,material,width,step=80){
  // Segment and road widths come from tags where available; other widths are cartographic estimates.
  let added=false;
  for(let i=1;i<f.ring.length;i++){
    const a=f.ring[i-1],b=f.ring[i],len=Math.hypot(b[0]-a[0],b[1]-a[1]);
    if(!len)continue;
    const nx=-(b[1]-a[1])/len*width/2,ny=(b[0]-a[0])/len*width/2;
    const pieces=Math.max(1,Math.ceil(len/step));
    for(let j=0;j<pieces;j++){
      const p=[a[0]+(b[0]-a[0])*j/pieces,a[1]+(b[1]-a[1])*j/pieces];
      const q=[a[0]+(b[0]-a[0])*(j+1)/pieces,a[1]+(b[1]-a[1])*(j+1)/pieces];
      const corners=[[p[0]+nx,p[1]+ny],[p[0]-nx,p[1]-ny],[q[0]+nx,q[1]+ny],[q[0]-nx,q[1]-ny]];
      const offset=g.positions.length/3;
      for(const [x,y] of corners)vertex(g,x,Math.max(0,sample(x,y))+(f.kind==='aeroway'?1.4:1),-y);
      g.indices[material].push(offset,offset+1,offset+2,offset+1,offset+3,offset+2);
    }
    added=true;
  }
  if(added)g.counts[f.kind]++;
}
// scale: metres per Int16 unit (0.5 detail, 2 overview); 1 keeps Float32.
function bake(g,scale,out=OUT){
  const quantized=scale!==1;
  // Flat shading permits sharing roof/wall vertices. Quantize before deduping,
  // avoiding redundant coordinates while preserving half-metre map positions.
  const unique=[],remap=[],lookup=new Map();
  for(let i=0;i<g.positions.length;i+=3){
    const p=g.positions.slice(i,i+3).map(v=>quantized?Math.round(v/scale)*scale:v);
    const key=p.join(',');let index=lookup.get(key);
    if(index===undefined){index=unique.length/3;lookup.set(key,index);unique.push(...p);}
    remap.push(index);
  }
  g.positions=unique;g.indices=g.indices.map(part=>part.map(i=>remap[i]));
  const count=g.positions.length/3, groups=[];let total=0;
  for(let i=0;i<5;i++){if(g.indices[i].length)groups.push([total,g.indices[i].length,i]);total+=g.indices[i].length;}
  const positions=quantized?Int16Array.from(g.positions,v=>{
    const q=Math.round(v/scale);if(q< -32768||q>32767)throw Error('Mapped geometry exceeds tile quantization bounds');return q;
  }):Float32Array.from(g.positions);
  // TMS2 stores Int16 positions as per-axis deltas (wrapping) and indices as
  // zigzag deltas: same mesh, about 60% smaller once gzipped. The console undoes both.
  if(quantized)for(let i=positions.length-1;i>=3;i--)positions[i]-=positions[i-3];
  const start=16+groups.length*12;
  const indexOffset=(start+positions.byteLength+3)&~3;
  const buffer=Buffer.alloc(indexOffset+total*4);
  buffer.writeUInt32LE(0x32534d54,0);buffer.writeUInt32LE(count,4);buffer.writeUInt32LE(total,8);buffer.writeUInt32LE(groups.length,12);
  let at=16;for(const group of groups)for(const value of group){buffer.writeUInt32LE(value,at);at+=4;}
  Buffer.from(positions.buffer).copy(buffer,start);
  let prev=0;at=indexOffset;
  for(const part of g.indices)for(const index of part){const d=index-prev;prev=index;buffer.writeUInt32LE(((d<<1)^(d>>31))>>>0,at);at+=4;}
  const hash=createHash('sha256').update(buffer).digest('hex');
  const compressed=gzipSync(buffer,{level:9,mtime:0});
  const file=`${hash.slice(0,16)}.bin.gz`;writeFileSync(join(out,file),compressed);
  return {file,sha256:hash,bytes:buffer.length,compressedBytes:compressed.length,compression:'gzip',origin:g.origin,scale,bounds:g.bounds,counts:g.counts};
}
// Input: a folder of 64 km cell files (one feature per line) plus areas.json.
// Each cell is baked and released before the next, bounding memory island-wide.
export { geometry, polygon, bake };

export function buildMappedStructures(folder=process.argv[2]) {

const input=JSON.parse(readFileSync(join(folder,'areas.json')));
mkdirSync(OUT,{recursive:true});
const entries=[],overviews=[],featureIndex=[];
let parentOutlines=0, skipped=0;
const area=f=>Math.abs(f.ring.reduce((sum,p,i)=>{const q=f.ring[(i+1)%f.ring.length];return sum+p[0]*q[1]-q[0]*p[1];},0))/2;
for(const name of readdirSync(folder).filter(n=>n.startsWith('cell-')).sort()){
  const features=readFileSync(join(folder,name),'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l));
  const [cx,cy]=name.slice(5,-7).split('_').map(Number);
  const tiles=new Map(),overview=geometry([cx*64000+32000,cy*64000+32000]);
  // A parent outline plus its mapped building parts would fill the stepped skyline with a duplicate block.
  const partCells=new Map();
  for(const f of features)if(f.part){const p=center(f),key=`${Math.floor(p[0]/200)},${Math.floor(p[1]/200)}`;if(!partCells.has(key))partCells.set(key,[]);partCells.get(key).push(p);}
  for(const f of features){
    const p=center(f);
    if(f.kind==='building'&&!f.part){
      const xs=f.ring.map(p=>p[0]),ys=f.ring.map(p=>p[1]);let hasPart=false;
      for(let x=Math.floor(Math.min(...xs)/200);x<=Math.floor(Math.max(...xs)/200)&&!hasPart;x++)
        for(let y=Math.floor(Math.min(...ys)/200);y<=Math.floor(Math.max(...ys)/200)&&!hasPart;y++)
          hasPart=(partCells.get(`${x},${y}`)??[]).some(p=>inside(f.ring,p));
      if(hasPart){parentOutlines++;continue;}
    }
    const x=Math.floor(p[0]/8000),y=Math.floor(p[1]/8000),key=`${x}-${y}`,origin=[x*8000+4000,y*8000+4000];
    if(f.ring.some(p=>Math.abs(p[0]-origin[0])>16000||Math.abs(p[1]-origin[1])>16000)){skipped++;continue;}
    if(!tiles.has(key))tiles.set(key,geometry(origin));
    const g=tiles.get(key);
    const material=f.kind==='building'?0:f.kind==='road'?1:f.kind==='urban'?4:f.subtype==='runway'?2:3;
    if(f.polygon)polygon(g,f,material,f.kind==='building');else stroke(g,f,material,f.width);
    // Regional views: built-up areas, airfields, the road network down to
    // tertiary, and large or tall structures.
    const massing=f.kind==='building'&&(f.height>=40||area(f)>=1500);
    const network=f.kind==='road'&&['motorway','trunk','primary','secondary','tertiary'].includes(f.subtype);
    if(f.kind==='urban'||f.kind==='aeroway'||massing||network){
      if(f.polygon)polygon(overview,f,material,massing);else stroke(overview,f,material,f.width,600);
    }
    if(f.name&&f.kind==='building'&&(f.height>100||f.name.includes('101')))featureIndex.push({id:f.id,name:f.name,position:[...p,Math.max(0,sample(...p))],height:f.height,heightSource:f.heightSource,part:f.part});
  }
  for(const [id,g] of tiles)if(g.positions.length)entries.push({id,...bake(g,.5)});
  if(overview.positions.length)overviews.push({id:`overview-${cx}-${cy}`,...bake(overview,2)});
  tileCache.clear();
  console.error(`${name}: ${features.length} features, ${tiles.size} tiles`);
}
const manifest={version:1,provider:'OpenStreetMap contributors',license:'ODbL-1.0',attribution:'© OpenStreetMap contributors',
  attributionUrl:'https://www.openstreetmap.org/copyright',derivedDatabaseLicense:'https://opendatacommons.org/licenses/odbl/1-0/',
  heightNote:'Tagged heights used when available; levels × 3 m and untagged 6/12 m heights are estimates. Road/runway widths without tags are estimates. Footprints follow mapped geometry; terrain is regional, not a surveyed city model.',
  sources:'sources.json',overview:null,overviews,tiles:entries,
  areas:input.areas.map(({name,kind,origin,features,statistics})=>({name,kind,center:origin,statistics,features:typeof features==='number'?features:features.length})),
  landmarks:featureIndex,parentOutlinesReplacedByParts:parentOutlines,oversizeFeaturesSkipped:skipped};
const raw=JSON.stringify(manifest);
// Drop meshes from earlier revisions.
const live=new Set([...entries,...overviews].map(e=>e.file));
for(const n of readdirSync(OUT))if(/^[a-f0-9]{16}\.bin(\.gz)?$/.test(n)&&!live.has(n))unlinkSync(join(OUT,n));
manifest.revision=createHash('sha256').update(raw).digest('hex').slice(0,16);
writeFileSync(join(OUT,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
writeFileSync(join(OUT,'ATTRIBUTION.md'),'# OpenStreetMap structures\n\n© OpenStreetMap contributors. Data and this derived geometry database are licensed under ODbL 1.0.\n\nhttps://www.openstreetmap.org/copyright\nhttps://opendatacommons.org/licenses/odbl/1-0/\n\n'+manifest.heightNote+'\n\nSource query receipts, acquisition times, database timestamps and SHA-256 checksums are in sources.json. Original responses are retained under .terrain-import/osm-taiwan in the authoring workspace. Compact geometry is the distributed derived database; public OSM IDs for named landmarks remain in manifest.json.\n');
console.log(JSON.stringify({tiles:entries.length,bytes:entries.reduce((s,e)=>s+e.bytes,0),overviewBytes:overviews.reduce((s,e)=>s+e.compressedBytes,0),compressed:[...entries,...overviews].reduce((s,e)=>s+e.compressedBytes,0),landmarks:featureIndex.length,parentOutlines,skipped,counts:entries.reduce((s,e)=>{for(const [k,v]of Object.entries(e.counts))s[k]=(s[k]??0)+v;return s;},{})}));

}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildMappedStructures();
