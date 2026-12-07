import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  Handle,
  Position,
  addEdge,
  useNodesState,
  useEdgesState,
  Connection,
  Edge,
  Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

// ==========================================
// 1. 실시간 엔진 공유 상태 (60fps 고성능 처리용)
// React 렌더링 루프와 분리하여 프레임 드랍 방지
// ==========================================
const engineState = {
  lfoValue: 0.5,
  lfoFreq: 2.0,
  isConnectedToShader: true, // 초기 연결 상태
  isConnectedToOut: true,
};

// ==========================================
// 2. 커스텀 노드 1: LFO CHOP (제어 신호 생성)
// ==========================================
function LfoChopNode() {
  const [freq, setFreq] = useState(2.0);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    engineState.lfoFreq = freq;
  }, [freq]);

  useEffect(() => {
    let animId: number;
    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsed = (now - startTime) / 1000;
      // 0.0 ~ 1.0 사이의 사인파 계산
      const val = (Math.sin(elapsed * engineState.lfoFreq * Math.PI * 2) + 1) * 0.5;
      engineState.lfoValue = val;

      // DOM 직접 조작으로 게이지 바 업데이트 (성능 최적화)
      if (barRef.current) {
        barRef.current.style.width = `${val * 100}%`;
      }
      animId = requestAnimationFrame(tick);
    };

    animId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animId);
  }, []);

  return (
    <div style={nodeStyle('#ff9800')}>
      <div style={headerStyle('#ff9800')}>LFO (CHOP)</div>
      <div style={{ padding: '10px', fontSize: '12px' }}>
        <div style={{ marginBottom: '6px' }}>Frequency: {freq.toFixed(1)} Hz</div>
        <input
          type="range"
          min="0.1"
          max="10"
          step="0.1"
          value={freq}
          onChange={(e) => setFreq(parseFloat(e.target.value))}
          className="nodrag" // 슬라이더 조작 시 노드 드래그 방지
          style={{ width: '100%' }}
        />
        {/* 실시간 파형 게이지 */}
        <div style={{ width: '100%', height: '8px', background: '#333', marginTop: '8px', borderRadius: '4px', overflow: 'hidden' }}>
          <div ref={barRef} style={{ height: '100%', background: '#ff9800', width: '50%' }} />
        </div>
      </div>
      {/* 출력 핸들 (CHOP 데이터) */}
      <Handle type="source" position={Position.Right} id="chop-out" style={handleStyle('#ff9800')} />
    </div>
  );
}

// ==========================================
// 3. WebGL 셰이더 캔버스 컴포넌트 (재사용)
// ==========================================
function ShaderCanvas({ width, height, isActive }: { width: number; height: number; isActive: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl2');
    if (!gl) return;

    // Vertex Shader
    const vsSource = `#version 300 es
      in vec4 a_position;
      void main() { gl_Position = a_position; }
    `;

    // Fragment Shader (TouchDesigner의 GLSL TOP 역할)
    const fsSource = `#version 300 es
      precision highp float;
      uniform vec2 u_resolution;
      uniform float u_time;
      uniform float u_mod;
      uniform float u_active;
      out vec4 outColor;

      void main() {
        if (u_active < 0.5) {
          outColor = vec4(0.05, 0.05, 0.05, 1.0);
          return;
        }
        vec2 uv = (gl_FragCoord.xy * 2.0 - u_resolution) / min(u_resolution.x, u_resolution.y);
        
        // LFO 값(u_mod)에 따라 왜곡 및 크기 변조
        float angle = atan(uv.y, uv.x);
        float ripple = sin(angle * 6.0 + u_time * 3.0) * 0.1 * u_mod;
        float d = length(uv) + ripple;
        
        float radius = 0.3 + (u_mod * 0.35);
        float glow = 0.03 / abs(d - radius);
        
        vec3 color = vec3(0.2 + u_mod * 0.8, 0.5, 1.0 - u_mod * 0.5) * glow;
        outColor = vec4(color, 1.0);
      }
    `;

    const createShader = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return shader;
    };

    const program = gl.createProgram()!;
    gl.attachShader(program, createShader(gl.VERTEX_SHADER, vsSource));
    gl.attachShader(program, createShader(gl.FRAGMENT_SHADER, fsSource));
    gl.linkProgram(program);

    const positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);

    const posLoc = gl.getAttribLocation(program, 'a_position');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const resLoc = gl.getUniformLocation(program, 'u_resolution');
    const timeLoc = gl.getUniformLocation(program, 'u_time');
    const modLoc = gl.getUniformLocation(program, 'u_mod');
    const activeLoc = gl.getUniformLocation(program, 'u_active');

    let animId: number;
    const startTime = performance.now();

    const render = (now: number) => {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(program);

      gl.uniform2f(resLoc, canvas.width, canvas.height);
      gl.uniform1f(timeLoc, (now - startTime) / 1000);
      // 연결되어 있으면 LFO 값 적용, 끊어져 있으면 기본값 0.2 고정
      gl.uniform1f(modLoc, engineState.isConnectedToShader ? engineState.lfoValue : 0.2);
      gl.uniform1f(activeLoc, isActive ? 1.0 : 0.0);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
      animId = requestAnimationFrame(render);
    };

    animId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(animId);
  }, [isActive]);

  return <canvas ref={canvasRef} width={width} height={height} style={{ display: 'block', borderRadius: '4px' }} />;
}

// ==========================================
// 4. 커스텀 노드 2: GLSL Shader TOP
// ==========================================
function ShaderTopNode() {
  return (
    <div style={nodeStyle('#9c27b0')}>
      {/* 입력 핸들 (CHOP 데이터 수신) */}
      <Handle type="target" position={Position.Left} id="chop-in" style={handleStyle('#ff9800')} />
      <div style={headerStyle('#9c27b0')}>Neon Ring (GLSL TOP)</div>
      <div style={{ padding: '8px' }}>
        <ShaderCanvas width={160} height={120} isActive={true} />
      </div>
      {/* 출력 핸들 (TOP 텍스처 송신) */}
      <Handle type="source" position={Position.Right} id="top-out" style={handleStyle('#9c27b0')} />
    </div>
  );
}

// ==========================================
// 5. 커스텀 노드 3: Out TOP (최종 화면 출력)
// ==========================================
function OutTopNode({ data }: { data: { connected: boolean } }) {
  return (
    <div style={nodeStyle('#00bcd4')}>
      {/* 입력 핸들 (TOP 텍스처 수신) */}
      <Handle type="target" position={Position.Left} id="top-in" style={handleStyle('#9c27b0')} />
      <div style={headerStyle('#00bcd4')}>Out (TOP)</div>
      <div style={{ padding: '8px' }}>
        <ShaderCanvas width={280} height={210} isActive={data.connected} />
      </div>
    </div>
  );
}

// ==========================================
// 6. 메인 노드 그래프 에디터
// ==========================================
const nodeTypes = {
  lfoChop: LfoChopNode,
  shaderTop: ShaderTopNode,
  outTop: OutTopNode,
};

const initialNodes: Node[] = [
  { id: '1', type: 'lfoChop', position: { x: 80, y: 150 }, data: {} },
  { id: '2', type: 'shaderTop', position: { x: 350, y: 120 }, data: {} },
  { id: '3', type: 'outTop', position: { x: 630, y: 80 }, data: { connected: true } },
];

const initialEdges: Edge[] = [
  { id: 'e1-2', source: '1', target: '2', animated: true, style: { stroke: '#ff9800', strokeWidth: 2 } },
  { id: 'e2-3', source: '2', target: '3', animated: true, style: { stroke: '#9c27b0', strokeWidth: 2 } },
];

export default function App() {
  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);

  // 선(Edge) 연결 상태가 바뀔 때마다 실시간 엔진 상태 동기화
  useEffect(() => {
    const hasLfoToShader = edges.some((e) => e.source === '1' && e.target === '2');
    const hasShaderToOut = edges.some((e) => e.source === '2' && e.target === '3');

    engineState.isConnectedToShader = hasLfoToShader;
    engineState.isConnectedToOut = hasShaderToOut;

    setNodes((nds) =>
      nds.map((node) => (node.id === '3' ? { ...node, data: { ...node.data, connected: hasShaderToOut } } : node))
    );
  }, [edges, setNodes]);

  const onConnect = useCallback(
    (params: Connection) => {
      const color = params.source === '1' ? '#ff9800' : '#9c27b0';
      setEdges((eds) => addEdge({ ...params, animated: true, style: { stroke: color, strokeWidth: 2 } }, eds));
    },
    [setEdges]
  );

  return (
    <div style={{ width: '100vw', height: '100vh' }}>
      <div style={{ position: 'absolute', top: 15, left: 20, zIndex: 10, pointerEvents: 'none' }}>
        <h2 style={{ margin: 0, fontSize: '18px', color: '#fff' }}>WebTD Prototype v0.1</h2>
        <p style={{ margin: '4px 0 0', fontSize: '12px', color: '#aaa' }}>
          선을 클릭하고 Backspace로 끊거나, 핸들을 드래그해 다시 연결해 보세요.
        </p>
      </div>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        nodeTypes={nodeTypes}
        colorMode="dark"
        fitView
      >
        <Background color="#222" gap={20} />
        <Controls />
      </ReactFlow>
    </div>
  );
}

// 스타일 헬퍼
const nodeStyle = (borderColor: string): React.CSSProperties => ({
  background: '#1e1e1e',
  border: `1.5px solid ${borderColor}`,
  borderRadius: '8px',
  minWidth: '180px',
  boxShadow: '0 8px 20px rgba(0,0,0,0.5)',
});

const headerStyle = (bgColor: string): React.CSSProperties => ({
  background: bgColor,
  color: '#000',
  fontWeight: 'bold',
  fontSize: '12px',
  padding: '4px 10px',
  borderTopLeftRadius: '6px',
  borderTopRightRadius: '6px',
});

const handleStyle = (bgColor: string): React.CSSProperties => ({
  width: '12px',
  height: '12px',
  background: bgColor,
  border: '2px solid #1e1e1e',
});
