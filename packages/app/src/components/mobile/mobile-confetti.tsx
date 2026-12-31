import { useEffect, useRef } from "react";

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rotation: number;
  spin: number;
  tilt: number;
  tiltSpeed: number;
  width: number;
  height: number;
  shape: "rect" | "diamond" | "dot" | "streamer";
  color: string;
  life: number;
};

const COLORS = ["#ff3b30", "#ff9500", "#ffcc00", "#34c759", "#00c7be", "#007aff", "#af52de", "#ff2d92"];
const SHAPES: Particle["shape"][] = ["rect", "diamond", "dot", "streamer"];
const celebratedWorks = new Set<string>();

export default function MobileConfetti({
  active,
  workId,
  replayKey = 0,
}: {
  active: boolean;
  workId: string;
  replayKey?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const previousActive = useRef(false);

  useEffect(() => {
    const entering = active && !previousActive.current;
    previousActive.current = active;
    if ((!entering && replayKey === 0) || !active) return;
    if (celebratedWorks.has(workId) && replayKey === 0) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    celebratedWorks.add(workId);

    const canvas = canvasRef.current;
    const host = canvas?.parentElement;
    if (!canvas || !host) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const rect = host.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(rect.width * ratio));
    canvas.height = Math.max(1, Math.round(rect.height * ratio));
    const context = canvas.getContext("2d");
    if (!context) return;
    context.scale(ratio, ratio);

    let particles: Particle[] = [];
    let animationFrame = 0;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const wave = (waveIndex: number) => {
      const count = 56;
      for (let index = 0; index < count; index += 1) {
        const left = index % 2 === 0;
        const shape = SHAPES[(index + waveIndex) % SHAPES.length];
        particles.push({
          x: left ? -4 : rect.width + 4,
          y: rect.height * (0.78 + Math.random() * 0.18),
          vx: (left ? 1 : -1) * (3.2 + Math.random() * 5.4),
          vy: -(6.8 + Math.random() * 7.5) - waveIndex * 0.35,
          rotation: Math.random() * Math.PI,
          spin: (Math.random() - 0.5) * 0.24,
          tilt: Math.random() * Math.PI * 2,
          tiltSpeed: 0.08 + Math.random() * 0.12,
          width:
            shape === "dot"
              ? 5 + Math.random() * 3
              : shape === "streamer"
                ? 3 + Math.random() * 2
                : 5 + Math.random() * 4,
          height: shape === "dot" ? 5 : shape === "streamer" ? 13 + Math.random() * 8 : 7 + Math.random() * 8,
          shape,
          color: COLORS[(index + waveIndex * 3) % COLORS.length],
          life: 1,
        });
      }
    };
    for (let index = 0; index < 3; index += 1) {
      timers.push(setTimeout(() => wave(index), index * 330));
    }
    const animate = () => {
      context.clearRect(0, 0, rect.width, rect.height);
      for (const particle of particles) {
        particle.x += particle.vx;
        particle.y += particle.vy;
        particle.vy += 0.16;
        particle.vx *= 0.992;
        particle.vy *= 0.995;
        particle.rotation += particle.spin;
        particle.tilt += particle.tiltSpeed;
        particle.life -= 0.004;
        context.save();
        context.translate(particle.x, particle.y);
        context.rotate(particle.rotation);
        context.scale(1, Math.cos(particle.tilt) || 0.2);
        context.globalAlpha = Math.max(0, particle.life);
        context.fillStyle = particle.color;
        if (particle.shape === "dot") {
          context.beginPath();
          context.arc(0, 0, particle.width / 2, 0, Math.PI * 2);
          context.fill();
        } else if (particle.shape === "diamond") {
          context.beginPath();
          context.moveTo(0, -particle.height / 2);
          context.lineTo(particle.width / 2, 0);
          context.lineTo(0, particle.height / 2);
          context.lineTo(-particle.width / 2, 0);
          context.closePath();
          context.fill();
        } else {
          context.fillRect(-particle.width / 2, -particle.height / 2, particle.width, particle.height);
        }
        context.restore();
      }
      particles = particles.filter((particle) => particle.life > 0 && particle.y < rect.height + 60);
      if (particles.length) animationFrame = requestAnimationFrame(animate);
      else context.clearRect(0, 0, rect.width, rect.height);
    };
    animationFrame = requestAnimationFrame(animate);
    return () => {
      for (const timer of timers) clearTimeout(timer);
      cancelAnimationFrame(animationFrame);
      context.clearRect(0, 0, rect.width, rect.height);
    };
  }, [active, replayKey, workId]);

  return <canvas ref={canvasRef} className="m-confetti-canvas" aria-hidden="true" />;
}
