/**
 * The water: a hand-written WebGL1 height-field of expanding rings, no library.
 * Browser-only; `createWater` returns null when WebGL is unavailable and the
 * static CSS gradient behind the canvas stays as the fallback.
 */

export interface WaterLook {
  /** Ring strength. */
  amp: number;
  /** Highlight strength on the ring crests. */
  spec: number;
  /** Pull toward a flat tint (0 to 1), used to calm the strip behind the answer. */
  lift: number;
}

/**
 * Worst-case colours text can land on, derived from the shader's own constants
 * (base gradient + the strongest ring and highlight terms at each look). The
 * contrast guard reads these, so a shader edit that breaks 4.5:1 fails a test.
 */
export const WATER_WORST_CASE = {
  strip: { light: "#99ccf0", dark: "#205384" },
  landing: { light: "#99ccf0", dark: "#316ea6" },
} as const;

export const LOOKS = {
  landing: { light: { amp: 1, spec: 1, lift: 0 }, dark: { amp: 0.7, spec: 0.3, lift: 0 } },
  strip: { light: { amp: 0.85, spec: 0.45, lift: 0.24 }, dark: { amp: 0.8, spec: 0.15, lift: 0 } },
} as const satisfies Record<string, Record<"light" | "dark", WaterLook>>;

export interface Water {
  readonly ok: boolean;
  start(percent: number | null): boolean;
  stop(): void;
  still(percent: number): void;
  setPercent(percent: number): void;
  demo(on: boolean): void;
  look(look: WaterLook): void;
  setDark(dark: boolean): void;
  redraw(): void;
  wake(clientX: number, clientY: number, big: boolean): void;
  dispose(): void;
}

const VS = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";

function fragment(n: number): string {
  return `precision highp float;
uniform vec2 uRes;uniform float uT;uniform float uDark;uniform float uAmp;uniform float uSpec;uniform float uLift;uniform vec3 uLc;uniform vec4 uD[${n}];
void main(){
  vec2 q=gl_FragCoord.xy/uRes.y;
  vec2 g=vec2(0.);float h=0.;
  g+=vec2(cos(q.x*5.+uT*.35)*.5+cos(q.y*9.-uT*.27)*.25, cos(q.y*6.+uT*.3)*.5+cos(q.x*8.+uT*.21)*.25)*.012*uAmp;
  for(int i=0;i<${n};i++){
    vec4 d=uD[i];float age=uT-d.z;
    if(age<0.||age>7.)continue;
    vec2 v=q-d.xy;float r=length(v)+1e-4;
    float R=age*.17;float x=r-R;float w=.05+age*.012;
    float env=exp(-x*x/(w*w));
    float amp=d.w*uAmp*exp(-age*.55)/(1.+6.*R)*smoothstep(0.,.25,age+.2);
    float k=190.;
    float s=sin(k*x),c=cos(k*x);
    h+=amp*env*c;
    float dh=amp*env*(-k*s-2.*x/(w*w)*c);
    g+=dh*v/r*.0045;
  }
  vec3 N=normalize(vec3(-g*1.6,1.));
  float L=dot(N.xy,vec2(-.55,.8));
  float spec=pow(max(dot(N,normalize(vec3(-.25,.42,.87))),0.),90.)*uSpec;
  float spec2=pow(max(dot(N,normalize(vec3(.3,-.35,.89))),0.),70.)*uSpec;
  vec2 uv=gl_FragCoord.xy/uRes;
  float depth=clamp(.55+.35*(1.-uv.y)-.25*uv.x+h*.05,0.,1.);
  vec3 col;
  if(uDark<.5){
    vec3 a=vec3(.93,.975,1.),b=vec3(.58,.79,.93);
    col=mix(a,b,depth*.9);
    col+=(L*.55)*vec3(-.2,-.1,.02);
    col+=spec*vec3(1.)*1.1+spec2*vec3(.8,.92,1.)*.5;
    col=mix(col,vec3(1.),clamp(L*.9,0.,.45));
  }else{
    vec3 a=vec3(.035,.13,.22),b=vec3(.012,.04,.09);
    col=mix(a,b,depth);
    col+=max(L,0.)*vec3(.05,.18,.3)*1.8;
    col+=spec*vec3(.55,.8,1.)*.6+spec2*vec3(.3,.55,.85)*.35;
  }
  col=mix(col,uLc,uLift);
  gl_FragColor=vec4(col,1.);
}`;
}

function rnd(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** Drops per second for a chance of rain: still water when dry, steady rain when wet. */
const rateOf = (percent: number): number => 0.12 + Math.pow(percent / 100, 1.5) * 3.6;

/** The scripted rhythm a visitor with no place yet sees: calm, shower, drizzle, calm. */
export function demoPercent(seconds: number): number {
  const cycle = seconds % 30;
  return cycle < 7 ? 15 : cycle < 19 ? 78 : cycle < 25 ? 45 : 15;
}

export function createWater(canvas: HTMLCanvasElement): Water | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl", { antialias: false, alpha: false });
  } catch {
    gl = null;
  }
  if (!gl) return null;
  const ctx = gl;


  let slots = 32;
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  try {
    slots = Math.max(8, Math.min(32, ctx.getParameter(ctx.MAX_FRAGMENT_UNIFORM_VECTORS) - 14));
    const compile = (type: number, source: string) => {
      const shader = ctx.createShader(type)!;
      ctx.shaderSource(shader, source);
      ctx.compileShader(shader);
      if (!ctx.getShaderParameter(shader, ctx.COMPILE_STATUS)) throw new Error(ctx.getShaderInfoLog(shader) ?? "shader");
      return shader;
    };
    const program = ctx.createProgram()!;
    ctx.attachShader(program, compile(ctx.VERTEX_SHADER, VS));
    ctx.attachShader(program, compile(ctx.FRAGMENT_SHADER, fragment(slots)));
    ctx.linkProgram(program);
    if (!ctx.getProgramParameter(program, ctx.LINK_STATUS)) throw new Error("link");
    ctx.useProgram(program);
    const buffer = ctx.createBuffer();
    ctx.bindBuffer(ctx.ARRAY_BUFFER, buffer);
    ctx.bufferData(ctx.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), ctx.STATIC_DRAW);
    const attribute = ctx.getAttribLocation(program, "a");
    ctx.enableVertexAttribArray(attribute);
    ctx.vertexAttribPointer(attribute, 2, ctx.FLOAT, false, 0, 0);
    for (const name of ["uRes", "uT", "uDark", "uD", "uAmp", "uSpec", "uLift", "uLc"]) {
      uniforms[name] = ctx.getUniformLocation(program, name);
    }
  } catch {
    return null;
  }
  const drops = new Float32Array(slots * 4);
  for (let i = 0; i < slots; i++) drops[i * 4 + 2] = -1e4;

  const t0 = performance.now();
  let raf = 0;
  let running = false;
  let rate = 1;
  let target = 1;
  let acc = 0;
  let threshold = 1;
  let last = 0;
  let next = 0;
  let lastPointer: [number, number] | null = null;
  let demoOn = false;
  let stillPercent: number | null = null;
  let dark = false;
  let look: WaterLook = LOOKS.landing.light;

  const clock = () => (performance.now() - t0) / 1000;

  function size() {
    const rect = canvas.getBoundingClientRect();
    const scale = Math.min(0.7, Math.max(0.4, 900 / Math.max(rect.width, 1)));
    const w = Math.max(2, Math.round(rect.width * scale));
    const h = Math.max(2, Math.round(rect.height * scale));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.viewport(0, 0, w, h);
  }

  function add(x: number, y: number, at: number, strength: number) {
    const i = next++ % slots;
    drops[i * 4] = x;
    drops[i * 4 + 1] = y;
    drops[i * 4 + 2] = at;
    drops[i * 4 + 3] = strength;
  }

  function draw(at: number) {
    ctx.uniform2f(uniforms.uRes, canvas.width, canvas.height);
    ctx.uniform1f(uniforms.uT, at);
    ctx.uniform1f(uniforms.uDark, dark ? 1 : 0);
    ctx.uniform1f(uniforms.uAmp, look.amp);
    ctx.uniform1f(uniforms.uSpec, look.spec);
    ctx.uniform1f(uniforms.uLift, look.lift);
    if (dark) ctx.uniform3f(uniforms.uLc, 0.03, 0.09, 0.15);
    else ctx.uniform3f(uniforms.uLc, 0.95, 0.98, 1);
    ctx.uniform4fv(uniforms.uD, drops);
    ctx.drawArrays(ctx.TRIANGLES, 0, 3);
    canvas.classList.add("on");
  }

  function frame(timestamp: number) {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.1, (timestamp - last) / 1000 || 0);
    last = timestamp;
    const at = clock();
    if (demoOn) target = rateOf(demoPercent(at));
    // Ease so the weather never jumps.
    rate += (target - rate) * (1 - Math.exp(-dt / 1.8));
    acc += dt * rate;
    const aspect = canvas.width / canvas.height;
    while (acc >= threshold) {
      acc -= threshold;
      threshold = 0.25 + -Math.log(1 - Math.random()) * 0.85;
      add(Math.random() * aspect, Math.random(), at, 0.7 + Math.random() * 0.6);
    }
    size();
    draw(at);
  }

  const api: Water = {
    get ok() {
      return true;
    },
    start(percent) {
      target = rateOf(percent ?? 15);
      stillPercent = null;
      if (running) return true;
      rate = target;
      running = true;
      last = performance.now();
      const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
      const at = clock();
      for (let i = 0; i < Math.min(6, Math.round(rate * 2) + 1); i++) add(Math.random() * aspect, Math.random(), at - Math.random() * 3, 1);
      raf = requestAnimationFrame(frame);
      return true;
    },
    stop() {
      running = false;
      cancelAnimationFrame(raf);
    },
    still(percent) {
      api.stop();
      stillPercent = percent;
      size();
      const R = rnd(7);
      const aspect = canvas.width / canvas.height;
      const T = 30;
      const count = Math.min(slots, 3 + Math.round((percent / 100) * 13));
      drops.fill(0);
      for (let i = 0; i < slots; i++) drops[i * 4 + 2] = -1e4;
      next = 0;
      for (let i = 0; i < count; i++) add(R() * aspect, R(), T - R() * 4.2, 0.8 + R() * 0.5);
      draw(T);
    },
    setPercent(percent) {
      target = rateOf(percent);
    },
    demo(on) {
      demoOn = on;
    },
    look(next) {
      look = next;
    },
    setDark(value) {
      dark = value;
    },
    redraw() {
      if (!running && stillPercent !== null) api.still(stillPercent);
    },
    wake(clientX, clientY, big) {
      if (!running) return;
      const rect = canvas.getBoundingClientRect();
      const x = (clientX - rect.left) / rect.height;
      const y = 1 - (clientY - rect.top) / rect.height;
      if (big) {
        add(x, y, clock(), 1.3);
        return;
      }
      if (lastPointer && Math.hypot(clientX - lastPointer[0], clientY - lastPointer[1]) < 34) return;
      lastPointer = [clientX, clientY];
      add(x, y, clock(), 0.45);
    },
    dispose() {
      // No loseContext(): React may remount onto this same canvas and would get a dead context.
      api.stop();
    },
  };
  return api;
}
