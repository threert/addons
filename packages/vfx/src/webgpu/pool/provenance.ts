import { check } from '../../error.ts'
import { seedOf } from '../../model.ts'
import type { Provenance } from '../../execution/provenance.ts'
import type { LaunchFrame } from '../lifecycle/launch.ts'

/** Match ParticleEvent.id and the scheduler's $particle/... event id.
 * No particle or parent event data has to cross the host boundary. */
export function writeOrigin(words: Uint32Array, at: number, plan: Provenance, pose?: LaunchFrame) {
  if (!plan.depth) return
  const offset = at + 32
  if (pose?.track !== undefined) {
    check(plan.tracks.includes(pose.track), '/pool/emit', 'unknown listener track')
    const suffix = '/' + pose.track + '/0@'
    words[at + 2] = suffix.length
    for (let i = 0; i < suffix.length; i++) words[offset + i] = suffix.charCodeAt(i)
  } else {
    check(pose?.source, '/pool/emit', 'missing particle event identity')
    const { id, startUs } = pose.source
    const prefix = id + '@' + startUs + '/'
    for (let i = 0; i < plan.depth; i++) words[offset + i] = seedOf(plan.prefix.repeat(i + 1) + prefix)
    if (plan.depth > 1) {
      words[offset + plan.depth] = Math.floor(startUs / 1e6)
      words[offset + plan.depth + 1] = startUs % 1e6
    }
  }
}

function append(text: string) {
  return Array.from(text, c => 'h=hashCharacter(h,' + c.charCodeAt(0) + 'u);').join('')
}

// seedOf consumes UTF-16 code units. Numeric path segments have no leading
// zeros, including the first particle and contact ordinal of each occurrence.
const hashing = `
fn hashCharacter(h:u32,c:u32)->u32 {return (h^c)*16777619u;}
fn hashNumber(initial:u32,n:u32)->u32 {
  var h=initial;
  var divisor=1u;
  while(divisor<=n/10u){divisor*=10u;}
  while(divisor!=0u){
    h=hashCharacter(h,48u+(n/divisor)%10u);
    divisor/=10u;
  }
  return h;
}
fn eventSeed(initial:u32,kind:u32,hits:u32)->u32 {
  var h=initial;
  if(kind==0u){${append(':birth')}}
  else if(kind==1u){${append(':contact/')}h=hashNumber(h,hits);}
  else {${append(':death')}}
  return h;
}
fn hashClock(initial:u32,seconds:u32,micros:u32)->u32 {
  if(seconds==0u){return hashNumber(initial,micros);}
  var h=hashNumber(initial,seconds);
  for(var d=100000u;d!=0u;d/=10u){
    h=hashCharacter(h,48u+(micros/d)%10u);
  }
  return h;
}
fn keyWord(at:u32,i:u32)->u32{return words[at+8u+i/4u][i%4u];}`

export function originCode(plan?: Provenance, scheduled = false) {
  const depth = plan?.depth ?? 0
  const type = plan ? 'array<u32,' + 4 * plan.columns + '>' : ''
  const host = plan
    ? `
  var origin:${type};
  origin[0]=index;${
    depth
      ? `
  for(var k=0u;k<${depth}u;k++){
    origin[k+2u]=hashNumber(keyWord(at,k),index);
  }`
      : ''
  }${
    depth > 1
      ? `
  origin[${depth + 2}]=keyWord(at,${depth}u);
  origin[${depth + 3}]=keyWord(at,${depth + 1}u);`
      : ''
  }`
    : ''
  const device = plan
    ? `
  var origin:${type};
  origin[0]=i%words[at].x;
  let eventTime=vec2u(sourceLog[16u*sourceCapacity()+sourceIndex],sourceLog[17u*sourceCapacity()+sourceIndex]);
  let birthTime=${scheduled ? 'occurrenceTime(eventTime,occurrence)' : 'eventTime'};
  let seconds=birthTime.x;
  let micros=birthTime.y;${
    depth
      ? `
  let length=words[at].z;
  for(var k=0u;k<${depth}u;k++){
    var h=sourceLog[(18u+k)*sourceCapacity()+sourceIndex];
    for(var c=0u;c<length${scheduled ? '-2u' : ''};c++){h=hashCharacter(h,keyWord(at,c));}
    ${scheduled ? 'h=hashCharacter(hashNumber(h,occurrence),64u);' : ''}
    h=hashCharacter(hashClock(h,seconds,micros),47u);
    origin[k+2u]=hashNumber(h,origin[0]);
  }`
      : ''
  }${
    depth > 1
      ? `
  origin[${depth + 2}]=seconds;
  origin[${depth + 3}]=micros;`
      : ''
  }`
    : ''
  return {
    helpers: depth ? hashing : '',
    member: plan ? 'origin:' + type + ',' : '',
    args: plan ? ',origin:' + type : '',
    host,
    device,
    call: plan ? ',origin' : '',
    local: plan ? 'origin[0]' : 'index',
    assign: plan ? 'p.origin=origin;' : '',
    seed: depth ? 'eventSeed(source.origin[2],kind,source.origin[1])' : '0u',
    // All public event rows precede these private, column-major hashes.
    // Consumers read one fewer level than the producer needed to retain.
    extra: depth
      ? `
    let birth=${depth > 1 ? `vec2u(source.origin[${depth + 2}],source.origin[${depth + 3}])` : 'cohortBirth(source.identity)'};
    let fractional=birth.y+u32(floor(fract(age)*1.e6+.5));
    logRows.descendants[slot]=birth.x+u32(age)+fractional/1000000u;
    logRows.descendants[EVENT_CAP+slot]=fractional%1000000u;
    for(var k=1u;k<${depth}u;k++){
      logRows.descendants[(k+1u)*EVENT_CAP+slot]=eventSeed(source.origin[k+2u],kind,source.origin[1]);
    }`
      : '',
  }
}
