import type { ReplayState } from '@nexora/contracts';

/** Geometric form of an agent in the constellation (also drives the 2D glyph). Cheap primitives only. */
export const AGENT_SHAPES = ['octahedron', 'dodecahedron', 'torusknot', 'icosahedron', 'box', 'conestack', 'tetrahedron', 'torus'] as const;
export type AgentShape = (typeof AGENT_SHAPES)[number];

export interface ConstellationAgent {
  id: string;
  name: string;
  role: string;
  /** administrative status (active/disabled/archived) - NOT the run-time visual state, which comes from ReplayState */
  status: string;
  /** CSS colour, identity accent of the agent */
  accent: string;
  shape: AgentShape | string;
  /** cost attributed to this agent (integer uUSD) */
  costMicro: number;
  budgetLimitMicro: number;
  budgetUsedMicro: number;
  currentTaskTitle?: string;
  capabilityTags: string[];
  allowedTools: string[];
}

export interface ConstellationProps {
  agents: ConstellationAgent[];
  replay: ReplayState;
  selectedAgentId: string | null;
  onSelectAgent: (id: string | null) => void;
  onOpenAgent?: (id: string) => void;
  mode: 'live' | 'replay';
  reducedMotion?: boolean;
  className?: string;
}

/** Props passed down to the WebGL scene (a subset + view controls owned by the panel). */
export interface SceneProps {
  agents: ConstellationAgent[];
  replay: ReplayState;
  selectedAgentId: string | null;
  onSelectAgent: (id: string | null) => void;
  mode: 'live' | 'replay';
  reducedMotion: boolean;
  paused: boolean;
  followPath: boolean;
  /** increments whenever the user presses "reset camera" */
  resetNonce: number;
  /** true when scene is on screen + tab visible */
  visible: boolean;
  perf: boolean;
  onContextLost: () => void;
  onPerf?: (s: PerfSample) => void;
}

export interface PerfSample {
  fps: number;
  calls: number;
  triangles: number;
  geometries: number;
  textures: number;
  dpr: number;
  renderer: string;
  frameloop: string;
  ts: number;
}
