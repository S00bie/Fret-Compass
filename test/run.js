const W=require('../whisperer.js'), {render,parse}=require('./synth.js');
const songs={
 pop:   {bars:['G','G','C','D','G','Em','C','D','C','G','D','G','G','G','C','D'], opt:{bpm:96}},
 slow:  {bars:['Am','F','C','G','Am','F','C','G','Am','F','C','G'], opt:{bpm:72}},
 fast:  {bars:['D','A','Bm','G','D','A','G','A','D','A','Bm','G'], opt:{bpm:128}},
 waltz: {bars:['C','G','Am','F','C','G','F','C','C','G','Am','F'], opt:{bpm:100,beats:3}},
 detune:{bars:['E','A','B','E','E','A','B','E','C#m','A','B','E'], opt:{bpm:104,cents:35}},
 split: {bars:[['G','D'],['Em','C'],['G','D'],['C','G'],['G','D'],['Em','C'],['G','D'],['C','G']], opt:{bpm:90}},
 jazz:  {bars:['Gmaj7','Em7','Am7','D7','Gmaj7','Em7','Am7','D7','Cmaj7','Am7','Dm7','G7'], opt:{bpm:84}},
 wiz:   {bars:['Gmaj9','Em9','Am9','D13','Gmaj9','Em9','Am9','D13'], opt:{bpm:80}},
};
songs.loudvox={bars:songs.pop.bars,opt:{bpm:96,vocal:1.6}};
songs.noisy={bars:songs.pop.bars,opt:{bpm:96,noise:0.08,vocal:1.0}};
songs.crunch={bars:songs.slow.bars,opt:{bpm:72,clip:6,vocal:0.8}};
songs.drift={bars:songs.fast.bars,opt:{bpm:120,drift:0.04,vocal:0.8}};
songs.nodrum_loud_bass={bars:songs.jazz.bars,opt:{bpm:84,vocal:1.2,drums:false}};
const only=process.argv[2];
(async()=>{
  for(const [name,s] of Object.entries(songs)){
    if(only&&only!==name)continue;
    const beats=s.opt.beats||4;
    const {samples,sr}=render(s.bars,s.opt);
    const t0=Date.now(); const a=await W.analyze(samples,sr); const ms=Date.now()-t0;
    const truth=s.bars.map(b=>(Array.isArray(b)?b:[b]).map(x=>parse(x)));
    console.log(`\n== ${name}: truth ${s.opt.bpm} bpm, ${beats}/4 | found ${a.bpm.toFixed(1)} bpm, ${a.meter.beatsPerBar}/4 off ${a.meter.offset}, key ${a.key.name}, tuning ${a.tuningCents.toFixed(0)}c, ${a.beatTimes.length} beats, ${ms}ms`);
    for(const lvl of [1,2,3]){
      const d=W.decode(a,lvl);
      // score: compare chord at the middle of each true bar/half against the detected chord at that time
      const barS=60/s.opt.bpm*beats; let ok=0,okRoot=0,tot=0, shown=[];
      truth.forEach((bar,bi)=>bar.forEach((tc,ci)=>{
        const tm=bi*barS+(ci+0.5)*barS/bar.length; // mid time
        let bi2=0,bd=1e9; a.beatTimes.forEach((t,i)=>{const dd=Math.abs(t+a.beatPeriod/2-tm); if(dd<bd){bd=dd;bi2=i;}});
        const c=d.chords[bi2]; tot++;
        const trueSym=(Array.isArray(s.bars[bi])?s.bars[bi]:[s.bars[bi]])[ci];
        const reduce=q=>lvl===1?(q.startsWith('m')&&!q.startsWith('maj')?'min':'maj'):q;
        if(c&&!c.none&&c.root===tc.root){ okRoot++;
          const tq=tc.q; const want= lvl===1 ? ((tq.startsWith('m')&&!tq.startsWith('maj'))?'min':'maj') : null;
          if(lvl===1? c.type===want : true) ok++; }
        shown.push(W.chordLabel(c,false,0));
      }));
      console.log(` L${lvl} root-acc ${(100*okRoot/tot).toFixed(0)}%${lvl===1?' triad-acc '+(100*ok/tot).toFixed(0)+'%':''} conf ${W.confidence(a,d)} | ${shown.join(' ')}`);
    }
  }
})();
