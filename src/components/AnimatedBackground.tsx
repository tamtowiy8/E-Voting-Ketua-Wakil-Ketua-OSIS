import React from 'react';
import type { BackgroundAnimationId } from '../types/evoting';

interface AnimatedBackgroundProps {
  animation?: BackgroundAnimationId;
}

const PARTICLES = [
  { left: '8%', top: '18%', size: 8, delay: '0s', duration: '11s' },
  { left: '22%', top: '74%', size: 6, delay: '1.5s', duration: '13s' },
  { left: '38%', top: '28%', size: 10, delay: '3s', duration: '10s' },
  { left: '54%', top: '82%', size: 7, delay: '0.8s', duration: '14s' },
  { left: '68%', top: '16%', size: 9, delay: '2.2s', duration: '12s' },
  { left: '84%', top: '62%', size: 6, delay: '4s', duration: '11.5s' },
  { left: '91%', top: '26%', size: 8, delay: '1.2s', duration: '13.5s' },
  { left: '15%', top: '48%', size: 5, delay: '2.8s', duration: '12.5s' },
];

export const AnimatedBackground: React.FC<AnimatedBackgroundProps> = ({ animation = 'none' }) => {
  if (!animation || animation === 'none') return null;

  if (animation === 'aurora') {
    return (
      <div
        aria-hidden="true"
        data-testid="animated-bg-aurora"
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      >
        <div
          className="app-bg-aurora-a absolute -left-24 -top-28 h-[420px] w-[420px] rounded-full opacity-[0.09] blur-3xl"
          style={{ backgroundColor: 'var(--app-primary, #0F1E3D)' }}
        />
        <div
          className="app-bg-aurora-b absolute -bottom-24 -right-24 h-[460px] w-[460px] rounded-full opacity-[0.11] blur-3xl"
          style={{ backgroundColor: 'var(--app-accent, #D97706)' }}
        />
        <div
          className="app-bg-aurora-a absolute left-1/2 top-1/3 h-[340px] w-[340px] -translate-x-1/2 rounded-full opacity-[0.06] blur-3xl"
          style={{ backgroundColor: 'var(--app-secondary, #1E3A5F)' }}
        />
      </div>
    );
  }

  if (animation === 'grid') {
    return (
      <div
        aria-hidden="true"
        data-testid="animated-bg-grid"
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      >
        <div
          className="app-bg-grid absolute -inset-[80px] opacity-[0.06]"
          style={{
            backgroundImage:
              'linear-gradient(to right, var(--app-primary, #0F1E3D) 1px, transparent 1px), linear-gradient(to bottom, var(--app-primary, #0F1E3D) 1px, transparent 1px)',
            backgroundSize: '40px 40px',
          }}
        />
      </div>
    );
  }

  if (animation === 'particles') {
    return (
      <div
        aria-hidden="true"
        data-testid="animated-bg-particles"
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      >
        {PARTICLES.map((p, idx) => (
          <span
            key={idx}
            className="app-bg-particle absolute rounded-full"
            style={{
              left: p.left,
              top: p.top,
              width: `${p.size}px`,
              height: `${p.size}px`,
              backgroundColor: idx % 2 === 0 ? 'var(--app-accent, #D97706)' : 'var(--app-primary, #0F1E3D)',
              animationDelay: p.delay,
              animationDuration: p.duration,
            }}
          />
        ))}
      </div>
    );
  }

  return null;
};
