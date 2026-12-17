'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Billboard, OrbitControls, PerformanceMonitor } from '@react-three/drei';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import type { AgentVisualState } from '@nexora/contracts';
import type { ConstellationAgent, PerfSample, SceneProps } from './types';
import { BUDGET_TONE_COLOR, STATE_META, activePathAgents, agentLinks, agentVisual, coreState, linkKey, visibleHandoffs, type AgentVisual } from './derive';
import { computeLayout, type Vec3 } from './layout';

/* ------------------------------------------------------------------ constants */
const BG = '#090C12';
const GRID_HALF = 16;
const GRID_STEP = 2;
const FLOOR_Y = -2.7;
const MAX_PARTICLES = 256;
const PARTICLES_PER_HANDOFF = 8;
const DEFAULT_CAM = new THREE.Vector3(0, 5.2, 12.2);
const ORIGIN = new THREE.Vector3(0, 0, 0);

const col = (c: string, fallback = '#8E9CAE') => { try { return new THREE.Color(c); } catch { return new THREE.Color(fallback); } };
const v3 = (p: Vec3) => new THREE.Vector3(p.x, p.y, p.z);

/** Monotonic scene time that only advances while animation is allowed (freezes on pause / reduced motion). */
type TimeRef = { current: number };

function Clock({ animate, time }: { animate: boolean; time: TimeRef }) {
  useFrame((_, dt) => { if (animate) time.current += Math.min(dt, 0.1); });
  return null;
}

/* ------------------------------------------------------------------ static decor (batched) */
function Grid() {
  const { lines, ticks } = useMemo(() => {
    const pos: number[] = []; const colors: number[] = [];
    const base = col('#2a3b50'); const n = Math.round((GRID_HALF * 2) / GRID_STEP) + 1;
    const fade = (x: number, z: number) => Math.max(0, 1 - Math.hypot(x, z) / (GRID_HALF * 1.15));
    const push = (x: number, z: number) => { pos.push(x, 0, z); const f = fade(x, z) * 0.75; colors.push(base.r * f, base.g * f, base.b * f); };
    for (let i = 0; i < n; i++) {
      const c = -GRID_HALF + i * GRID_STEP;
      for (let j = 0; j < n - 1; j++) {
        const a = -GRID_HALF + j * GRID_STEP; const b = a + GRID_STEP;
        push(c, a); push(c, b); push(a, c); push(b, c);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    return { lines: g, ticks: n * n };
  }, []);
  const inst = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = inst.current; if (!m) return;
    const d = new THREE.Object3D(); const c = new THREE.Color(); let k = 0;
    const n = Math.round((GRID_HALF * 2) / GRID_STEP) + 1;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const x = -GRID_HALF + i * GRID_STEP; const z = -GRID_HALF + j * GRID_STEP;
      d.position.set(x, 0.002, z); d.updateMatrix(); m.setMatrixAt(k, d.matrix);
      const f = Math.max(0, 1 - Math.hypot(x, z) / (GRID_HALF * 1.15)); c.set('#5EEAD4').multiplyScalar(0.18 + f * 0.55); m.setColorAt(k, c); k++;
    }
    m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, []);
  useEffect(() => () => lines.dispose(), [lines]);
  return (
    <group position={[0, FLOOR_Y, 0]}>
      <lineSegments geometry={lines}><lineBasicMaterial vertexColors transparent opacity={0.7} /></lineSegments>
      <instancedMesh ref={inst} args={[undefined, undefined, ticks]} frustumCulled={false}>
        <boxGeometry args={[0.11, 0.012, 0.11]} /><meshBasicMaterial toneMapped={false} />
      </instancedMesh>
    </group>
  );
}

function OrbitalRings({ radius }: { radius: number }) {
  const geom = useMemo(() => {
    const pos: number[] = []; const colors: number[] = [];
    const rings = [{ r: radius * 0.55, tilt: 0.0, c: '#2e4a63' }, { r: radius * 1.0, tilt: 0.1, c: '#26405a' }, { r: radius * 1.32, tilt: -0.07, c: '#1d3248' }];
    const seg = 128; const m = new THREE.Matrix4(); const a = new THREE.Vector3(); const b = new THREE.Vector3();
    for (const ring of rings) {
      m.makeRotationX(ring.tilt); const c = col(ring.c);
      for (let i = 0; i < seg; i++) {
        if (i % 8 >= 6) continue; // dashed look; still one batched draw call
        const t0 = (i / seg) * Math.PI * 2; const t1 = ((i + 1) / seg) * Math.PI * 2;
        a.set(Math.cos(t0) * ring.r, 0, Math.sin(t0) * ring.r * 0.82).applyMatrix4(m);
        b.set(Math.cos(t1) * ring.r, 0, Math.sin(t1) * ring.r * 0.82).applyMatrix4(m);
        pos.push(a.x, a.y, a.z, b.x, b.y, b.z); colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    return g;
  }, [radius]);
  useEffect(() => () => geom.dispose(), [geom]);
  return <lineSegments geometry={geom}><lineBasicMaterial vertexColors transparent opacity={0.8} /></lineSegments>;
}

/* ------------------------------------------------------------------ core */
function Core({ replayStatus, time }: { replayStatus: ReturnType<typeof coreState>; time: TimeRef }) {
  const outer = useRef<THREE.Mesh>(null); const mid = useRef<THREE.Mesh>(null); const inner = useRef<THREE.Mesh>(null);
  const innerMat = useRef<THREE.MeshStandardMaterial>(null);
  const color = useMemo(() => col(replayStatus.color), [replayStatus.color]);
  useFrame(() => {
    const t = time.current;
    // slow rotation ONLY while a run is genuinely in progress
    const spin = replayStatus.pulsing ? t : 0;
    if (outer.current) { outer.current.rotation.set(spin * 0.12, spin * 0.17, 0); }
    if (mid.current) { mid.current.rotation.set(-spin * 0.2, spin * 0.1, spin * 0.05); }
    if (inner.current) { const s = replayStatus.pulsing ? 1 + Math.sin(t * 2.6) * 0.045 : 1; inner.current.scale.setScalar(s); }
    if (innerMat.current) innerMat.current.emissiveIntensity = replayStatus.pulsing ? 0.85 + Math.sin(t * 2.6) * 0.25 : 0.5;
  });
  return (
    <group>
      <mesh ref={outer}><icosahedronGeometry args={[1.75, 1]} /><meshBasicMaterial color={color} wireframe transparent opacity={0.42} toneMapped={false} /></mesh>
      <mesh ref={mid}><icosahedronGeometry args={[1.25, 0]} /><meshBasicMaterial color="#60A5FA" wireframe transparent opacity={0.35} toneMapped={false} /></mesh>
      <mesh ref={inner}>
        <icosahedronGeometry args={[0.72, 0]} />
        <meshStandardMaterial ref={innerMat} color="#0d1a26" emissive={color} emissiveIntensity={0.5} flatShading roughness={0.35} metalness={0.4} />
      </mesh>
    </group>
  );
}

/* ------------------------------------------------------------------ connections */
interface Seg { a: THREE.Vector3; b: THREE.Vector3; color: THREE.Color }

function Connections({ segs }: { segs: Seg[] }) {
  const geom = useMemo(() => {
    const pos = new Float32Array(segs.length * 6); const colors = new Float32Array(segs.length * 6);
    segs.forEach((s, i) => {
      pos.set([s.a.x, s.a.y, s.a.z, s.b.x, s.b.y, s.b.z], i * 6);
      colors.set([s.color.r, s.color.g, s.color.b, s.color.r, s.color.g, s.color.b], i * 6);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return g;
  }, [segs]);
  useEffect(() => () => geom.dispose(), [geom]);
  return <lineSegments geometry={geom} frustumCulled={false}><lineBasicMaterial vertexColors transparent opacity={0.95} toneMapped={false} /></lineSegments>;
}

/* ------------------------------------------------------------------ handoff particles (single pooled InstancedMesh) */
interface Flow { from: THREE.Vector3; to: THREE.Vector3 }

function HandoffParticles({ flows, time, animate }: { flows: Flow[]; time: TimeRef; animate: boolean }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const tmp = useMemo(() => new THREE.Vector3(), []);
  const maxFlows = Math.floor(MAX_PARTICLES / PARTICLES_PER_HANDOFF);
  useLayoutEffect(() => {
    const m = mesh.current; if (!m) return; const c = new THREE.Color('#9CC8FF');
    for (let i = 0; i < MAX_PARTICLES; i++) m.setColorAt(i, c);
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, []);
  useFrame(() => {
    const m = mesh.current; if (!m) return;
    const used = Math.min(flows.length, maxFlows);
    let k = 0;
    for (let f = 0; f < used; f++) {
      const { from, to } = flows[f]!;
      for (let i = 0; i < PARTICLES_PER_HANDOFF; i++) {
        // animated: travel along the real from->to link; frozen: evenly spaced markers on the same link
        const t = animate ? (time.current * 0.5 + i / PARTICLES_PER_HANDOFF) % 1 : (i + 0.5) / PARTICLES_PER_HANDOFF;
        tmp.lerpVectors(from, to, t); tmp.y += Math.sin(t * Math.PI) * 0.35;
        dummy.position.copy(tmp); dummy.scale.setScalar(0.55 + Math.sin(t * Math.PI) * 0.9); dummy.updateMatrix(); m.setMatrixAt(k++, dummy.matrix);
      }
    }
    m.count = k; m.instanceMatrix.needsUpdate = true; m.visible = k > 0;
  });
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, MAX_PARTICLES]} frustumCulled={false} visible={false}>
      <icosahedronGeometry args={[0.075, 0]} /><meshBasicMaterial toneMapped={false} />
    </instancedMesh>
  );
}

/* ------------------------------------------------------------------ agents */
function ShapeMeshes({ shape, material, wire }: { shape: string; material: THREE.Material; wire: THREE.Material }) {
  const geo = (() => {
    switch (shape) {
      case 'octahedron': return <octahedronGeometry args={[0.7, 0]} />;
      case 'dodecahedron': return <dodecahedronGeometry args={[0.62, 0]} />;
      case 'torusknot': return <torusKnotGeometry args={[0.4, 0.12, 40, 6, 2, 3]} />;
      case 'box': return <boxGeometry args={[0.85, 0.85, 0.85]} />;
      case 'tetrahedron': return <tetrahedronGeometry args={[0.8, 0]} />;
      case 'torus': return <torusGeometry args={[0.48, 0.19, 10, 24]} />;
      default: return <icosahedronGeometry args={[0.62, 0]} />;
    }
  })();
  if (shape === 'conestack') {
    return (
      <group>
        {[[0.62, 0.5, -0.45], [0.46, 0.5, 0.05], [0.3, 0.5, 0.55]].map(([r, h, y], i) => (
          <group key={i} position={[0, y as number, 0]}>
            <mesh material={material}><coneGeometry args={[r as number, h as number, 6]} /></mesh>
            <mesh material={wire} scale={1.02}><coneGeometry args={[r as number, h as number, 6]} /></mesh>
          </group>
        ))}
      </group>
    );
  }
  const rot: [number, number, number] = shape === 'box' ? [0.6, 0.6, 0] : shape === 'torus' ? [Math.PI / 2.6, 0, 0] : [0, 0, 0];
  return (
    <group rotation={rot}>
      <mesh material={material}>{geo}</mesh>
      <mesh material={wire} scale={1.03}>{geo}</mesh>
    </group>
  );
}

const ringBase = { toneMapped: false, transparent: true, depthWrite: false } as const;

function AgentNode({ agent, index, position, visual, selected, followDim, time, animate, onSelect }: {
  agent: ConstellationAgent; index: number; position: Vec3; visual: AgentVisual; selected: boolean; followDim: boolean; time: TimeRef; animate: boolean; onSelect: (id: string) => void;
}) {
  const group = useRef<THREE.Group>(null);
  const pulseRing = useRef<THREE.Mesh>(null); const pulseMat = useRef<THREE.MeshBasicMaterial>(null);
  const flicker = useRef<THREE.MeshBasicMaterial>(null); const checkpoint = useRef<THREE.Mesh>(null);
  const [hover, setHover] = useState(false);
  const accent = useMemo(() => col(agent.accent, '#5EEAD4'), [agent.accent]);
  const stateColor = useMemo(() => col(visual.color), [visual.color]);
  const body = useMemo(() => new THREE.MeshStandardMaterial({ flatShading: true, roughness: 0.4, metalness: 0.35 }), []);
  const wire = useMemo(() => new THREE.MeshBasicMaterial({ wireframe: true, transparent: true, toneMapped: false }), []);
  useEffect(() => () => { body.dispose(); wire.dispose(); }, [body, wire]);
  useEffect(() => { document.body.style.cursor = hover ? 'pointer' : ''; return () => { document.body.style.cursor = ''; }; }, [hover]);

  const dim = visual.dimmed || followDim;
  useEffect(() => {
    // identity (accent) tints the body; state drives emissive + wire colour
    body.color.set('#0f1a27').lerp(accent, dim ? 0.12 : 0.3);
    body.emissive.copy(visual.state === 'idle' ? accent : stateColor);
    body.emissiveIntensity = visual.state === 'idle' ? (dim ? 0.05 : 0.14) : visual.state === 'completed' ? 0.25 + visual.freshness * 0.5 : 0.55;
    body.opacity = dim ? 0.55 : 1; body.transparent = dim;
    wire.color.copy(visual.state === 'idle' ? accent : stateColor); wire.opacity = dim ? 0.25 : selected || hover ? 0.95 : 0.6;
  }, [body, wire, accent, stateColor, visual.state, visual.freshness, dim, selected, hover]);

  useFrame(() => {
    const t = time.current + index * 0.7;
    if (visual.state === 'running') {
      body.emissiveIntensity = 0.5 + Math.sin(t * 3.2) * 0.22;
      if (pulseRing.current && pulseMat.current) { const p = (t * 0.9) % 1; pulseRing.current.scale.setScalar(1 + p * 0.45); pulseMat.current.opacity = 0.8 * (1 - p); }
    }
    if (visual.state === 'budget_blocked' && flicker.current) flicker.current.opacity = 0.55 + Math.sin(t * 2.2) * 0.2;
    if (visual.state === 'awaiting_approval' && checkpoint.current) checkpoint.current.rotation.y = t * 0.9;
    if (group.current) { const s = selected ? 1.14 : hover ? 1.07 : 1; group.current.scale.x += (s - group.current.scale.x) * 0.25; group.current.scale.y = group.current.scale.z = group.current.scale.x; }
  });

  const arcColor = BUDGET_TONE_COLOR[visual.budgetTone];
  const arc = Math.max(0.001, visual.budgetRatio) * Math.PI * 2;
  const st = visual.state as AgentVisualState;
  return (
    <group position={[position.x, position.y, position.z]}>
      <group ref={group}>
        <ShapeMeshes shape={agent.shape} material={body} wire={wire} />
        {/* inflated invisible hit target */}
        <mesh onClick={(e) => { e.stopPropagation(); onSelect(agent.id); }} onPointerOver={(e) => { e.stopPropagation(); setHover(true); }} onPointerOut={() => setHover(false)}>
          <sphereGeometry args={[1.05, 10, 8]} /><meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
      </group>

      {/* identity base disc + budget arc (used vs limit) */}
      <group position={[0, -0.95, 0]} rotation={[-Math.PI / 2, 0, Math.PI / 2]}>
        <mesh><torusGeometry args={[0.85, 0.012, 4, 64]} /><meshBasicMaterial color="#2a3b50" {...ringBase} opacity={0.9} /></mesh>
        <mesh><torusGeometry args={[0.85, 0.03, 6, 64, arc]} /><meshBasicMaterial color={arcColor} {...ringBase} opacity={dim ? 0.4 : 0.95} /></mesh>
        <mesh position={[0, 0, -0.01]}><circleGeometry args={[0.1, 12]} /><meshBasicMaterial color={accent} toneMapped={false} /></mesh>
      </group>

      {selected && <mesh rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[1.28, 0.01, 4, 6]} /><meshBasicMaterial color="#E8EEF5" {...ringBase} opacity={0.85} /></mesh>}

      {st === 'running' && <mesh ref={pulseRing} rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[1.0, 0.02, 6, 48]} /><meshBasicMaterial ref={pulseMat} color="#5EEAD4" {...ringBase} opacity={animate ? 0.7 : 0.55} /></mesh>}
      {st === 'handoff' && <mesh rotation={[Math.PI / 2.4, 0.3, 0]}><torusGeometry args={[1.05, 0.022, 6, 48]} /><meshBasicMaterial color="#60A5FA" {...ringBase} opacity={0.9} /></mesh>}
      {st === 'awaiting_approval' && (
        <group position={[0, 1.35, 0]}>
          <mesh ref={checkpoint} scale={[0.8, 1.35, 0.8]}><octahedronGeometry args={[0.22, 0]} /><meshBasicMaterial color="#FBBF24" toneMapped={false} /></mesh>
          <mesh rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[0.38, 0.015, 6, 32]} /><meshBasicMaterial color="#FBBF24" {...ringBase} opacity={0.8} /></mesh>
        </group>
      )}
      {st === 'budget_blocked' && <mesh rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[1.02, 0.035, 6, 48]} /><meshBasicMaterial ref={flicker} color="#F87171" {...ringBase} opacity={0.7} /></mesh>}
      {st === 'failed' && (
        <Billboard position={[0, 1.4, 0]}>
          <mesh rotation={[0, 0, Math.PI / 4]}><boxGeometry args={[0.62, 0.09, 0.04]} /><meshBasicMaterial color="#F87171" toneMapped={false} /></mesh>
          <mesh rotation={[0, 0, -Math.PI / 4]}><boxGeometry args={[0.62, 0.09, 0.04]} /><meshBasicMaterial color="#F87171" toneMapped={false} /></mesh>
        </Billboard>
      )}
      {st === 'completed' && visual.freshness > 0 && (
        <mesh rotation={[Math.PI / 2, 0, 0]} scale={1 + (1 - visual.freshness) * 0.55}><torusGeometry args={[1.0, 0.025, 6, 48]} /><meshBasicMaterial color="#4ADE80" {...ringBase} opacity={0.15 + visual.freshness * 0.75} /></mesh>
      )}

    </group>
  );
}

/* ------------------------------------------------------------------ camera */
function CameraRig({ focus, resetNonce, reduced, controls }: { focus: THREE.Vector3 | null; resetNonce: number; reduced: boolean; controls: React.RefObject<React.ElementRef<typeof OrbitControls> | null> }) {
  const { camera, invalidate } = useThree();
  const anim = useRef<{ active: boolean; pos: THREE.Vector3; tgt: THREE.Vector3 }>({ active: false, pos: new THREE.Vector3(), tgt: new THREE.Vector3() });
  const lastReset = useRef(resetNonce);
  const go = (pos: THREE.Vector3, tgt: THREE.Vector3) => {
    const c = controls.current; if (!c) return;
    if (reduced) { camera.position.copy(pos); c.target.copy(tgt); c.update(); invalidate(); return; }
    anim.current.pos.copy(pos); anim.current.tgt.copy(tgt); anim.current.active = true; invalidate();
  };
  const focusKey = focus ? `${focus.x.toFixed(2)},${focus.y.toFixed(2)},${focus.z.toFixed(2)}` : '';
  useEffect(() => {
    const c = controls.current; if (!c || !focus) return;
    const dir = camera.position.clone().sub(c.target).normalize();
    go(focus.clone().add(dir.multiplyScalar(9)), focus.clone());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey]);
  useEffect(() => {
    if (resetNonce === lastReset.current) return; lastReset.current = resetNonce;
    go(DEFAULT_CAM.clone(), ORIGIN.clone());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetNonce]);
  useEffect(() => {
    const c = controls.current; if (!c) return;
    const cancel = () => { anim.current.active = false; };
    c.addEventListener('start', cancel); return () => c.removeEventListener('start', cancel);
  }, [controls]);
  useFrame((_, dt) => {
    const a = anim.current; const c = controls.current; if (!a.active || !c) return;
    const k = 1 - Math.exp(-5.5 * Math.min(dt, 0.1));
    camera.position.lerp(a.pos, k); c.target.lerp(a.tgt, k); c.update();
    if (camera.position.distanceTo(a.pos) < 0.02 && c.target.distanceTo(a.tgt) < 0.02) a.active = false; else invalidate();
  });
  return null;
}

/* ------------------------------------------------------------------ perf probe (?perf=1) */
function PerfProbe({ onPerf, frameloop, dpr }: { onPerf: (s: PerfSample) => void; frameloop: string; dpr: number }) {
  const gl = useThree((s) => s.gl);
  const acc = useRef({ frames: 0, t0: performance.now(), calls: 0, tris: 0, lastCalls: 0, lastTris: 0 });
  const rendererName = useMemo(() => {
    try { const ctx = gl.getContext(); const ext = ctx.getExtension('WEBGL_debug_renderer_info'); return ext ? String(ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown'; } catch { return 'unknown'; }
  }, [gl]);
  // post-processing renders several passes per frame; sum every gl.render() so the numbers cover the whole frame
  useEffect(() => {
    const orig = gl.render.bind(gl); const a = acc.current;
    gl.render = (scene, camera) => { orig(scene, camera); a.calls += gl.info.render.calls; a.tris += gl.info.render.triangles; };
    return () => { gl.render = orig; };
  }, [gl]);
  useFrame(() => {
    const a = acc.current; a.lastCalls = a.calls; a.lastTris = a.tris; a.calls = 0; a.tris = 0; a.frames++; const now = performance.now();
    if (now - a.t0 >= 1000) {
      const info = gl.info;
      const sample: PerfSample = { fps: Math.round((a.frames * 1000) / (now - a.t0) * 10) / 10, calls: a.lastCalls, triangles: a.lastTris, geometries: info.memory.geometries, textures: info.memory.textures, dpr, renderer: rendererName, frameloop, ts: Date.now() };
      a.frames = 0; a.t0 = now; onPerf(sample);
    }
  }, -1);
  return null;
}

/* ------------------------------------------------------------------ scene root */
function Scene(p: SceneProps & { lowPerf: boolean; dprValue: number; noBloom: boolean }) {
  const { agents, replay, selectedAgentId, mode } = p;
  const animate = !p.paused && !p.reducedMotion && p.visible;
  const time = useRef(0);
  const controls = useRef<React.ElementRef<typeof OrbitControls> | null>(null);
  const invalidate = useThree((s) => s.invalidate);
  const layout = useMemo(() => computeLayout(agents), [agents]);
  const visuals = useMemo(() => new Map(agents.map((a) => [a.id, agentVisual(a, replay)])), [agents, replay]);
  const known = useMemo(() => new Set(agents.map((a) => a.id)), [agents]);
  const core = useMemo(() => coreState(replay), [replay]);
  const path = useMemo(() => activePathAgents(replay), [replay]);

  // any prop change must repaint when the loop is in 'demand' mode
  useEffect(() => { invalidate(); }, [invalidate, agents, replay, selectedAgentId, p.followPath, p.paused, p.reducedMotion, p.visible, mode]);

  const segs = useMemo<Seg[]>(() => {
    const out: Seg[] = []; const base = col('#2a3d54'); const dimBlue = col('#25456b'); const hot = col('#5EEAD4');
    for (const a of agents) {
      const pos = layout.positions.get(a.id); if (!pos) continue; const vis = visuals.get(a.id)!;
      const onPath = p.followPath && path.agents.has(a.id);
      const c = vis.state === 'idle' ? base : col(vis.color).multiplyScalar(0.85);
      out.push({ a: ORIGIN, b: v3(pos), color: onPath ? hot : c });
    }
    for (const l of agentLinks(replay)) {
      const A = layout.positions.get(l.from); const B = layout.positions.get(l.to); if (!A || !B) continue;
      const k = linkKey(l.from, l.to); const lit = path.pairs.has(k) && (p.followPath || replay.activeHandoffs.some((h) => h.fromAgentId === l.from && h.toAgentId === l.to));
      out.push({ a: v3(A), b: v3(B), color: lit ? hot : dimBlue });
    }
    return out;
  }, [agents, layout, visuals, replay, path, p.followPath]);

  const flows = useMemo<Flow[]>(() => visibleHandoffs(replay, known).map((h) => {
    const A = h.fromAgentId ? layout.positions.get(h.fromAgentId) : null; const B = h.toAgentId ? layout.positions.get(h.toAgentId) : null;
    return { from: A ? v3(A) : ORIGIN.clone(), to: B ? v3(B) : ORIGIN.clone() };
  }), [replay, known, layout]);

  const focusPos = selectedAgentId ? layout.positions.get(selectedAgentId) : undefined;
  const focus = useMemo(() => (focusPos ? v3(focusPos) : null), [focusPos]);
  const onSelect = (id: string) => p.onSelectAgent(id);

  return (
    <>
      <Clock animate={animate} time={time} />
      <color attach="background" args={[BG]} />
      <fog attach="fog" args={[BG, 22, 48]} />
      <ambientLight intensity={0.55} />
      <pointLight position={[0, 4, 0]} intensity={18} color="#5EEAD4" distance={26} />
      <directionalLight position={[6, 10, 8]} intensity={0.9} color="#cfe3ff" />
      <Grid />
      <OrbitalRings radius={layout.radius} />
      <Core replayStatus={core} time={time} />
      <Connections segs={segs} />
      <HandoffParticles flows={flows} time={time} animate={animate} />
      {agents.map((a, i) => {
        const pos = layout.positions.get(a.id); if (!pos) return null;
        return <AgentNode key={a.id} agent={a} index={i} position={pos} visual={visuals.get(a.id)!} selected={a.id === selectedAgentId}
          followDim={p.followPath && path.agents.size > 0 && !path.agents.has(a.id)} time={time} animate={animate} onSelect={onSelect} />;
      })}
      <OrbitControls ref={controls} makeDefault enablePan={false} enableDamping={!p.reducedMotion} dampingFactor={0.08} minDistance={5} maxDistance={30} minPolarAngle={0.3} maxPolarAngle={Math.PI * 0.56} rotateSpeed={0.6} zoomSpeed={0.7} />
      <CameraRig focus={focus} resetNonce={p.resetNonce} reduced={p.reducedMotion} controls={controls} />
      {!p.reducedMotion && !p.lowPerf && !p.noBloom && (
        <EffectComposer multisampling={0}>
          <Bloom intensity={0.38} luminanceThreshold={0.62} luminanceSmoothing={0.25} mipmapBlur radius={0.55} />
        </EffectComposer>
      )}
      {p.perf && p.onPerf && <PerfProbe onPerf={p.onPerf} frameloop={animate ? 'always' : 'demand'} dpr={p.dprValue} />}
    </>
  );
}

/* ------------------------------------------------------------------ DOM labels (no nested React roots)
 * drei <Html> creates a nested ReactDOM root per label and unmounts it synchronously from a layout-effect cleanup, which React 19 reports as
 * "Attempted to synchronously unmount a root while React was already rendering" (and can throw removeChild errors) whenever the Canvas unmounts
 * (2D/3D toggle, navigation, WebGL fallback). Labels are therefore ordinary React DOM rendered next to the canvas and only *positioned* from the scene. */
interface LabelSpec { id: string; x: number; y: number; z: number; node: ReactNode }

function LabelProjector({ specs, els }: { specs: LabelSpec[]; els: { current: Map<string, HTMLElement> } }) {
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    camera.updateMatrixWorld();
    for (const s of specs) {
      const el = els.current.get(s.id); if (!el) continue;
      v.set(s.x, s.y, s.z).project(camera);
      const hidden = v.z > 1 || v.z < -1;
      el.style.visibility = hidden ? 'hidden' : 'visible';
      el.style.transform = `translate3d(${((v.x * 0.5 + 0.5) * size.width).toFixed(1)}px,${((-v.y * 0.5 + 0.5) * size.height).toFixed(1)}px,0) translate(-50%,-50%)`;
      el.style.zIndex = String(Math.max(0, Math.round((1 - v.z) * 1000)));
    }
  });
  return null;
}

function useLabelSpecs(p: SceneProps): LabelSpec[] {
  const { agents, replay, selectedAgentId } = p;
  const layout = useMemo(() => computeLayout(agents), [agents]);
  const core = useMemo(() => coreState(replay), [replay]);
  const path = useMemo(() => activePathAgents(replay), [replay]);
  return useMemo(() => {
    const out: LabelSpec[] = [{ id: '__core', x: 0, y: -2.35, z: 0, node: (
      <div className="whitespace-nowrap rounded-sm border border-border bg-bg/80 px-2 py-0.5 text-center font-mono text-[10px] uppercase tracking-wider text-muted">
        <span style={{ color: core.color }}>&#9670;</span> Orchestration core · {core.label}
      </div>) }];
    for (const a of agents) {
      const pos = layout.positions.get(a.id); if (!pos) continue;
      const vis = agentVisual(a, replay); const st = vis.state as AgentVisualState;
      const dim = vis.dimmed || (p.followPath && path.agents.size > 0 && !path.agents.has(a.id));
      out.push({ id: a.id, x: pos.x, y: pos.y - 1.45, z: pos.z, node: (
        <div className="flex max-w-[150px] items-center gap-1.5 whitespace-nowrap rounded-sm border border-border bg-bg/85 px-1.5 py-0.5 font-mono text-[10px] leading-tight" style={{ borderColor: a.id === selectedAgentId ? '#E8EEF5' : undefined, opacity: dim ? 0.55 : 1 }}>
          <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: a.accent }} />
          <span className="truncate text-text">{a.name}</span>
          <span style={{ color: STATE_META[st].color }}>{st === 'completed' ? '✓' : st === 'failed' ? '✕' : st === 'awaiting_approval' ? '⏸' : st === 'budget_blocked' ? '⛔' : st === 'running' ? '▶' : st === 'handoff' ? '⇢' : '·'}</span>
        </div>) });
    }
    return out;
  }, [agents, replay, selectedAgentId, layout, core, path, p.followPath]);
}

export default function Constellation3D(props: SceneProps) {
  const [lowPerf, setLowPerf] = useState(false);
  // dev measurement switch: ?perf=1&bloom=0 compares with/without post-processing
  const noBloom = props.perf && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('bloom') === '0';
  const animate = !props.paused && !props.reducedMotion && props.visible;
  const dprValue = lowPerf ? 1 : Math.min(1.75, typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1);
  const specs = useLabelSpecs(props);
  const els = useRef(new Map<string, HTMLElement>());
  // R3F force-loses the GL context when the Canvas unmounts (2D toggle / navigation): that is NOT a real context loss and must not trigger the 2D fallback
  const alive = useRef(true);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const setEl = useCallback((id: string) => (el: HTMLElement | null) => { if (el) els.current.set(id, el); else els.current.delete(id); }, []);
  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <Canvas
        frameloop={animate ? 'always' : 'demand'}
        dpr={lowPerf ? 1 : [1, 1.75]}
        camera={{ position: DEFAULT_CAM.toArray(), fov: 42, near: 0.1, far: 120 }}
        gl={{ antialias: true, powerPreference: 'high-performance', alpha: false }}
        flat
        onPointerMissed={() => props.onSelectAgent(null)}
        onCreated={({ gl }) => { gl.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); if (alive.current) props.onContextLost(); }); }}
        style={{ touchAction: 'none' }}
      >
        <PerformanceMonitor onDecline={() => setLowPerf(true)} flipflops={3} />
        <Scene {...props} lowPerf={lowPerf} dprValue={dprValue} noBloom={noBloom} />
        <LabelProjector specs={specs} els={els} />
      </Canvas>
      <div aria-hidden="true" data-testid="constellation-labels" style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
        {specs.map((s) => <div key={s.id} ref={setEl(s.id)} style={{ position: 'absolute', top: 0, left: 0, visibility: 'hidden', pointerEvents: 'none' }}>{s.node}</div>)}
      </div>
    </div>
  );
}

export { Constellation3D };
