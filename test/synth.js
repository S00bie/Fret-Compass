// Synthetic "band" renderer for testing: strummed guitar + bass + drums + vocal-ish melody.
const SR = 11025;
const NOTE = {C:0,'C#':1,Db:1,D:2,'D#':3,Eb:3,E:4,F:5,'F#':6,Gb:6,G:7,'G#':8,Ab:8,A:9,'A#':10,Bb:10,B:11};
const FORM = {'':[0,4,7],m:[0,3,7],'7':[0,4,7,10],m7:[0,3,7,10],maj7:[0,4,7,11],sus4:[0,5,7],sus2:[0,2,7],'9':[0,4,7,10,14],maj9:[0,4,7,11,14],'13':[0,4,10,14,21],'7sus4':[0,5,7,10],dim:[0,3,6],'7b9':[0,4,7,10,13],m9:[0,3,7,10,14],'6':[0,4,7,9],add9:[0,4,7,14]};
function parse(sym){ const m=sym.match(/^([A-G][#b]?)(.*)$/); const [root,rest]=[m[1],m[2]]; let bass=null, q=rest; if(rest.includes('/')){[q,bass]=rest.split('/');} return {root:NOTE[root],q,bass:bass?NOTE[bass]:null}; }
let seed=12345; function rnd(){ seed=(seed*1664525+1013904223)>>>0; return seed/4294967296; }
function pluck(buf,t0,midi,amp,dur,cents){
  const f=440*Math.pow(2,(midi-69+cents/100)/12), i0=Math.floor(t0*SR), n=Math.floor(dur*SR);
  for(let i=0;i<n&&i0+i<buf.length;i++){ const t=i/SR; let v=0;
    for(let h=1;h<=8;h++){ if(f*h>4500)break; v+=Math.sin(2*Math.PI*f*h*t)/Math.pow(h,1.1)*Math.exp(-t*(2+h*1.2)); }
    buf[i0+i]+=v*amp*Math.min(1,i/80); }
}
// bars: array of [chordSymbolFirstHalf, chordSymbolSecondHalf?]; returns {samples, truth:[chordsPerBar]}
function render(bars,{bpm=96,beats=4,cents=0,drums=true,melody=true,vocal=0.5,guitarAmp=0.3,noise=0.01,clip=0,drift=0}={}){
  const spb=60/bpm, barS=spb*beats, total=bars.length*barS+1.2, buf=new Float32Array(Math.ceil(total*SR));
  bars.forEach((bar,bi)=>{
    const chords=Array.isArray(bar)?bar:[bar]; const per=beats/chords.length;
    chords.forEach((sym,ci)=>{
      const {root,q,bass}=parse(sym), form=FORM[q]; const t0=bi*barS+ci*per*spb;
      // bass
      const bn=bass!=null?bass:root; for(let b=0;b<per;b+=per>=2?2:1) pluck(buf,t0+b*spb,36+((bn-0+12)%12),0.5,spb*Math.min(2,per),cents);
      // strummed guitar: down on each beat with small stagger between strings
      const base=48; const notes=form.map(iv=>{let m=base+root+iv; while(m<base+root)m+=12; return m;});
      for(let b=0;b<per;b++){ notes.forEach((m,k)=>pluck(buf,t0+b*spb+k*0.012,m+(k===0?0:0)+(m<50?12:0),guitarAmp,spb*1.1,cents)); }
      // inner voicing doubled an octave up for body
      notes.slice(1).forEach((m,k)=>pluck(buf,t0+0.03+k*0.01,m+12,guitarAmp*0.5,spb*1.8,cents));
    });
    // drums
    if(drums) for(let b=0;b<beats;b++){ const t=bi*barS+b*spb, i0=Math.floor(t*SR);
      if(b%2===0){ for(let i=0;i<2200&&i0+i<buf.length;i++){const tt=i/SR; buf[i0+i]+=0.8*Math.sin(2*Math.PI*(120*Math.exp(-tt*25)+45)*tt)*Math.exp(-tt*14);} }
      else { for(let i=0;i<2800&&i0+i<buf.length;i++){const tt=i/SR; buf[i0+i]+=(rnd()*2-1)*0.5*Math.exp(-tt*22);} }
      for(let h=0;h<2;h++){ const i1=Math.floor((t+h*spb/2)*SR); for(let i=0;i<500&&i1+i<buf.length;i++) buf[i1+i]+=(rnd()*2-1)*0.18*Math.exp(-i/110); } }
    // vocal-ish melody: sustained notes from the chord scale incl. passing non-chord tones
    if(melody){ const {root}=parse(chords[0]); const sc=[0,2,4,5,7,9,11]; for(let k=0;k<beats;k++){ const deg=sc[Math.floor(rnd()*7)]; const midi=69+((root+deg)%12)-5+(rnd()<.5?0:12)*0; const t0=bi*barS+k*spb, f=440*Math.pow(2,(midi-69+cents/100)/12);
      const i0=Math.floor(t0*SR), n=Math.floor(spb*SR*0.95); for(let i=0;i<n&&i0+i<buf.length;i++){const t=i/SR; buf[i0+i]+=vocal*0.25*(Math.sin(2*Math.PI*f*t+0.4*Math.sin(2*Math.PI*5.5*t))+0.4*Math.sin(2*Math.PI*2*f*t))*Math.min(1,i/300,(n-i)/300);} } }
  });
  // room noise
  for(let i=0;i<buf.length;i++) buf[i]+=(rnd()*2-1)*noise;
  if(clip) for(let i=0;i<buf.length;i++) buf[i]=Math.tanh(buf[i]*clip);
  if(drift){ const n=buf.length, out=new Float32Array(Math.floor(n*1.2)); let pos=0; for(let i=0;i<out.length&&pos<n-1;i++){ const k=Math.floor(pos),f=pos-k; out[i]=buf[k]*(1-f)+buf[k+1]*f; pos+=1+drift*Math.sin(2*Math.PI*i/SR/20);} return {samples:out,sr:SR}; }
  return {samples:buf, sr:SR};
}
module.exports={render,parse,SR};
