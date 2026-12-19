// Loopera pura: todo el audio vive en este hilo (sample exacto, sin timers).
function sc(m){const a=m<0?-m:m;if(a<0.85)return m;const y=0.85+0.15*Math.tanh((a-0.85)/0.15);return m<0?-y:y;}
class Looper extends AudioWorkletProcessor{
  constructor(){
    super();
    this.st=0;            // 0 libre, 1 grabando base, 2 sonando, 3 grabando capa, 4 calibrando
    this.base=null;this.wr=0;this.L=0;this.ph=0;
    this.layers=[];this.cur=null;this.spares=[];
    this.rt=Math.round(sampleRate*0.11);
    this.mon=0;this.clk=0;this.lq=-1;this.cn=1e9;this.ca=0;this.cf=1000;this.blk=0;this.pk=0;this.cal=null;this.prevSt=0;this.act=[];
    this.port.onmessage=e=>this.msg(e.data);
    this.port.postMessage({ev:'ready'});
  }
  state(){this.port.postMessage({ev:'state',st:this.st,L:this.L,mutes:this.layers.map(l=>l.mute)});}
  need(){
    if(this.st>=2&&this.spares.length<1)this.port.postMessage({ev:'need',what:'spare',n:this.L});
    if(this.st===0&&!this.base)this.port.postMessage({ev:'need',what:'base'});
  }
  peaks(i){
    const l=this.layers[i];if(!l)return;const B=96,L=this.L,p=new Float32Array(B);
    for(let b=0;b<B;b++){const s=Math.floor(b*L/B),e=Math.floor((b+1)*L/B);let m=0;for(let k=s;k<e;k++){const v=l.buf[k]<0?-l.buf[k]:l.buf[k];if(v>m)m=v;}p[b]=m;}
    this.port.postMessage({ev:'peaks',i,p},[p.buffer]);
  }
  finish(){
    const L=this.wr;
    if(L<Math.floor(sampleRate*0.25)){this.wr=0;this.st=0;this.state();return;}
    this.L=L;this.layers=[{buf:this.base.subarray(0,L),mute:false}];this.base=null;this.ph=0;this.lq=-1;this.st=2;
    this.peaks(0);this.state();this.need();
  }
  tap(){
    if(this.st===0){if(!this.base){this.need();return;}this.wr=0;this.st=1;this.state();}
    else if(this.st===1){this.finish();}
    else if(this.st===2){
      const buf=this.spares.pop();
      if(!buf){this.need();return;}
      this.cur={buf,mute:false};this.layers.push(this.cur);this.st=3;this.state();this.need();
    }else if(this.st===3){
      this.peaks(this.layers.length-1);this.cur=null;this.st=2;this.state();
    }
  }
  clear(){
    this.st=0;this.layers=[];this.cur=null;this.L=0;this.ph=0;this.wr=0;this.spares=[];this.base=null;
    this.state();this.need();
  }
  undo(){
    if(this.st===1){this.wr=0;this.st=0;this.state();return;}
    if(this.st===3){this.layers.pop();this.cur=null;this.st=2;this.state();this.need();return;}
    if(this.st===2){if(this.layers.length>1){this.layers.pop();this.state();}else this.clear();}
  }
  exportMix(){
    const L=this.L,m=new Float32Array(L);
    for(const l of this.layers){if(l.mute)continue;const b=l.buf;for(let i=0;i<L;i++)m[i]+=b[i];}
    for(let i=0;i<L;i++)m[i]=sc(m[i]);
    this.port.postMessage({ev:'export',data:m,sr:sampleRate},[m.buffer]);
  }
  msg(d){
    switch(d.cmd){
      case 'base':this.base=d.buf;this.wr=0;break;
      case 'spare':if(this.spares.length<2)this.spares.push(d.buf);break;
      case 'tap':this.tap();break;
      case 'undo':this.undo();break;
      case 'clear':this.clear();break;
      case 'mute':{const l=this.layers[d.i];if(l){l.mute=!l.mute;this.state();}break;}
      case 'rt':this.rt=Math.max(0,Math.round(d.v));break;
      case 'mon':this.mon=d.v?1:0;break;
      case 'click':this.clk=d.v?1:0;this.lq=-1;break;
      case 'export':if(this.L)this.exportMix();break;
      case 'calib':if(this.st===0||this.st===2){this.prevSt=this.st;this.st=4;this.cal={c:0,k:0,d:[],noise:0,thr:0,found:false};this.state();}break;
    }
  }
  pcal(inp,o0,o1,n){
    const C=this.cal,sr=sampleRate,gap=Math.floor(sr*0.9),first=Math.floor(sr*0.6),win=Math.floor(sr*0.25);
    for(let i=0;i<n;i++){
      const x=inp?(inp[i]<0?-inp[i]:inp[i]):0;let o=0;
      const pos=C.c-(first+C.k*gap);
      if(pos>=-win&&pos<0&&x>C.noise)C.noise=x;
      if(pos===0){C.found=false;C.thr=Math.max(0.02,C.noise*4);}
      if(pos>=0&&pos<144)o=0.9*Math.sin(2*Math.PI*3000*pos/sr)*(pos<8?pos/8:Math.exp(-pos/50));
      if(pos>=0&&!C.found&&pos<sr*0.5&&x>C.thr){C.found=true;C.d.push(pos);}
      o0[i]=o;o1[i]=o;
      if(pos===gap-1){C.k++;C.noise=0;}
      C.c++;
    }
    if(C.k>=5){
      const d=C.d.slice().sort((a,b)=>a-b);
      const ms=d.length>=3?d[d.length>>1]/sr*1000:null;
      this.st=this.prevSt;this.cal=null;
      this.port.postMessage({ev:'calib',ms,n:d.length});this.state();
    }
    return true;
  }
  process(inputs,outputs){
    const out=outputs[0],o0=out[0],o1=out[1]||out[0],n=o0.length;
    const inp=inputs[0]&&inputs[0][0];
    const st=this.st;
    if(st===4)return this.pcal(inp,o0,o1,n);
    const mon=this.mon;let pk=this.pk;
    if(st===1){
      const b=this.base;let w=this.wr;
      for(let i=0;i<n;i++){
        const x=inp?inp[i]:0,a=x<0?-x:x;if(a>pk)pk=a;
        if(b&&w<b.length)b[w++]=x;
        const o=mon*x;o0[i]=o;o1[i]=o;
      }
      this.wr=w;
      if(b&&w>=b.length)this.finish();
    }else if(st>=2){
      const act=this.act;act.length=0;
      for(const l of this.layers)if(!l.mute)act.push(l.buf);
      const na=act.length,L=this.L,rt=this.rt,cur=st===3?this.cur.buf:null;let ph=this.ph;
      for(let i=0;i<n;i++){
        const x=inp?inp[i]:0,a=x<0?-x:x;if(a>pk)pk=a;
        let m=mon*x;
        for(let k=0;k<na;k++)m+=act[k][ph];
        if(cur){let idx=(ph-rt)%L;if(idx<0)idx+=L;cur[idx]+=x;}
        let y=sc(m);
        if(this.clk){
          const q=((ph*4)/L)|0;
          if(q!==this.lq){this.lq=q;this.cn=0;this.ca=q===0?1:0.5;this.cf=q===0?1600:1000;}
          if(this.cn<480){y+=0.35*this.ca*Math.sin(6.2831853*this.cf*this.cn/sampleRate)*Math.exp(-this.cn/110);this.cn++;}
        }
        o0[i]=y;o1[i]=y;
        if(++ph>=L)ph=0;
      }
      this.ph=ph;
    }else{
      for(let i=0;i<n;i++){
        const x=inp?inp[i]:0,a=x<0?-x:x;if(a>pk)pk=a;
        const o=mon*x;o0[i]=o;o1[i]=o;
      }
    }
    this.pk=pk;
    if((++this.blk&7)===0){
      this.port.postMessage({ev:'tick',st:this.st,ph:this.ph,L:this.L,wr:this.wr,lv:this.pk});
      this.pk=0;
    }
    return true;
  }
}
registerProcessor('looper',Looper);
