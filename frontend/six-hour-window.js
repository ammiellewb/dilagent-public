'use strict';
class SixHourWindow extends HTMLElement {
  connectedCallback() {
    if (this.querySelector('svg')) return;
    this.hour = 6;
    this.rows = [];
    this.innerHTML = `<div class="window-readout"><span>Troponin · ng/L</span><small>Cutoff</small><output>06:00</output></div>
      <svg viewBox="0 0 620 150" role="img" aria-label="Troponin measurements during the first six hours"></svg>
      <div class="window-controls"><button type="button" aria-label="Play the six-hour window">▶ Play</button><input type="range" aria-label="Evidence cutoff in hours" min="0" max="6" step=".05" value="6"></div><p class="window-caption"></p>`;
    this.querySelector('input').oninput = e=>{this.stop();this.hour=Number(e.target.value);this.paint();};
    this.querySelector('button').onclick=()=>this.frame?this.stop():this.play();
    this.paint();
  }
  setReadings(rows) {
    const key=JSON.stringify(rows.map(o=>[o.value,o.takenAt,o.availableAt]));
    if (key===this.key) return;
    this.key=key; this.rows=rows; this.paint();
    if (!this.revealed && rows.length && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.revealed=true;
      this.querySelector('svg').animate([{clipPath:'inset(0 100% 0 0)'},{clipPath:'inset(0 0 0 0)'}],{duration:950,easing:'ease-out'});
    }
  }
  play() {
    if (this.hour>=6) this.hour=0;
    const start=performance.now()-this.hour*1200;
    const tick=now=>{
      if (!this.isConnected || document.hidden) return this.stop();
      const next=Math.min(6,Math.floor((now-start)/60)/20);
      if (this.hour!==next) {this.hour=next;this.paint();}
      if (next>=6) return this.stop();
      this.frame=requestAnimationFrame(tick);
    };
    this.querySelector('button').textContent='Ⅱ Pause';
    this.querySelector('button').setAttribute('aria-label','Pause the six-hour window');
    this.frame=requestAnimationFrame(tick);
  }
  stop() {
    cancelAnimationFrame(this.frame); this.frame=0;
    const b=this.querySelector('button');
    if(b){b.textContent='▶ Play';b.setAttribute('aria-label','Play the six-hour window');}
  }
  disconnectedCallback(){this.stop();}
  paint() {
    const svg=this.querySelector('svg');
    if (!svg) return;
    const t=this.hour, rows=this.rows.filter(o=>o.availableAt<=t);
    const top=Math.max(1,...rows.map(o=>o.value))*1.2;
    const x=h=>24+95*h, y=v=>112-86*v/top;
    const minutes=Math.round(t*60);
    const clock=String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0');
    this.querySelector('output').textContent=clock;
    const slider=this.querySelector('input');
    slider.value=t;slider.setAttribute('aria-valuetext',clock+' after arrival');
    const ticks=Array.from({length:7},(_,h)=>`<line class="w-grid" x1="${x(h)}" x2="${x(h)}" y1="16" y2="113"/><text class="w-axis" x="${x(h)}" y="140" text-anchor="middle">${h===0?'0 h':h+' h'}</text>`).join('');
    const dots=rows.map((o,i)=>`<circle class="w-point" cx="${x(o.takenAt)}" cy="${y(o.value)}" r="5"><title>${o.value} ng/L, collected +${o.takenAt} h, available +${o.availableAt} h</title></circle>${i===0||i===rows.length-1?`<text class="w-value" x="${x(o.takenAt)}" y="${y(o.value)-11}" text-anchor="middle">${o.value}</text>`:''}`).join('');
    svg.innerHTML=`${ticks}<path class="w-base" d="M24 113H594"/><line class="w-cutoff" x1="${x(t)}" x2="${x(t)}" y1="8" y2="118"/><polyline class="w-trace" points="${rows.map(o=>x(o.takenAt)+','+y(o.value)).join(' ')}"/>${dots}`;
    const latest=rows.at(-1);
    this.querySelector('.window-caption').textContent=latest?rows.length+' available '+(rows.length===1?'sample':'samples')+' · Latest collected result '+latest.value+' ng/L':'No timed troponin results available at this cutoff.';
  }
}
customElements.define('six-hour-window',SixHourWindow);
