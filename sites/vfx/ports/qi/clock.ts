// SC/SolarIntake. Keep the non-linear travel clock continuous through full charge.
export const weaveTime = /* wgsl */ `
const TAU_S = 6.2831853;
var<private> AGE:f32;
var<private> POWER:f32;
var<private> FIRE:f32;
var<private> PUSH:f32;
var<private> RISE:f32;
var<private> TAIL:f32;
fn solarTime(clock:vec4f, span:vec4f){
    AGE=clock.x;
    POWER=clock.y;
    FIRE=clock.z;
    PUSH=clock.w;
    TAIL=span.z;
    RISE=span.w;
}
fn sqrS(x:f32) -> f32 { return x*x; }
fn gauss(x:f32) -> f32 { return exp2(-x*x); }
fn hashS(i:f32) -> f32 {
    var q=fract(i*.1031);
    q*=q+33.33;
    q*=q+q;
    return fract(q);
}
fn rotS(p:vec2f,a:f32) -> vec2f {
    let s=sin(a);
    let c=cos(a);
    return vec2f(p.x*c-p.y*s,p.x*s+p.y*c);
}
fn driveS() -> f32 {
    let r=min(AGE,2.4);
    return 1.46*AGE+1.34*r*(AGE-.5*r)/2.4+.18*PUSH;
}
fn beatS() -> f32 {
    let phase=fract(driveS()+.07);
    return gauss((phase-.923)*7.2)+gauss((phase+.077)*7.2);
}
fn packetS(t:f32,j:f32) -> f32 {
    let x=fract(driveS()+.82*t+.32*t*t+j*.112);
    return gauss((x-.86)*9.7)+gauss((x+.14)*9.7);
}
fn onsetS() -> f32 {return AGE*1.55;}
fn launchS(j:f32) -> f32 {return .014+.083*j;}
fn leadS(j:f32) -> f32 {
    let q=saturate((AGE-launchS(j))/.211);
    return .797*(1.-q*(.57+.43*q))-.066;
}
fn wakeS(u:f32,j:f32) -> f32 {
    let d=u-leadS(j);
    return smoothstep(0.,.042,AGE-launchS(j))*smoothstep(-.033,.039,d);
}
fn bowS(u:f32,j:f32) -> f32 {
    let d=u-leadS(j);
    return gauss(d*select(8.2,29.,d<0.))*(1.-smoothstep(.184,.235,AGE-launchS(j)));
}
fn arrivalS() -> f32 {
    return .51*gauss((AGE-.214)*21.)+gauss((AGE-.299)*20.)+.76*gauss((AGE-.38)*24.);
}
fn nucleusS() -> f32 {return .15+.85*smoothstep(.325,.48,onsetS())+.67*arrivalS();}
fn gustClockS() -> f32 {
    let elapsed=max(0.,AGE-.39);
    let accel=min(elapsed,2.01);
    return elapsed*1.32+.36*accel*(elapsed-.5*accel)/2.01;
}
`
