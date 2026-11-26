// usage: node makewav.js <song> <out.wav>   (writes 44.1 kHz mono 16-bit, upsampled from the synth's 11.025 kHz)
const {render}=require('./synth.js'); const fs=require('fs');
const songs={pop:{bars:['G','G','C','D','G','Em','C','D','C','G','D','G','G','G','C','D'],opt:{bpm:96}},
 jazz:{bars:['Gmaj7','Em7','Am7','D7','Gmaj7','Em7','Am7','D7','Cmaj7','Am7','Dm7','G7'],opt:{bpm:84}}};
const s=songs[process.argv[2]]; const {samples}=render(s.bars,s.opt); const up=4, n=samples.length*up, out=Buffer.alloc(44+n*2);
let mx=0; for(const v of samples) mx=Math.max(mx,Math.abs(v));
out.write('RIFF',0); out.writeUInt32LE(36+n*2,4); out.write('WAVEfmt ',8); out.writeUInt32LE(16,16); out.writeUInt16LE(1,20); out.writeUInt16LE(1,22);
out.writeUInt32LE(44100,24); out.writeUInt32LE(88200,28); out.writeUInt16LE(2,32); out.writeUInt16LE(16,34); out.write('data',36); out.writeUInt32LE(n*2,40);
for(let i=0;i<n;i++){const k=Math.floor(i/up),f=(i%up)/up,a=samples[k],b=samples[Math.min(k+1,samples.length-1)];out.writeInt16LE(Math.round(((a*(1-f)+b*f)/mx)*0.8*32767),44+i*2);}
fs.writeFileSync(process.argv[3],out);
