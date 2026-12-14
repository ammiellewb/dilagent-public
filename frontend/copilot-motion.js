/* A touch-reactive, closed ribbon. Audio input only modulates it during recording. */
// Optional device tilt is local to the open tab. Recenter when tracking resumes.
const copilotTilt = (() => {
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const type = window.DeviceOrientationEvent;
  let enabled = false, center = null, x = 0, y = 0;
  function sample(event) {
    if (!Number.isFinite(event.beta) || !Number.isFinite(event.gamma)) return;
    center ??= {beta:event.beta, gamma:event.gamma};
    const limit = value => Math.min(.65,Math.max(-.65,value/35));
    x = limit(event.gamma-center.gamma); y = limit(event.beta-center.beta);
  }
  function sync() {
    window.removeEventListener('deviceorientation', sample);
    center=null; x=y=0;
    if(enabled && !motion.matches && !document.hidden) window.addEventListener('deviceorientation', sample);
  }
  document.addEventListener('visibilitychange', sync);
  motion.addEventListener('change', sync);
  return {
    get x(){return x;}, get y(){return y;},
    bind(button, status) {
      button.hidden = !type || !matchMedia('(pointer:coarse)').matches || !window.isSecureContext || motion.matches;
      if(button.hidden) return;
      function label() {
        button.textContent=enabled?'Disable tilt response':'Enable tilt response';
        button.setAttribute('aria-pressed',String(enabled));
      }
      label();
      button.onclick=async()=>{
        button.disabled=true;
        try {
          if(!enabled && type.requestPermission && await type.requestPermission() !== 'granted') {
            status.textContent='Tilt permission was declined.'; return;
          }
          enabled=!enabled; sync(); label();
          status.textContent=enabled?'Tilt your device to move the copilot ribbon.':'';
        } catch {status.textContent='Tilt response is unavailable on this device.';}
        finally {button.disabled=false;}
      };
    }
  };
})();
class CopilotRibbon extends HTMLElement {
  connectedCallback() {
    if (this.canvas) return;
    this.setAttribute('aria-hidden', 'true');
    this.canvas = document.createElement('canvas');
    this.append(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    if (!this.ctx) return;
    this.phase = 0;
    this.fold = 0;
    this.x = this.y = this.targetX = this.targetY = 0;
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)');
    this.events = new AbortController();
    const options = {signal: this.events.signal};
    this.update = () => {
      cancelAnimationFrame(this.frame);
      this.lastTime = null;
      if (!this.visible || document.hidden) return;
      this.frame = requestAnimationFrame(t => this.draw(t));
    };
    this.size = new ResizeObserver(this.update);
    this.size.observe(this);
    this.visibility = new IntersectionObserver(([entry]) => { this.visible = entry.isIntersecting; this.update(); });
    this.visibility.observe(this);
    this.reduced.addEventListener('change', this.update, options);
    document.addEventListener('visibilitychange', this.update, options);
    const surface = this.closest('button') || this;
    surface.addEventListener('pointermove', e => {
      const bounds = surface.getBoundingClientRect();
      this.targetX = (e.clientX - bounds.left) / bounds.width - .5;
      this.targetY = (e.clientY - bounds.top) / bounds.height - .5;
    }, options);
    surface.addEventListener('pointerleave', () => { this.targetX = this.targetY = 0; }, options);
  }
  disconnectedCallback() {
    cancelAnimationFrame(this.frame);
    this.size?.disconnect();
    this.visibility?.disconnect();
    this.events?.abort();
    this.canvas?.remove();
    this.canvas = null;
  }
  draw(time) {
    if (!this.isConnected || !this.visible || document.hidden) return;
    const w = this.clientWidth, h = this.clientHeight;
    const pixel = Math.min(devicePixelRatio || 1, 2);
    const ctx = this.ctx;
    if (this.canvas.width !== Math.round(w*pixel) || this.canvas.height !== Math.round(h*pixel)) {
      this.canvas.width = Math.round(w*pixel); this.canvas.height = Math.round(h*pixel);
    }
    ctx.setTransform(pixel,0,0,pixel,0,0);
    ctx.clearRect(0,0,w,h);
    const elapsed = this.lastTime === null ? 0 : Math.min(64,time-this.lastTime);
    this.lastTime = time;
    const state = this.dataset.state;
    const recording = state === 'recording';
    const processing = ['encoding','transcribing','interpreting','answering','proposing','applying'].includes(state);
    const input = recording ? Number(this.dataset.level || 0) : 0;
    if (!this.reduced.matches) {
      this.phase += elapsed * (processing ? .00082 : recording ? .00065 : .00018);
      const smooth = 1 - Math.exp(-elapsed / 120);
      this.fold += ((processing ? 1 : 0)-this.fold)*smooth;
      this.x += (this.targetX+copilotTilt.x-this.x)*smooth; this.y += (this.targetY+copilotTilt.y-this.y)*smooth;
    } else { this.phase = this.fold = this.x = this.y = 0; }
    const scale = Math.min(w/3.55,h/2.5);
    const twist = this.phase, lean = -.49 + .32*this.fold + .09*Math.sin(twist) + this.y*.4;
    const spin = -.21 + this.x*.5;
    const loops = [];
    for (let i=0;i<54;i++) {
      const a = i/54*Math.PI*2, ca=Math.cos(a), sa=Math.sin(a);
      const path = new Path2D();
      const swell = .35 + .1*Math.sin(2*a+twist) + input*.12;
      for (let j=0;j<=36;j++) {
        const b = j/36*Math.PI*2;
        const radius = 1+swell*Math.cos(b);
        const x = radius*ca, z = radius*sa, y = .32*Math.sin(2*a+twist)+swell*Math.sin(b);
        const py=y*Math.cos(lean)-z*Math.sin(lean);
        const px=x*Math.cos(spin)-py*Math.sin(spin);
        const screenY=x*Math.sin(spin)+py*Math.cos(spin);
        const u=w/2+px*scale,v=h/2+screenY*scale;
        if(j) path.lineTo(u,v); else path.moveTo(u,v);
      }
      loops.push({path,depth:sa});
    }
    loops.sort((a,b)=>a.depth-b.depth);
    ctx.lineWidth=w<180?1:1.25;
    for (const loop of loops) {
      ctx.strokeStyle=loop.depth < -.1 ? '#5d9285' : loop.depth < .45 ? '#94c8ae' : '#caf6c8';
      ctx.stroke(loop.path);
    }
    if (!this.reduced.matches) this.frame=requestAnimationFrame(t=>this.draw(t));
  }
}
customElements.define('copilot-ribbon',CopilotRibbon);
